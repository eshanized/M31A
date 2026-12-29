param(
  [Parameter(Mandatory = $true)]
  [string]$Version,

  [Parameter(Mandatory = $true)]
  [string]$Tag,

  [Parameter(Mandatory = $true)]
  [string]$ChecksumSha256,

  [string]$OutDir = 'dist/chocolatey',

  [string]$RepoSlug = 'eshanized/M31A',

  # Package icon URL. Defaults to a jsDelivr URL pinned to the release tag
  # (the PNG asset must exist in that tagged tree). Override only for a
  # metadata-only revision push against an older tag whose tree predates
  # the icon asset, pointing at a ref/commit that contains it.
  [string]$IconUrl = '',

  # Chocolatey package version. Defaults to $Version. For a metadata-only
  # revision of an already-published release (published versions are
  # immutable on chocolatey.org), pass a four-part revision such as
  # '2.7.1.20261229'; the download URL and checksum still come from
  # $Version/$Tag. Normal releases must not set this.
  [string]$PackageVersion = ''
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

$effectivePackageVersion = $Version
if ($PackageVersion) {
  if ($PackageVersion -ne $Version) {
    if ($PackageVersion -notmatch "^$([regex]::Escape($Version))\.(\d+)$") {
      throw "PackageVersion must equal Version ('$Version') or be a four-part revision of it such as '$Version.20261229' (got '$PackageVersion')."
    }
    # NuGet/Chocolatey normalize a trailing '.0' away (colliding with the
    # already-published three-part version) and reject revision numbers
    # above Int32.MaxValue at pack time (CHCU0001); reject both here with
    # a clear message instead of letting 'choco pack' discover them.
    $revision = $Matches[1]
    if ($revision -notmatch '^[1-9]\d*$') {
      throw "PackageVersion revision must be a positive integer without leading zeros (got '$PackageVersion')."
    }
    if ($revision.Length -gt 10 -or [long]$revision -gt 2147483647) {
      throw "PackageVersion revision exceeds the maximum supported value 2147483647 (got '$PackageVersion')."
    }
  }
  $effectivePackageVersion = $PackageVersion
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

# The Chocolatey listing icon is served from the repository asset below
# (rendered from assets/M31A_icon.svg; see assets/M31A_brand.md). Fail the
# release stamp if it is missing or malformed so a published package can
# never silently regress to the default placeholder icon (CPMR0033).
$iconAssetPath = Join-Path $repoRoot 'assets\chocolatey\m31a.png'
if (-not (Test-Path $iconAssetPath)) {
  throw "Chocolatey icon asset missing: $iconAssetPath (expected a 512x512 PNG rendered from assets/M31A_icon.svg)"
}
$iconBytes = [System.IO.File]::ReadAllBytes($iconAssetPath)
$pngSignature = @(137, 80, 78, 71, 13, 10, 26, 10)
$isPng = $iconBytes.Length -ge 24
if ($isPng) {
  for ($i = 0; $i -lt $pngSignature.Length; $i++) {
    if ($iconBytes[$i] -ne $pngSignature[$i]) { $isPng = $false; break }
  }
}
function Read-BigEndianUInt32([byte[]]$Bytes, [int]$Offset) {
  return ([uint32]$Bytes[$Offset] -shl 24) -bor ([uint32]$Bytes[$Offset + 1] -shl 16) -bor `
    ([uint32]$Bytes[$Offset + 2] -shl 8) -bor [uint32]$Bytes[$Offset + 3]
}
# PNG IHDR width/height are big-endian uint32 at byte offsets 16 and 20.
if (-not $isPng -or (Read-BigEndianUInt32 $iconBytes 16) -ne 512 -or (Read-BigEndianUInt32 $iconBytes 20) -ne 512) {
  throw "Chocolatey icon asset is not a 512x512 PNG: $iconAssetPath"
}

if (-not $IconUrl) {
  if ($effectivePackageVersion -ne $Version) {
    # A metadata revision targets an already-published release whose tag
    # may predate the icon asset; the tag-pinned default URL would then
    # 404 and silently regress the listing to the placeholder icon.
    # Refuse to stamp until the maintainer picks a ref/commit that
    # actually contains assets/chocolatey/m31a.png.
    throw "Metadata revision $effectivePackageVersion requires an explicit -IconUrl pointing at a ref/commit that contains assets/chocolatey/m31a.png (the tag-pinned URL for $Tag may not exist)."
  }
  $IconUrl = "https://cdn.jsdelivr.net/gh/$RepoSlug@$Tag/assets/chocolatey/m31a.png"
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
  '__VERSION__' = $effectivePackageVersion
  '__RELEASE_NOTES_URL__' = $releaseNotesUrl
  '__ICON_URL__' = $IconUrl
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
  $nuspec = [xml](Get-Content -LiteralPath $nuspecPath -Raw)
} catch {
  throw "Generated nuspec is not well-formed XML: $($_.Exception.Message)"
}

# Validate the stamped listing metadata so branding regressions fail the
# release instead of reaching chocolatey.org: iconUrl must be a
# ref/commit-pinned jsDelivr (or Statically) HTTPS URL for this
# repository's icon asset -- an allowlist, not just a suffix check, so an
# arbitrary host or a raw GitHub URL (CPMR0076) cannot slip through --
# and the description must be present, within the 4000-char limit
# (CPMR0026), use valid Markdown headings (CPMR0030), and keep its
# essential installation section.
$metadata = $nuspec.package.metadata
if ($metadata.version -ne $effectivePackageVersion) {
  throw "Generated nuspec version '$($metadata.version)' does not match expected package version '$effectivePackageVersion'."
}
$generatedIconUrl = [string]$metadata.iconUrl
$repoSlugPattern = [regex]::Escape($RepoSlug)
$validIconUrlPattern = "^(?:https://cdn\.jsdelivr\.net/gh/${repoSlugPattern}@[^/@?#]+/assets/chocolatey/m31a\.png|https://cdn\.statically\.io/gh/${repoSlugPattern}/[^/@?#]+/assets/chocolatey/m31a\.png)$"
if ($generatedIconUrl -notmatch $validIconUrlPattern) {
  throw "Generated nuspec iconUrl is missing or not a pinned jsDelivr/Statically URL for $RepoSlug's assets/chocolatey/m31a.png (got '$generatedIconUrl')."
}
$description = [string]$metadata.description
if ($description.Length -lt 30 -or $description.Length -gt 4000) {
  throw "Generated nuspec description length $($description.Length) is outside the allowed 30..4000 characters (CPMR0026/CPMR0032)."
}
if ($description -match '(?m)^#{1,6}[^ #]') {
  throw 'Generated nuspec description contains an invalid Markdown heading (CPMR0030).'
}
foreach ($requiredSection in @('## Installation and first run', 'choco install m31a -y', 'm31a --help', 'SHA-256')) {
  if (-not $description.Contains($requiredSection)) {
    throw "Generated nuspec description is missing essential content: '$requiredSection'."
  }
}
if (-not $metadata.summary) {
  throw 'Generated nuspec is missing a summary.'
}

Write-Host "Stamped Chocolatey package template for M31A $effectivePackageVersion (tag $Tag, iconUrl $generatedIconUrl) in $packageDir"
Write-Host "Run 'choco pack' inside that directory to produce the .nupkg."
