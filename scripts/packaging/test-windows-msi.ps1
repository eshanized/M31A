param(
  [Parameter(Mandatory = $true)]
  [string]$MsiPath,

  [Parameter(Mandatory = $true)]
  [string]$ExpectedVersion,

  [Parameter(Mandatory = $false)]
  [string]$PreviousMsiPath = "",

  [Parameter(Mandatory = $false)]
  [string]$PreviousExpectedVersion = "",

  [Parameter(Mandatory = $false)]
  [string]$PortableZipPath = "",

  [Parameter(Mandatory = $false)]
  [string]$ExpectedUpgradeCode = '{A9C4E12B-7B4F-4E91-8A54-3B2E9D6F1C80}'
)

$ErrorActionPreference = 'Stop'

$MsiAbs = (Resolve-Path $MsiPath).Path
$InstallDir = 'C:\Program Files\M31A'
if ($ExpectedUpgradeCode -notmatch '^\{.*\}$') {
  $ExpectedUpgradeCode = "{$ExpectedUpgradeCode}"
}
$ExpectedUpgradeCode = $ExpectedUpgradeCode.ToUpperInvariant()
$PrePath = [Environment]::GetEnvironmentVariable('Path', 'Machine')
$SentinelDir = Join-Path $env:USERPROFILE '.m31a'
$SentinelFile = Join-Path $SentinelDir 'settings.json'

New-Item -ItemType Directory -Force -Path $SentinelDir | Out-Null
# BOM-less UTF-8: Windows PowerShell 5.1's -Encoding UTF8 emits a BOM that
# strict JSON parsers (including M31A's own settings loader) reject.
[System.IO.File]::WriteAllText($SentinelFile, '{"sentinel":true}', (New-Object System.Text.UTF8Encoding($false)))

function Get-MsiProperties {
  param([string]$DbPath)
  # Run COM WindowsInstaller inspection in a short-lived child process so the
  # Database file handle is guaranteed closed before msiexec opens the MSI.
  $script = @'
$ErrorActionPreference = 'Stop'
$TargetPath = $env:MSI_INSPECT_PATH
$installer = New-Object -ComObject WindowsInstaller.Installer
$db = $installer.GetType().InvokeMember(
  'OpenDatabase', 'InvokeMethod', $null, $installer, @($TargetPath, 0)
)
$props = @{}
foreach ($propName in @('ProductVersion', 'ProductCode', 'UpgradeCode', 'ProductName')) {
  $view = $db.GetType().InvokeMember(
    'OpenView', 'InvokeMethod', $null, $db, @("SELECT `Value` FROM `Property` WHERE `Property` = '$propName'")
  )
  $view.GetType().InvokeMember('Execute', 'InvokeMethod', $null, $view, $null) | Out-Null
  $record = $view.GetType().InvokeMember('Fetch', 'InvokeMethod', $null, $view, $null)
  if ($record) {
    $props[$propName] = $record.GetType().InvokeMember('StringData', 'GetProperty', $null, $record, @(1))
    [void][System.Runtime.InteropServices.Marshal]::FinalReleaseComObject($record)
  }
  $view.GetType().InvokeMember('Close', 'InvokeMethod', $null, $view, $null) | Out-Null
  [void][System.Runtime.InteropServices.Marshal]::FinalReleaseComObject($view)
}
[void][System.Runtime.InteropServices.Marshal]::FinalReleaseComObject($db)
[void][System.Runtime.InteropServices.Marshal]::FinalReleaseComObject($installer)
[GC]::Collect()
[GC]::WaitForPendingFinalizers()
$props | ConvertTo-Json -Compress
'@
  $encoded = [Convert]::ToBase64String([System.Text.Encoding]::Unicode.GetBytes($script))
  $prevInspectPath = $env:MSI_INSPECT_PATH
  $env:MSI_INSPECT_PATH = $DbPath
  try {
    $pwshExe = if (Get-Command pwsh -ErrorAction SilentlyContinue) { 'pwsh' } else { 'powershell' }
    $jsonOut = & $pwshExe -NoProfile -EncodedCommand $encoded
  } finally {
    $env:MSI_INSPECT_PATH = $prevInspectPath
  }
  if ($LASTEXITCODE -ne 0 -or -not $jsonOut) {
    throw "Failed to read MSI properties from $DbPath"
  }
  $parsed = $jsonOut | ConvertFrom-Json
  return @{
    ProductVersion = [string]$parsed.ProductVersion
    ProductCode    = [string]$parsed.ProductCode
    UpgradeCode    = [string]$parsed.UpgradeCode
    ProductName    = [string]$parsed.ProductName
  }
}

