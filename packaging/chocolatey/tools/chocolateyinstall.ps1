$ErrorActionPreference = 'Stop'

$toolsDir = Split-Path $MyInvocation.MyCommand.Path
$packageName = $env:ChocolateyPackageName
$url64 = '__DOWNLOAD_URL__'
$checksum64 = '__SHA256__'
$zipPath = Join-Path $toolsDir 'm31a-win32-x64.zip'

# Download the published ZIP, verify it against the release SHA-256
# checksum, and extract it into the tools directory. The ZIP contains
# m31a.exe plus its companion runtime directories (worker/, builtin/,
# bundled/, docs/, examples/) at the archive root, so extracting there
# puts m31a.exe where Chocolatey creates its shim and `m31a` is on
# PATH after install.
Get-ChocolateyWebFile `
  -PackageName $packageName `
  -FileFullPath $zipPath `
  -Url64 $url64 `
  -Checksum64 $checksum64 `
  -ChecksumType64 'sha256'

Get-ChocolateyUnzip `
  -PackageName $packageName `
  -FileFullPath $zipPath `
  -Destination $toolsDir

Remove-Item -LiteralPath $zipPath -Force

Write-Host "M31A installed. Run 'm31a --help' to get started."
