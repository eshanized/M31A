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
const publisher = pkgJson.publisher || 'm31a';
const name = pkgJson.name || 'vscode-ide-companion';
const displayName = pkgJson.displayName || 'M31A Companion';
const description = pkgJson.description || '';

rmSync(stageDir, { recursive: true, force: true });
mkdirSync(join(extensionStageDir, 'dist'), { recursive: true });

const contentTypesXml = `<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension=".cjs" ContentType="application/javascript"/>
  <Default Extension=".js" ContentType="application/javascript"/>
  <Default Extension=".json" ContentType="application/json"/>
  <Default Extension=".map" ContentType="application/json"/>
  <Default Extension=".md" ContentType="text/markdown"/>
  <Default Extension=".txt" ContentType="text/plain"/>
  <Default Extension=".vsixmanifest" ContentType="text/xml"/>
</Types>
`;

const vsixManifest = `<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="${name}" Version="${version}" Publisher="${publisher}"/>
    <DisplayName>${displayName}</DisplayName>
    <Description xml:space="preserve">${description}</Description>
    <Categories>AI,Other</Categories>
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio.Code"/>
  </Installation>
  <Dependencies/>
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/>
    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true"/>
    <Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE" Addressable="true"/>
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
  repository: pkgJson.repository,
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

if (existsSync(join(pkgDir, 'README.md'))) {
  copyFileSync(join(pkgDir, 'README.md'), join(extensionStageDir, 'README.md'));
}

const licensePath = join(repoRoot, 'LICENSE');
if (existsSync(licensePath)) {
  copyFileSync(licensePath, join(extensionStageDir, 'LICENSE'));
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
