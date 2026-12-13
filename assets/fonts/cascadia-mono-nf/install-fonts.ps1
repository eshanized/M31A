<#
.SYNOPSIS
  Installs the bundled Cascadia Mono NF fonts for the current Windows user.

.DESCRIPTION
  Copies CascadiaMonoNF-*.ttf next to this script into
  %LOCALAPPDATA%\Microsoft\Windows\Fonts and registers them under
  HKCU\Software\Microsoft\Windows NT\CurrentVersion\Fonts.
  No administrator rights are required. Restart Windows Terminal (and set
  your profile font face to "Cascadia Mono NF") afterwards.
#>
$ErrorActionPreference = 'Stop'

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$userFontsDir = Join-Path $env:LOCALAPPDATA 'Microsoft\Windows\Fonts'
New-Item -ItemType Directory -Force -Path $userFontsDir | Out-Null

$fonts = @(
    @{ File = 'CascadiaMonoNF-Regular.ttf';    Name = 'Cascadia Mono NF (TrueType)' }
    @{ File = 'CascadiaMonoNF-Bold.ttf';       Name = 'Cascadia Mono NF Bold (TrueType)' }
    @{ File = 'CascadiaMonoNF-Italic.ttf';     Name = 'Cascadia Mono NF Italic (TrueType)' }
    @{ File = 'CascadiaMonoNF-BoldItalic.ttf'; Name = 'Cascadia Mono NF Bold Italic (TrueType)' }
)

$registryKey = 'HKCU\Software\Microsoft\Windows NT\CurrentVersion\Fonts'
foreach ($font in $fonts) {
    $sourcePath = Join-Path $scriptDir $font.File
    if (-not (Test-Path -LiteralPath $sourcePath)) {
        throw "Bundled font not found: $sourcePath"
    }
    Copy-Item -LiteralPath $sourcePath -Destination (Join-Path $userFontsDir $font.File) -Force
    & reg.exe add $registryKey /v $font.Name /t REG_SZ /d $font.File /f | Out-Null
    Write-Host "Installed $($font.File)"
}

Write-Host ''
Write-Host 'Done. In Windows Terminal, set your profile font to "Cascadia Mono NF"'
Write-Host '(Settings > Profiles > Appearance > Font face), then restart Windows Terminal.'
