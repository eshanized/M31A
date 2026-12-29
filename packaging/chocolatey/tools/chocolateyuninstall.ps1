$ErrorActionPreference = 'Stop'

$toolsDir = Split-Path $MyInvocation.MyCommand.Path

# Remove the extracted payload. Chocolatey removes the m31a shim itself;
# keep this explicit so no stale binaries remain if the tools directory
# is reused. Companion directories mirror REQUIRED_COMPANION_DIRS in
# scripts/packaging/metadata.mjs, plus vendor/ and fonts/, which also
# ship in the release ZIP payload (see copyExternalBundleAssets in
# scripts/build_binary.js).
foreach ($name in @('m31a.exe', 'worker', 'builtin', 'bundled', 'docs', 'vendor', 'fonts')) {
  $target = Join-Path $toolsDir $name
  if (Test-Path $target) {
    Remove-Item -LiteralPath $target -Recurse -Force
  }
}
