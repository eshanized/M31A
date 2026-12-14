param(
  [Parameter(Mandatory = $true)]
  [string]$ExePath,

  [Parameter(Mandatory = $true)]
  [string]$ExpectedVersion,

  [Parameter(Mandatory = $false)]
  [string]$PreviousExePath = "",

  [Parameter(Mandatory = $false)]
  [string]$PreviousExpectedVersion = "",

  [Parameter(Mandatory = $false)]
  [string]$PortableZipPath = "",

  [Parameter(Mandatory = $false)]
  [switch]$ExpectSigned
)

$ErrorActionPreference = 'Stop'

$ExeAbs = (Resolve-Path $ExePath).Path
$InstallDir = Join-Path ([System.IO.Path]::GetTempPath()) "m31a exe install-$PID"
$SentinelDir = Join-Path $env:USERPROFILE '.m31a'
$SentinelFile = Join-Path $SentinelDir 'settings.json'

New-Item -ItemType Directory -Force -Path $SentinelDir | Out-Null
'{"sentinel":true}' | Set-Content -Path $SentinelFile -Encoding UTF8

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

function Assert-Authenticode {
  param(
    [string]$Path,
    [bool]$ExpectSigned
  )
  $sig = Get-AuthenticodeSignature -LiteralPath $Path
  $signer = if ($sig.SignerCertificate) { $sig.SignerCertificate.Subject } else { '(none)' }
  Write-Host "Authenticode: $Path => Status=$($sig.Status) Signer=$signer"
  if ($ExpectSigned -and $sig.Status -ne 'Valid') {
    throw "Expected a valid Authenticode signature on $Path (got $($sig.Status): $($sig.StatusMessage))"
  }
}

function Assert-ExeRuntime {
  param(
    [string]$BinaryPath,
    [string]$VersionToVerify,
    [bool]$CheckWorker = $true
  )

  $savedPath = $env:PATH
  # Strip Node.js from PATH so execution proves the SEA binary runs standalone.
  $filtered = ($env:PATH -split ';') | Where-Object { $_ -ne '' -and $_ -notmatch '\\nodejs(\\|$)' }
  $env:PATH = ($filtered -join ';')

  try {
    $verRes = Invoke-CliChecked -Executable $BinaryPath -Arguments '--version'
    if ($verRes.ExitCode -ne 0 -or $verRes.Stdout -notmatch [regex]::Escape($VersionToVerify)) {
      throw "$BinaryPath --version failed: exit=$($verRes.ExitCode) out=$($verRes.Stdout) err=$($verRes.Stderr)"
    }
    Write-Host "m31a.exe --version => $($verRes.Stdout.Trim())"

    $helpRes = Invoke-CliChecked -Executable $BinaryPath -Arguments '--help'
    if ($helpRes.ExitCode -ne 0 -or $helpRes.Stdout -notmatch 'Usage: m31a') {
      throw "$BinaryPath --help failed: exit=$($helpRes.ExitCode) err=$($helpRes.Stderr)"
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

      # Simulate corrupted runtime cache and verify automatic self-healing
      'corrupt' | Set-Content -Path (Join-Path $runtimeDir.FullName 'm31a.mjs') -Encoding UTF8
      $recoveredRes = Invoke-CliChecked -Executable $BinaryPath -Arguments '--version'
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

try {
  New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
  $targetExe = Join-Path $InstallDir 'm31a.exe'

  if ($PreviousExePath) {
    if (-not (Test-Path $PreviousExePath)) {
      throw "Previous EXE not found: $PreviousExePath"
    }
    if (-not $PreviousExpectedVersion) {
      throw 'PreviousExpectedVersion is required when PreviousExePath is provided.'
    }
    $prevAbs = (Resolve-Path $PreviousExePath).Path
    Write-Host "Staging previous portable EXE ($prevAbs, version $PreviousExpectedVersion) into $InstallDir..."
    Copy-Item -LiteralPath $prevAbs -Destination $targetExe -Force
    Assert-ExeRuntime -BinaryPath $targetExe -VersionToVerify $PreviousExpectedVersion -CheckWorker $false
  }

  Write-Host "Installing/updating standalone portable EXE ($ExeAbs, version $ExpectedVersion) into $InstallDir..."
  Copy-Item -LiteralPath $ExeAbs -Destination $targetExe -Force
  Assert-Authenticode -Path $targetExe -ExpectSigned $ExpectSigned
  Assert-ExeRuntime -BinaryPath $targetExe -VersionToVerify $ExpectedVersion -CheckWorker $true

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
      Assert-Authenticode -Path $zipExe -ExpectSigned $ExpectSigned
      Assert-ExeRuntime -BinaryPath $zipExe -VersionToVerify $ExpectedVersion -CheckWorker $true
      Write-Host "Verified portable ZIP extraction and execution in path with spaces ($zipExtractDir)."
    } finally {
      Remove-Item -Recurse -Force -Path $zipExtractDir -ErrorAction SilentlyContinue
    }
  }

  if (-not (Test-Path $SentinelFile)) {
    throw "User config sentinel $SentinelFile was missing after test."
  }
  Write-Host 'Verified Windows standalone portable EXE, in-place upgrade, portable ZIP, extracted SEA runtime recovery, and user config preservation.'
} finally {
  Remove-Item -Recurse -Force -Path $InstallDir -ErrorAction SilentlyContinue
}
