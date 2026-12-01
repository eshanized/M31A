import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgDir = join(__dirname, '..');
const repoRoot = join(pkgDir, '..', '..');
const stageDir = join(pkgDir, 'dist', 'vsix-stage');
const extensionStageDir = join(stageDir, 'extension');
const outputVsix = join(pkgDir, 'm31a-vscode-ide-companion.vsix');

const pkgJson = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
const version = pkgJson.version || '0.2.0';
const publisher = pkgJson.publisher || 'eshanized';
const name = pkgJson.name || 'm31a-ide-companion';
const displayName = pkgJson.displayName || 'M31A Agent Bridge for VS Code';
const description = pkgJson.description || '';

function escapeXml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

rmSync(stageDir, { recursive: true, force: true });
mkdirSync(join(extensionStageDir, 'dist'), { recursive: true });

const contentTypesXml = `<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension=".cjs" ContentType="application/javascript"/>
  <Default Extension=".js" ContentType="application/javascript"/>
  <Default Extension=".json" ContentType="application/json"/>
  <Default Extension=".map" ContentType="application/json"/>
  <Default Extension=".md" ContentType="text/markdown"/>
  <Default Extension=".png" ContentType="image/png"/>
  <Default Extension=".svg" ContentType="image/svg+xml"/>
  <Default Extension=".txt" ContentType="text/plain"/>
  <Default Extension=".vsixmanifest" ContentType="text/xml"/>
</Types>
`;

const readmePath = join(pkgDir, 'README.md');
const hasReadme = existsSync(readmePath);
const changelogPath = join(pkgDir, 'CHANGELOG.md');
const hasChangelog = existsSync(changelogPath);
const iconRelPath = typeof pkgJson.icon === 'string' ? pkgJson.icon : '';
const iconSourcePath = iconRelPath ? join(pkgDir, iconRelPath) : null;
const hasIcon = Boolean(iconSourcePath && existsSync(iconSourcePath));
const iconVsixPath = hasIcon
  ? `extension/${iconRelPath.replaceAll('\\', '/').replace(/^\.\//, '')}`
  : '';
const pkgLicensePath = join(pkgDir, 'LICENSE');
const rootLicensePath = join(repoRoot, 'LICENSE');
const licensePath = existsSync(pkgLicensePath)
  ? pkgLicensePath
  : existsSync(rootLicensePath)
    ? rootLicensePath
    : null;

const categories = Array.isArray(pkgJson.categories)
  ? pkgJson.categories.join(',')
  : 'AI,Other';
const tags = Array.isArray(pkgJson.keywords) ? pkgJson.keywords.join(',') : '';
const repoUrl =
  typeof pkgJson.repository === 'string'
    ? pkgJson.repository
    : pkgJson.repository?.url || '';
const bugsUrl =
  typeof pkgJson.bugs === 'string' ? pkgJson.bugs : pkgJson.bugs?.url || '';
const homepageUrl =
  typeof pkgJson.homepage === 'string' ? pkgJson.homepage : '';
const vscodeEngine = pkgJson.engines?.vscode || '^1.85.0';
const bannerColor = pkgJson.galleryBanner?.color || '';
const bannerTheme = pkgJson.galleryBanner?.theme || '';

const properties = [
  `      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="${escapeXml(vscodeEngine)}"/>`,
  ...(bannerColor
    ? [
        `      <Property Id="Microsoft.VisualStudio.Services.Branding.Color" Value="${escapeXml(bannerColor)}"/>`,
      ]
    : []),
  ...(bannerTheme
    ? [
        `      <Property Id="Microsoft.VisualStudio.Services.Branding.Theme" Value="${escapeXml(bannerTheme)}"/>`,
      ]
    : []),
  ...(repoUrl
    ? [
        `      <Property Id="Microsoft.VisualStudio.Services.Links.Source" Value="${escapeXml(repoUrl)}"/>`,
        `      <Property Id="Microsoft.VisualStudio.Services.Links.GitHub" Value="${escapeXml(repoUrl)}"/>`,
      ]
    : []),
  ...(homepageUrl
    ? [
        `      <Property Id="Microsoft.VisualStudio.Services.Links.Getstarted" Value="${escapeXml(homepageUrl)}"/>`,
      ]
    : []),
  ...(bugsUrl
    ? [
        `      <Property Id="Microsoft.VisualStudio.Services.Links.Support" Value="${escapeXml(bugsUrl)}"/>`,
      ]
    : []),
  '      <Property Id="Microsoft.VisualStudio.Code.ExecutesCode" Value="true"/>',
  ...(pkgJson.qna === 'marketplace'
    ? [
        '      <Property Id="Microsoft.VisualStudio.Services.EnableMarketplaceQnA" Value="true"/>',
      ]
    : []),
  '      <Property Id="Microsoft.VisualStudio.Services.GitHubFlavoredMarkdown" Value="true"/>',
  '      <Property Id="Microsoft.VisualStudio.Services.Content.Pricing" Value="Free"/>',
].join('\n');

