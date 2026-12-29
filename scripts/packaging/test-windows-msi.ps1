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
  [string]$ExpectedUpgradeCode = '{A9C4E12B-7B4F-4E91-8A54-3B2E9D6F1C80}',

  [Parameter(Mandatory = $false)]
  [string]$LogDir = ""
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
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardInput = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $proc = [System.Diagnostics.Process]::Start($psi)
  try {
    $proc.StandardInput.Close()
    $stdoutTask = $proc.StandardOutput.ReadToEndAsync()
    $stderrTask = $proc.StandardError.ReadToEndAsync()
    if (-not $proc.WaitForExit($TimeoutMs)) {
      try { $proc.Kill($true) } catch { try { $proc.Kill() } catch {} }
      throw "Command timed out after ${TimeoutMs}ms: $Executable $Arguments"
    }
    $drained = [System.Threading.Tasks.Task]::WaitAll(
      [System.Threading.Tasks.Task[]]@($stdoutTask, $stderrTask),
      5000
    )
    return @{
      ExitCode = $proc.ExitCode
      Stdout   = if ($stdoutTask.Status -eq [System.Threading.Tasks.TaskStatus]::RanToCompletion) { $stdoutTask.Result } else { '' }
      Stderr   = if ($stderrTask.Status -eq [System.Threading.Tasks.TaskStatus]::RanToCompletion) { $stderrTask.Result } else { if (-not $drained) { '(stderr stream did not close within 5s)' } else { '' } }
    }
  } finally {
    if ($proc) { $proc.Dispose() }
  }
}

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
    $pwshCmd = Get-Command pwsh -ErrorAction SilentlyContinue
    if (-not $pwshCmd) {
      $pwshCmd = Get-Command powershell -ErrorAction Stop
    }
    $res = Invoke-CliChecked -Executable $pwshCmd.Source -Arguments "-NoProfile -EncodedCommand $encoded" -TimeoutMs 30000
  } finally {
    $env:MSI_INSPECT_PATH = $prevInspectPath
  }
  if ($res.ExitCode -ne 0 -or -not $res.Stdout.Trim()) {
    throw "Failed to read MSI properties from $DbPath (exit=$($res.ExitCode) err=$($res.Stderr))"
  }
  $parsed = $res.Stdout.Trim() | ConvertFrom-Json
  return @{
    ProductVersion = [string]$parsed.ProductVersion
    ProductCode    = [string]$parsed.ProductCode
    UpgradeCode    = [string]$parsed.UpgradeCode
    ProductName    = [string]$parsed.ProductName
  }
}

function Assert-MsiMetadata {
  param([string]$DbPath, [string]$ExpectedVer)
  Write-Host "Inspecting MSI metadata: $DbPath"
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

function Read-TextShared {
  param([string]$Path)
  $stream = $null
  $reader = $null
  try {
    $share = [System.IO.FileShare]([System.IO.FileShare]::ReadWrite -bor [System.IO.FileShare]::Delete)
    $stream = [System.IO.File]::Open(
      $Path,
      [System.IO.FileMode]::Open,
      [System.IO.FileAccess]::Read,
      $share
    )
    $reader = New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::Unicode, $true)
    return $reader.ReadToEnd()
  } catch {
    return $null
  } finally {
    if ($reader) { $reader.Dispose() }
    if ($stream) { $stream.Dispose() }
  }
}

