#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { parseArgs } from 'node:util';
import {
  formatTargetVersions,
  requireMsiVersion,
  resolveArtifactPaths,
  validatePayloadDir,
  WINDOWS_UPGRADE_CODE,
} from './metadata.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '../..');

function redactSecret(text, secret) {
  if (!secret) return text;
  return text.replaceAll(secret, '******');
}

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit', shell: false });
  if (result.status !== 0) {
    if (result.error) throw result.error;
    throw new Error(
      `Command failed with exit code ${result.status}: ${command} ${args.join(' ')}`,
    );
  }
}

function resolveSignTool() {
  if (process.env['WINDOWS_SIGNTOOL_PATH'])
    return process.env['WINDOWS_SIGNTOOL_PATH'];
  const probe = spawnSync('where.exe', ['signtool'], {
    encoding: 'utf8',
    shell: false,
  });
  if (probe.status === 0 && probe.stdout?.trim()) return 'signtool';
  const kitRoots = [
    join(
      process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
      'Windows Kits',
      '10',
      'bin',
    ),
    join(
      process.env['ProgramFiles'] || 'C:\\Program Files',
      'Windows Kits',
      '10',
      'bin',
    ),
  ];
  for (const kitRoot of kitRoots) {
    if (!existsSync(kitRoot)) continue;
    for (const version of readdirSync(kitRoot).sort().reverse()) {
      const candidate = join(kitRoot, version, 'x64', 'signtool.exe');
      if (existsSync(candidate)) return candidate;
    }
  }
  return 'signtool';
}

function resolveWix(requested) {
  if (requested !== 'wix') return requested;
  if (process.env['WIX_EXE']) return process.env['WIX_EXE'];
  const probe = spawnSync('where.exe', ['wix'], {
    encoding: 'utf8',
    shell: false,
  });
  if (probe.status === 0 && probe.stdout?.trim()) return 'wix';
  const dotnetTool = join(
    process.env['USERPROFILE'] || '',
    '.dotnet',
    'tools',
    'wix.exe',
  );
  if (existsSync(dotnetTool)) return dotnetTool;
  return 'wix';
}

function signWindowsArtifact(filePath, pfxPath, pfxPassword) {
  const signTool = resolveSignTool();
  const result = spawnSync(
    signTool,
    [
      'sign',
      '/f',
      pfxPath,
      '/p',
      pfxPassword,
      '/fd',
      'SHA256',
      '/td',
      'SHA256',
      '/tr',
      'http://timestamp.digicert.com',
      filePath,
    ],
    { encoding: 'utf8', shell: false },
  );
  if (result.status !== 0) {
    const cleanErr = redactSecret(
      result.stderr ||
        result.stdout ||
        result.error?.message ||
        'unknown error',
      pfxPassword,
    );
    throw new Error(`Authenticode signing failed for ${filePath}: ${cleanErr}`);
  }
  const verify = spawnSync(signTool, ['verify', '/pa', filePath], {
    encoding: 'utf8',
    shell: false,
  });
  if (verify.status !== 0) {
    const cleanErr = redactSecret(
      verify.stderr ||
        verify.stdout ||
        verify.error?.message ||
        'unknown error',
      pfxPassword,
    );
    throw new Error(
      `Authenticode verification failed for ${filePath}: ${cleanErr}`,
    );
  }
}

async function main() {
  if (process.platform !== 'win32') {
    throw new Error('Windows MSI packaging must run on a Windows host.');
  }

  const { values } = parseArgs({
    options: {
      'payload-dir': { type: 'string' },
      'out-dir': { type: 'string' },
      version: { type: 'string' },
      wix: { type: 'string', default: 'wix' },
    },
  });

  const target = 'win32-x64';
  const rootPkg = JSON.parse(
    readFileSync(join(repoRoot, 'package.json'), 'utf8'),
  );
  const rawVersion = values.version || rootPkg.version;
  const versions = formatTargetVersions(rawVersion);
  // Throws for prereleases: Windows Installer compares only
  // Major.Minor.Build, so MSI packages are stable-version only.
  const msiVersion = requireMsiVersion(versions);

  const payloadDir = resolve(
    repoRoot,
    values['payload-dir'] || join('dist', target),
  );
  const outDir = resolve(
    repoRoot,
    values['out-dir'] || join('dist/installers', target),
  );

  validatePayloadDir(payloadDir, target);
  mkdirSync(outDir, { recursive: true });
  const artifacts = resolveArtifactPaths({ rawVersion, target, outDir });
  if (!artifacts.msi) {
    throw new Error(`No MSI artifact path resolved for version ${rawVersion}.`);
  }

  const pfxBase64 = process.env['WINDOWS_PFX_BASE64'] || '';
  const pfxPassword = process.env['WINDOWS_PFX_PASSWORD'] || '';
  const hasPartialSigning = Boolean(pfxBase64) !== Boolean(pfxPassword);
  if (hasPartialSigning) {
    throw new Error(
      'Partial Windows signing configuration: both WINDOWS_PFX_BASE64 and WINDOWS_PFX_PASSWORD must be provided.',
    );
  }

  // Work on a clean copy of the payload so staging never mutates dist/{target}.
  const stageDir = join(tmpdir(), `m31a-msi-stage-${process.pid}`);
  const payloadStage = join(stageDir, 'payload');
  rmSync(stageDir, { recursive: true, force: true });
  mkdirSync(payloadStage, { recursive: true });

  let tempPfxPath = null;
  try {
    cpSync(payloadDir, payloadStage, { recursive: true });

    if (pfxBase64 && pfxPassword) {
      tempPfxPath = join(stageDir, 'codesign.pfx');
      writeFileSync(tempPfxPath, Buffer.from(pfxBase64, 'base64'));
    } else {
      console.log(
        'Note: WINDOWS_PFX_BASE64/WINDOWS_PFX_PASSWORD not set; building unsigned Windows MSI installer.',
      );
    }

    const wxsPath = join(repoRoot, 'packaging/windows/m31a.wxs');
    run(resolveWix(values.wix), [
      'build',
      wxsPath,
      '-arch',
      'x64',
      '-d',
      `MsiVersion=${msiVersion}`,
      '-d',
      `UpgradeCode=${WINDOWS_UPGRADE_CODE}`,
      '-d',
      `PayloadDir=${payloadStage}`,
      '-o',
      artifacts.msi,
    ]);
    console.log(`Built MSI installer: ${artifacts.msi}`);

    if (tempPfxPath) {
      signWindowsArtifact(artifacts.msi, tempPfxPath, pfxPassword);
      console.log('Signed MSI installer with Authenticode.');
    }

    if (!existsSync(artifacts.msi)) {
      throw new Error(
        'Windows packaging failed to produce expected MSI output.',
      );
    }
    // Debug symbols are a build byproduct, not a release artifact.
    rmSync(artifacts.msi.replace(/\.msi$/i, '.wixpdb'), { force: true });
  } finally {
    if (tempPfxPath && existsSync(tempPfxPath)) {
      try {
        writeFileSync(tempPfxPath, Buffer.alloc(0));
      } catch {
        // Best effort shred before removing the staging tree
      }
    }
    rmSync(stageDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