const galleryFlags = ['Public', ...(pkgJson.preview ? ['Preview'] : [])].join(
  ' ',
);

const assets = [
  '    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/>',
  ...(hasReadme
    ? [
        '    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true"/>',
      ]
    : []),
  ...(hasChangelog
    ? [
        '    <Asset Type="Microsoft.VisualStudio.Services.Content.Changelog" Path="extension/CHANGELOG.md" Addressable="true"/>',
      ]
    : []),
  ...(licensePath
    ? [
        '    <Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE.txt" Addressable="true"/>',
      ]
    : []),
  ...(hasIcon
    ? [
        `    <Asset Type="Microsoft.VisualStudio.Services.Icons.Default" Path="${escapeXml(iconVsixPath)}" Addressable="true"/>`,
      ]
    : []),
].join('\n');

const vsixManifest = `<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="${escapeXml(name)}" Version="${escapeXml(version)}" Publisher="${escapeXml(publisher)}"/>
    <DisplayName>${escapeXml(displayName)}</DisplayName>
    <Description xml:space="preserve">${escapeXml(description)}</Description>${tags ? `\n    <Tags>${escapeXml(tags)}</Tags>` : ''}
    <Categories>${escapeXml(categories)}</Categories>
    <GalleryFlags>${escapeXml(galleryFlags)}</GalleryFlags>
    <Properties>
${properties}
    </Properties>${licensePath ? '\n    <License>extension/LICENSE.txt</License>' : ''}${hasIcon ? `\n    <Icon>${escapeXml(iconVsixPath)}</Icon>` : ''}
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio.Code"/>
  </Installation>
  <Dependencies/>
  <Assets>
${assets}
  </Assets>
</PackageManifest>
`;

const packagedManifest = {
  name,
  displayName,
  description,
  version,
  publisher,
  author: pkgJson.author,
  license: pkgJson.license,
  homepage: pkgJson.homepage,
  bugs: pkgJson.bugs,
  repository: pkgJson.repository,
  qna: pkgJson.qna,
  icon: pkgJson.icon,
  galleryBanner: pkgJson.galleryBanner,
  keywords: pkgJson.keywords,
  engines: pkgJson.engines,
  categories: pkgJson.categories,
  activationEvents: pkgJson.activationEvents,
  main: pkgJson.main,
  contributes: pkgJson.contributes,
};

writeFileSync(join(stageDir, '[Content_Types].xml'), contentTypesXml);
writeFileSync(join(stageDir, 'extension.vsixmanifest'), vsixManifest);
writeFileSync(
  join(extensionStageDir, 'package.json'),
  `${JSON.stringify(packagedManifest, null, 2)}\n`,
);

copyFileSync(
  join(pkgDir, 'dist', 'extension.cjs'),
  join(extensionStageDir, 'dist', 'extension.cjs'),
);

if (hasReadme) {
  copyFileSync(readmePath, join(extensionStageDir, 'README.md'));
}

if (hasChangelog) {
  copyFileSync(changelogPath, join(extensionStageDir, 'CHANGELOG.md'));
}

if (licensePath) {
  copyFileSync(licensePath, join(extensionStageDir, 'LICENSE.txt'));
}

if (hasIcon && iconSourcePath) {
  const destIconPath = join(
    extensionStageDir,
    iconRelPath.replaceAll('\\', '/').replace(/^\.\//, ''),
  );
  mkdirSync(dirname(destIconPath), { recursive: true });
  copyFileSync(iconSourcePath, destIconPath);
}

rmSync(outputVsix, { force: true });

try {
  execFileSync('zip', ['-r', '-q', outputVsix, '.'], { cwd: stageDir });
} catch {
  execFileSync(
    'python3',
    [
      '-c',
      [
        'import os, sys, zipfile',
        'stage, out = sys.argv[1], sys.argv[2]',
        'with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as zf:',
        '  for root, _, files in os.walk(stage):',
        '    for f in files:',
        '      full = os.path.join(root, f)',
        '      zf.write(full, os.path.relpath(full, stage))',
      ].join('\n'),
      stageDir,
      outputVsix,
    ],
    { cwd: stageDir },
  );
}

rmSync(stageDir, { recursive: true, force: true });
console.log(`Packaged VSIX at ${outputVsix}`);
