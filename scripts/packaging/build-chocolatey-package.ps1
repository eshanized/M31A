param(
  [Parameter(Mandatory = $true)]
  [string]$Version,

  [Parameter(Mandatory = $true)]
  [string]$Tag,

  [Parameter(Mandatory = $true)]
  [string]$ChecksumSha256,

  [string]$OutDir = 'dist/chocolatey',

  [string]$RepoSlug = 'eshanized/M31A'
)

$ErrorActionPreference = 'Stop'

# Chocolatey publishes stable upstream versions only; prerelease tags
# (e.g. 0.2.3-nightly.1) must not be pushed as community packages.
if ($Version -notmatch '^\d+\.\d+\.\d+$') {
  throw "Chocolatey package requires a stable x.y.z version (got '$Version'). Prerelease versions are not published to Chocolatey."
}
if ($ChecksumSha256 -notmatch '^[0-9a-fA-F]{64}$') {
  throw "ChecksumSha256 must be a 64-character SHA-256 hex digest (got '$ChecksumSha256')."
}
if (-not $Tag.StartsWith('v')) {
  $Tag = "v$Tag"
}

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$templateDir = Join-Path $repoRoot 'packaging\chocolatey'
foreach ($required in @('m31a.nuspec', 'tools\chocolateyinstall.ps1', 'tools\chocolateyuninstall.ps1')) {
  if (-not (Test-Path (Join-Path $templateDir $required))) {
    throw "Chocolatey template file missing: $required"
  }
}
$licensePath = Join-Path $repoRoot 'LICENSE'
if (-not (Test-Path $licensePath)) {
  throw "Repository LICENSE not found at $licensePath"
}

$resolvedOutDir = if ([System.IO.Path]::IsPathRooted($OutDir)) {
  $OutDir
} else {
  Join-Path $repoRoot $OutDir
}
$packageDir = Join-Path $resolvedOutDir 'package'
if (Test-Path $packageDir) {
  Remove-Item -Recurse -Force $packageDir
}
New-Item -ItemType Directory -Force -Path $packageDir | Out-Null
Copy-Item -Recurse -Force (Join-Path $templateDir '*') $packageDir
Copy-Item -LiteralPath $licensePath -Destination (Join-Path $packageDir 'LICENSE.txt')

$downloadUrl = "https://github.com/$RepoSlug/releases/download/$Tag/m31a-$Tag-win32-x64.zip"
$releaseNotesUrl = "https://github.com/$RepoSlug/releases/tag/$Tag"
$replacements = @{
  '__VERSION__' = $Version
  '__RELEASE_NOTES_URL__' = $releaseNotesUrl
  '__DOWNLOAD_URL__' = $downloadUrl
  '__SHA256__' = $ChecksumSha256.ToLowerInvariant()
}

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
foreach ($relPath in @('m31a.nuspec', 'tools\chocolateyinstall.ps1')) {
  $path = Join-Path $packageDir $relPath
  $text = [System.IO.File]::ReadAllText($path)
  foreach ($token in $replacements.Keys) {
    $text = $text.Replace($token, $replacements[$token])
  }
  [System.IO.File]::WriteAllText($path, $text, $utf8NoBom)
}

# Fail fast on leftover tokens: a published package must never ship
# placeholders that would break the install script at runtime.
foreach ($file in Get-ChildItem -Recurse -File $packageDir) {
  $content = [System.IO.File]::ReadAllText($file.FullName)
  if ($content -match '__[A-Z_]+__') {
    throw "Unreplaced token remains in generated package file: $($file.FullName)"
  }
}

$nuspecPath = Join-Path $packageDir 'm31a.nuspec'
try {
  [xml](Get-Content -LiteralPath $nuspecPath -Raw) | Out-Null
} catch {
  throw "Generated nuspec is not well-formed XML: $($_.Exception.Message)"
}

Write-Host "Stamped Chocolatey package template for M31A $Version (tag $Tag) in $packageDir"
Write-Host "Run 'choco pack' inside that directory to produce the .nupkg."
