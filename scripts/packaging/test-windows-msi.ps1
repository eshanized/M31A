param(
  [Parameter(Mandatory = $true)]
  [string]$MsiPath,

  [Parameter(Mandatory = $true)]
  [string]$ExpectedVersion,

  [Parameter(Mandatory = $false)]
  [string]$UpgradeMsiPath = ""
)

$ErrorActionPreference = 'Stop'

$MsiAbs = (Resolve-Path $MsiPath).Path
$InstallDir = 'C:\Program Files\M31A'
$PrePath = [Environment]::GetEnvironmentVariable('Path', 'Machine')
$SentinelDir = Join-Path $env:USERPROFILE '.m31a'
$SentinelFile = Join-Path $SentinelDir 'settings.json'

New-Item -ItemType Directory -Force -Path $SentinelDir | Out-Null
'{"sentinel":true}' | Set-Content -Path $SentinelFile -Encoding UTF8

function Invoke-MsiExec {
  param([string]$Args, [string]$LogFile)
  $proc = Start-Process -FilePath 'msiexec.exe' -ArgumentList "$Args /l*v `"$LogFile`"" -Wait -PassThru -NoNewWindow
  if ($proc.ExitCode -ne 0) {
    Write-Host "=== msiexec failed (exit $($proc.ExitCode)): tail of $LogFile ==="
    if (Test-Path $LogFile) {
      Get-Content $LogFile -Tail 80 | Write-Host
    }
    throw "msiexec failed with exit code $($proc.ExitCode)"
  }
}

function Assert-InstalledM31A {
  foreach ($rel in @('m31a.exe', 'builtin', 'bundled', 'docs\sidebar.json', 'examples', 'worker\worker-entry.js')) {
    $full = Join-Path $InstallDir $rel
    if (-not (Test-Path $full)) {
      throw "Missing installed payload item: $full"
    }
  }

  $machinePath = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $entries = ($machinePath -split ';') | Where-Object { $_ -ne '' }
  if ($entries -notcontains $InstallDir) {
    throw "PATH does not contain $InstallDir (Machine PATH: $machinePath)"
  }
  foreach ($orig in (($PrePath -split ';') | Where-Object { $_ -ne '' })) {
    if ($entries -notcontains $orig) {
      throw "Pre-existing Machine PATH entry was lost: $orig"
    }
  }

  # Strip any Node.js directory from child PATH to prove SEA runs without Node.js installed.
  $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  $combined = ($machinePath, $userPath -join ';') -split ';' |
    Where-Object { $_ -ne '' -and $_ -notmatch '\\nodejs(\\|$)' }
  $env:PATH = ($combined -join ';')

  Push-Location 'C:\Windows\Temp'
  try {
    $verOut = & m31a --version 2>&1 | Out-String
    if ($LASTEXITCODE -ne 0 -or $verOut -notmatch [regex]::Escape($ExpectedVersion)) {
      throw "m31a --version failed outside install dir: exit=$LASTEXITCODE out=$verOut"
    }
    Write-Host "m31a --version => $($verOut.Trim())"

    $helpOut = & m31a --help 2>&1 | Out-String
    if ($LASTEXITCODE -ne 0 -or $helpOut -notmatch 'Usage: m31a') {
      throw "m31a --help failed outside install dir: exit=$LASTEXITCODE"
    }
  } finally {
    Pop-Location
  }

  $rgExe = Get-ChildItem -Path (Join-Path $env:LOCALAPPDATA 'M31A') -Recurse -Filter 'rg-win32-x64.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($rgExe) {
    $rgVer = & $rgExe.FullName --version 2>&1 | Out-String
    Write-Host "Verified bundled ripgrep: $($rgVer.Split([Environment]::NewLine)[0])"
  }
}

$WorkLogDir = Join-Path ([System.IO.Path]::GetTempPath()) "m31a-msi-logs-$PID"
New-Item -ItemType Directory -Force -Path $WorkLogDir | Out-Null

try {
  Write-Host "Installing $MsiAbs silently..."
  Invoke-MsiExec -Args "/i `"$MsiAbs`" /qn" -LogFile (Join-Path $WorkLogDir 'install.log')
  Assert-InstalledM31A

  if ($UpgradeMsiPath -and (Test-Path $UpgradeMsiPath)) {
    $UpgradeAbs = (Resolve-Path $UpgradeMsiPath).Path
    Write-Host "Upgrading via $UpgradeAbs silently..."
    Invoke-MsiExec -Args "/i `"$UpgradeAbs`" /qn" -LogFile (Join-Path $WorkLogDir 'upgrade.log')
    Assert-InstalledM31A
  } else {
    Write-Host "Reinstalling same MSI to verify idempotency..."
    Invoke-MsiExec -Args "/i `"$MsiAbs`" /qn" -LogFile (Join-Path $WorkLogDir 'reinstall.log')
    Assert-InstalledM31A
  }

  Write-Host "Uninstalling $MsiAbs silently..."
  Invoke-MsiExec -Args "/x `"$MsiAbs`" /qn" -LogFile (Join-Path $WorkLogDir 'uninstall.log')

  if (Test-Path (Join-Path $InstallDir 'm31a.exe')) {
    throw "Uninstallation failed: $InstallDir\m31a.exe still exists."
  }

  $postPath = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $postEntries = ($postPath -split ';') | Where-Object { $_ -ne '' }
  if ($postEntries -contains $InstallDir) {
    throw "PATH entry $InstallDir was not removed on uninstall: $postPath"
  }
  foreach ($orig in (($PrePath -split ';') | Where-Object { $_ -ne '' })) {
    if ($postEntries -notcontains $orig) {
      throw "Pre-existing Machine PATH entry was corrupted during uninstall: $orig"
    }
  }
  if (-not (Test-Path $SentinelFile)) {
    throw "User config sentinel $SentinelFile was deleted during uninstall."
  }
  Write-Host 'Verified Windows MSI install, execution without Node.js, PATH cleanup, and user config preservation.'
} finally {
  Remove-Item -Recurse -Force -Path $WorkLogDir -ErrorAction SilentlyContinue
}