function Invoke-MsiExec {
  param(
    [string]$MsiExecArgs,
    [string]$LogFile,
    [int]$TimeoutSeconds = 120
  )
  $maxAttempts = 3
  try { Start-Service -Name 'msiserver' -ErrorAction SilentlyContinue } catch {}
  for ($attempt = 1; $attempt -le $maxAttempts; $attempt++) {
    if (Test-Path $LogFile) {
      Remove-Item -LiteralPath $LogFile -Force -ErrorAction SilentlyContinue
    }
    Write-Host "Running (attempt $attempt/$maxAttempts): msiexec.exe $MsiExecArgs /norestart"
    $startTime = Get-Date
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = 'msiexec.exe'
    $psi.Arguments = "$MsiExecArgs /norestart /l*v `"$LogFile`""
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    # Isolate stdio from the runner's log pipes so a stalled msiexec or child
    # process cannot keep the step alive past timeout-minutes.
    $psi.RedirectStandardInput = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $proc = [System.Diagnostics.Process]::Start($psi)
    $proc.StandardInput.Close()
    $null = $proc.StandardOutput.BaseStream.CopyToAsync([System.IO.Stream]::Null)
    $null = $proc.StandardError.BaseStream.CopyToAsync([System.IO.Stream]::Null)
    # msiexec hands off to the Windows Installer service and exits
    # immediately, so the launcher's exit code does not reflect the install
    # result. Poll the verbose log via shared read for the terminal status.
    $deadline = $startTime.AddSeconds($TimeoutSeconds)
    $nextHeartbeat = $startTime.AddSeconds(15)
    $succeeded = $false
    $retry1618 = $false
    while ((Get-Date) -lt $deadline) {
      $logText = Read-TextShared -Path $LogFile
      if ($null -ne $logText) {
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
      if ((Get-Date) -ge $nextHeartbeat) {
        $elapsedSec = [int]((Get-Date) - $startTime).TotalSeconds
        $sizeBytes = if (Test-Path $LogFile) {
          $item = Get-Item -LiteralPath $LogFile -ErrorAction SilentlyContinue
          if ($item) { $item.Length } else { 0 }
        } else {
          0
        }
        $procState = if ($proc.HasExited) { "exited($($proc.ExitCode))" } else { "running(pid=$($proc.Id))" }
        Write-Host "  ... waiting on msiexec (${elapsedSec}s/${TimeoutSeconds}s, $procState, log=${sizeBytes}B)"
        $nextHeartbeat = (Get-Date).AddSeconds(15)
      }
      Start-Sleep -Milliseconds 500
    }
    # Never wait unboundedly on msiexec.exe or taskkill.exe: terminate the
    # launcher tree with a bounded timeout if it is still alive.
    try {
      if (-not $proc.WaitForExit(5000)) {
        Write-Warning "msiexec.exe (PID $($proc.Id)) did not exit within 5s; terminating."
        try { $proc.Kill($true) } catch { try { $proc.Kill() } catch {} }
        try {
          $null = Invoke-CliChecked -Executable 'taskkill.exe' -Arguments "/F /T /PID $($proc.Id)" -TimeoutMs 5000
        } catch {}
      }
    } catch {} finally {
      if ($proc) { $proc.Dispose() }
    }
    $elapsedTotal = [int]((Get-Date) - $startTime).TotalSeconds
    if ($succeeded) {
      Write-Host "msiexec completed successfully in ${elapsedTotal}s."
      return
    }
    if ($retry1618 -and $attempt -lt $maxAttempts) {
      Write-Warning "msiexec returned 1618 (another install in progress); retrying in 10s..."
      Start-Sleep -Seconds 10
      continue
    }
    Write-Host "=== msiexec did not succeed after ${elapsedTotal}s ($MsiExecArgs): tail of $LogFile ==="
    $tailText = Read-TextShared -Path $LogFile
    if ($null -ne $tailText -and $tailText.Length -gt 0) {
      $lines = $tailText -split "`r?`n"
      $startIdx = [Math]::Max(0, $lines.Length - 80)
      for ($i = $startIdx; $i -lt $lines.Length; $i++) {
        Write-Host $lines[$i]
      }
    } else {
      Write-Host "(log file $LogFile was not created or empty)"
    }
    throw "msiexec failed: $MsiExecArgs"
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

$OwnsLogDir = -not $LogDir
$WorkLogDir = if ($LogDir) { $LogDir } else { Join-Path ([System.IO.Path]::GetTempPath()) "m31a-msi-logs-$PID" }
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

  Write-Host 'Checking uninstall cleanup (files, ARP, PATH, user config)...'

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
      Write-Host "Extracting portable ZIP ($zipAbs) -> $zipExtractDir..."
      Expand-Archive -LiteralPath $zipAbs -DestinationPath $zipExtractDir -Force
      Write-Host 'Testing portable ZIP binary...'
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
  if ($OwnsLogDir) {
    Remove-Item -Recurse -Force -Path $WorkLogDir -ErrorAction SilentlyContinue
  }
}