function Assert-MsiMetadata {
  param([string]$DbPath, [string]$ExpectedVer)
  $props = Get-MsiProperties -DbPath $DbPath
  Write-Host "MSI metadata ($DbPath): ProductName=$($props['ProductName']) ProductVersion=$($props['ProductVersion']) ProductCode=$($props['ProductCode']) UpgradeCode=$($props['UpgradeCode'])"
  if ($props['ProductVersion'] -notmatch '^\d+\.\d+\.\d+$') {
    throw "MSI ProductVersion must use canonical 3-field Major.Minor.Build format, got '$($props['ProductVersion'])'"
  }
  if ($props['ProductVersion'] -ne $ExpectedVer) {
    throw "MSI ProductVersion mismatch: expected '$ExpectedVer', got '$($props['ProductVersion'])'"
  }
  if ($props['UpgradeCode'].ToUpperInvariant() -ne $ExpectedUpgradeCode) {
    throw "MSI UpgradeCode mismatch: expected '$ExpectedUpgradeCode', got '$($props['UpgradeCode'])'"
  }
  return $props
}

function Invoke-MsiExec {
  param([string]$MsiExecArgs, [string]$LogFile)
  $maxAttempts = 3
  for ($attempt = 1; $attempt -le $maxAttempts; $attempt++) {
    if (Test-Path $LogFile) {
      Remove-Item -LiteralPath $LogFile -Force -ErrorAction SilentlyContinue
    }
    Write-Host "Running (attempt $attempt/$maxAttempts): msiexec.exe $MsiExecArgs /norestart"
    $proc = Start-Process -FilePath 'msiexec.exe' -ArgumentList "$MsiExecArgs /norestart /l*v `"$LogFile`"" -PassThru
    # msiexec hands off to the Windows Installer service and exits
    # immediately, so the launcher's exit code does not reflect the install
    # result (and is unreliable under Windows PowerShell 5.1). Poll the
    # verbose log for the service's terminal status line instead.
    $deadline = (Get-Date).AddSeconds(180)
    $succeeded = $false
    $retry1618 = $false
    while ((Get-Date) -lt $deadline) {
      if (Test-Path $LogFile) {
        $logText = Get-Content $LogFile -Raw -ErrorAction SilentlyContinue
        if ($logText -match 'Installation success or error status: 0\.' -or
            $logText -match 'Installation completed successfully' -or
            $logText -match 'Configuration completed successfully' -or
            $logText -match 'Removal completed successfully') {
          $succeeded = $true
          break
        }
        if ($logText -match 'Installation success or error status: 1618\.') {
          $retry1618 = $true
          break
        }
        if ($logText -match 'Installation success or error status: [1-9]') {
          break
        }
      }
      Start-Sleep -Milliseconds 500
    }
    # Never wait unboundedly on msiexec.exe: if it is still alive after the
    # deadline or after a terminal log status, kill it so CI fails fast
    # instead of hanging until the 6-hour job timeout.
    try {
      if (-not $proc.WaitForExit(10000)) {
        Write-Warning "msiexec.exe (PID $($proc.Id)) did not exit within 10s; terminating."
        $proc.Kill()
      }
    } catch {}
    if ($succeeded) {
      return
    }
    if ($retry1618 -and $attempt -lt $maxAttempts) {
      Write-Warning "msiexec returned 1618 (another install in progress); retrying in 10s..."
      Start-Sleep -Seconds 10
      continue
    }
    Write-Host "=== msiexec did not succeed ($MsiExecArgs): tail of $LogFile ==="
    if (Test-Path $LogFile) {
      Get-Content $LogFile -Tail 80 | Write-Host
    } else {
      Write-Host "(log file $LogFile was not created)"
    }
    throw "msiexec failed: $MsiExecArgs"
  }
}

function Invoke-CliChecked {
  param(
    [string]$Executable,
    [string]$Arguments,
    [string]$WorkingDirectory = 'C:\Windows\Temp',
    [int]$TimeoutMs = 30000
  )
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $Executable
  $psi.Arguments = $Arguments
  $psi.WorkingDirectory = $WorkingDirectory
  $psi.UseShellExecute = $false
  $psi.RedirectStandardInput = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $proc = [System.Diagnostics.Process]::Start($psi)
  $proc.StandardInput.Close()
  $stdoutTask = $proc.StandardOutput.ReadToEndAsync()
  $stderrTask = $proc.StandardError.ReadToEndAsync()
  if (-not $proc.WaitForExit($TimeoutMs)) {
    try { $proc.Kill($true) } catch {}
    throw "Command timed out after ${TimeoutMs}ms: $Executable $Arguments"
  }
  $proc.WaitForExit()
  return @{
    ExitCode = $proc.ExitCode
    Stdout   = $stdoutTask.GetAwaiter().GetResult()
    Stderr   = $stderrTask.GetAwaiter().GetResult()
  }
}

function Get-M31AUninstallEntries {
  $paths = @(
    'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
  )
  return Get-ItemProperty $paths -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -eq 'M31A' }
}

function Assert-InstalledM31A {
  param(
    [string]$VersionToVerify,
    [bool]$CheckWorker = $true
  )

  foreach ($rel in @('m31a.exe', 'builtin', 'bundled', 'docs\sidebar.json', 'worker\worker-entry.js')) {
    $full = Join-Path $InstallDir $rel
    if (-not (Test-Path $full)) {
      throw "Missing installed payload item: $full"
    }
  }

  $machinePath = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  # WiX writes [INSTALLFOLDER] with a trailing backslash; compare
  # separator-insensitively so the assert matches the effective entry.
  $entries = ($machinePath -split ';') | Where-Object { $_ -ne '' } | ForEach-Object { $_.TrimEnd('\') }
  if ($entries -notcontains $InstallDir.TrimEnd('\')) {
    throw "PATH does not contain $InstallDir (Machine PATH: $machinePath)"
  }
  foreach ($orig in (($PrePath -split ';') | Where-Object { $_ -ne '' })) {
    if ($entries -notcontains $orig.TrimEnd('\')) {
      throw "Pre-existing Machine PATH entry was lost: $orig"
    }
  }

  $arpEntries = @(Get-M31AUninstallEntries)
  if ($arpEntries.Count -ne 1) {
    throw "Expected exactly 1 M31A Add/Remove Programs entry, found $($arpEntries.Count)"
  }
  if ($arpEntries[0].DisplayVersion -ne $VersionToVerify) {
    throw "Expected ARP DisplayVersion '$VersionToVerify', got '$($arpEntries[0].DisplayVersion)'"
  }

  # Strip any Node.js directory from child PATH to prove SEA runs without Node.js installed.
  $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  $combined = ($machinePath, $userPath -join ';') -split ';' |
    Where-Object { $_ -ne '' -and $_ -notmatch '\\nodejs(\\|$)' }
  $savedPath = $env:PATH
  $env:PATH = ($combined -join ';')

  try {
    $m31aCmd = (Get-Command 'm31a' -ErrorAction Stop).Source
    $verRes = Invoke-CliChecked -Executable $m31aCmd -Arguments '--version'
    if ($verRes.ExitCode -ne 0 -or $verRes.Stdout -notmatch [regex]::Escape($VersionToVerify)) {
      throw "m31a --version failed outside install dir: exit=$($verRes.ExitCode) out=$($verRes.Stdout) err=$($verRes.Stderr)"
    }
    Write-Host "m31a --version => $($verRes.Stdout.Trim())"

    $helpRes = Invoke-CliChecked -Executable $m31aCmd -Arguments '--help'
    if ($helpRes.ExitCode -ne 0 -or $helpRes.Stdout -notmatch 'Usage: m31a') {
      throw "m31a --help failed outside install dir: exit=$($helpRes.ExitCode) err=$($helpRes.Stderr)"
    }

    $localM31ADir = Join-Path $env:LOCALAPPDATA 'M31A'
    $runtimeDir = Get-ChildItem -Path $localM31ADir -Directory -Filter "m31a-runtime-$VersionToVerify-*" -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $runtimeDir) {
      throw "Expected SEA extracted runtime dir matching m31a-runtime-$VersionToVerify-* in $localM31ADir"
    }

    if ($CheckWorker) {
      foreach ($runtimeRel in @('m31a.mjs', 'worker\worker-entry.js', 'builtin', 'docs\sidebar.json', 'bundled\chrome-devtools-mcp.mjs')) {
        $rf = Join-Path $runtimeDir.FullName $runtimeRel
        if (-not (Test-Path $rf)) {
          throw "Extracted SEA runtime missing required asset: $rf"
        }
      }

      # Simulate corrupted runtime cache and verify automatic re-extraction recovery
      'corrupt' | Set-Content -Path (Join-Path $runtimeDir.FullName 'm31a.mjs') -Encoding UTF8
      $recoveredRes = Invoke-CliChecked -Executable $m31aCmd -Arguments '--version'
      if ($recoveredRes.ExitCode -ne 0 -or $recoveredRes.Stdout -notmatch [regex]::Escape($VersionToVerify)) {
        throw "Corrupted SEA runtime failed to recover: exit=$($recoveredRes.ExitCode) out=$($recoveredRes.Stdout) err=$($recoveredRes.Stderr)"
      }
    }

    $rgExe = Get-ChildItem -Path $runtimeDir.FullName -Recurse -Filter 'rg-win32-x64.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($rgExe) {
      $rgRes = Invoke-CliChecked -Executable $rgExe.FullName -Arguments '--version'
      Write-Host "Verified bundled ripgrep: $($rgRes.Stdout.Split([Environment]::NewLine)[0])"
    }
  } finally {
    $env:PATH = $savedPath
  }
}

$WorkLogDir = Join-Path ([System.IO.Path]::GetTempPath()) "m31a-msi-logs-$PID"
New-Item -ItemType Directory -Force -Path $WorkLogDir | Out-Null

try {
  $currentProps = Assert-MsiMetadata -DbPath $MsiAbs -ExpectedVer $ExpectedVersion

  if ($PreviousMsiPath) {
    if (-not (Test-Path $PreviousMsiPath)) {
      throw "Previous MSI not found: $PreviousMsiPath"
    }
    if (-not $PreviousExpectedVersion) {
      throw 'PreviousExpectedVersion is required when PreviousMsiPath is provided.'
    }
    $prevAbs = (Resolve-Path $PreviousMsiPath).Path
    $prevProps = Assert-MsiMetadata -DbPath $prevAbs -ExpectedVer $PreviousExpectedVersion
    if ($prevProps['ProductCode'] -eq $currentProps['ProductCode']) {
      throw "Previous and target MSIs share ProductCode ($($currentProps['ProductCode']))"
    }

    Write-Host "Installing previous MSI ($prevAbs, version $PreviousExpectedVersion) silently..."
    Invoke-MsiExec -MsiExecArgs "/i `"$prevAbs`" /qn" -LogFile (Join-Path $WorkLogDir 'install-prev.log')
    Assert-InstalledM31A -VersionToVerify $PreviousExpectedVersion -CheckWorker $false

    Write-Host "Upgrading silently via target MSI ($MsiAbs, version $ExpectedVersion)..."
    Invoke-MsiExec -MsiExecArgs "/i `"$MsiAbs`" /qn" -LogFile (Join-Path $WorkLogDir 'upgrade.log')
    Assert-InstalledM31A -VersionToVerify $ExpectedVersion -CheckWorker $true
  } else {
    Write-Host "Installing $MsiAbs silently..."
    Invoke-MsiExec -MsiExecArgs "/i `"$MsiAbs`" /qn" -LogFile (Join-Path $WorkLogDir 'install.log')
    Assert-InstalledM31A -VersionToVerify $ExpectedVersion -CheckWorker $true

    Write-Host "Reinstalling same MSI to verify idempotency..."
    Invoke-MsiExec -MsiExecArgs "/i `"$MsiAbs`" /qn" -LogFile (Join-Path $WorkLogDir 'reinstall.log')
    Assert-InstalledM31A -VersionToVerify $ExpectedVersion -CheckWorker $true
  }

  Write-Host "Uninstalling $MsiAbs silently..."
  Invoke-MsiExec -MsiExecArgs "/x `"$MsiAbs`" /qn" -LogFile (Join-Path $WorkLogDir 'uninstall.log')

  if (Test-Path (Join-Path $InstallDir 'm31a.exe')) {
    throw "Uninstallation failed: $InstallDir\m31a.exe still exists."
  }
  $remainingArp = @(Get-M31AUninstallEntries)
  if ($remainingArp.Count -ne 0) {
    throw "Uninstall left behind $($remainingArp.Count) Add/Remove Programs entries."
  }

  $postPath = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $postEntries = ($postPath -split ';') | Where-Object { $_ -ne '' } | ForEach-Object { $_.TrimEnd('\') }
  if ($postEntries -contains $InstallDir.TrimEnd('\')) {
    throw "PATH entry $InstallDir was not removed on uninstall: $postPath"
  }
  foreach ($orig in (($PrePath -split ';') | Where-Object { $_ -ne '' })) {
    # A pre-existing entry for our own install dir (from an earlier partial
    # run) is expected to be removed by uninstall; exclude it here.
    if ($orig.TrimEnd('\') -eq $InstallDir.TrimEnd('\')) { continue }
    if ($postEntries -notcontains $orig.TrimEnd('\')) {
      throw "Pre-existing Machine PATH entry was corrupted during uninstall: $orig"
    }
  }
  if (-not (Test-Path $SentinelFile)) {
    throw "User config sentinel $SentinelFile was deleted during uninstall."
  }

  if ($PortableZipPath) {
    $zipAbs = (Resolve-Path $PortableZipPath).Path
    $zipExtractDir = Join-Path ([System.IO.Path]::GetTempPath()) "m31a zip test-$PID"
    New-Item -ItemType Directory -Force -Path $zipExtractDir | Out-Null
    try {
      Expand-Archive -LiteralPath $zipAbs -DestinationPath $zipExtractDir -Force
      $zipExe = Join-Path $zipExtractDir 'm31a.exe'
      if (-not (Test-Path $zipExe) -or -not (Test-Path (Join-Path $zipExtractDir 'worker\worker-entry.js'))) {
        throw "Portable ZIP archive missing m31a.exe or worker\worker-entry.js in $zipExtractDir"
      }
      $zipVer = Invoke-CliChecked -Executable $zipExe -Arguments '--version'
      if ($zipVer.ExitCode -ne 0 -or $zipVer.Stdout -notmatch [regex]::Escape($ExpectedVersion)) {
        throw "Portable ZIP m31a.exe --version failed: exit=$($zipVer.ExitCode) out=$($zipVer.Stdout) err=$($zipVer.Stderr)"
      }
      $zipHelp = Invoke-CliChecked -Executable $zipExe -Arguments '--help'
      if ($zipHelp.ExitCode -ne 0 -or $zipHelp.Stdout -notmatch 'Usage: m31a') {
        throw "Portable ZIP m31a.exe --help failed: exit=$($zipHelp.ExitCode) err=$($zipHelp.Stderr)"
      }
      Write-Host "Verified portable ZIP extraction and execution in path with spaces ($zipExtractDir)."
    } finally {
      Remove-Item -Recurse -Force -Path $zipExtractDir -ErrorAction SilentlyContinue
    }
  }

  Write-Host 'Verified Windows MSI metadata, cross-version upgrade, execution without Node.js, PATH cleanup, portable ZIP, and user config preservation.'
} finally {
  Remove-Item -Recurse -Force -Path $WorkLogDir -ErrorAction SilentlyContinue
}
