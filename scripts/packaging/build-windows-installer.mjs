#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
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
  resolveArtifactPaths,
  validatePayloadDir,
  WINDOWS_UPGRADE_CODE,
} from './metadata.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '../..');

function run(cmd, args, opts = {}) {
  const result = spawnSync(cmd, args, {
    stdio: 'inherit',
    cwd: repoRoot,
    shell: process.platform === 'win32',
    ...opts,
  });
  if (result.status !== 0) {
    if (result.error) {
      throw result.error;
    }
    throw new Error(
      `Command failed (${result.status}): ${cmd} ${args.join(' ')}`,
    );
  }
}

function signWindowsArtifact(filePath, pfxPath, pfxPassword) {
  const result = spawnSync(
    'signtool',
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
    { encoding: 'utf8', shell: true },
  );
  if (result.status !== 0) {
    const cleanErr = (result.stderr || result.stdout || '').replaceAll(
      pfxPassword,
      '******',
    );
    throw new Error(`Authenticode signing failed for ${filePath}: ${cleanErr}`);
  }
}

function verifySoloPortableExecutable(exePath, expectedVersion) {
  const soloDir = join(tmpdir(), `m31a-solo-win-${process.pid}`);
  const testCwd = join(tmpdir(), `m31a-solo-cwd-${process.pid}`);
  rmSync(soloDir, { recursive: true, force: true });
  rmSync(testCwd, { recursive: true, force: true });
  mkdirSync(soloDir, { recursive: true });
  mkdirSync(testCwd, { recursive: true });

  try {
    const isolatedExe = join(soloDir, 'm31a.exe');
    copyFileSync(exePath, isolatedExe);

    const verRes = spawnSync(isolatedExe, ['--version'], {
      cwd: testCwd,
      encoding: 'utf8',
    });
    if (verRes.status !== 0 || !verRes.stdout.includes(expectedVersion)) {
      throw new Error(
        `Standalone m31a.exe --version failed (status=${verRes.status}): ${verRes.stdout} ${verRes.stderr}`,
      );
    }

    const helpRes = spawnSync(isolatedExe, ['--help'], {
      cwd: testCwd,
      encoding: 'utf8',
    });
    if (helpRes.status !== 0 || !helpRes.stdout.includes('Usage: m31a')) {
      throw new Error(
        `Standalone m31a.exe --help failed (status=${helpRes.status}): ${helpRes.stderr}`,
      );
    }
    console.log(
      `Verified standalone m31a.exe executes independently outside build directory (${verRes.stdout.trim()}).`,
    );
  } finally {
    rmSync(soloDir, { recursive: true, force: true });
    rmSync(testCwd, { recursive: true, force: true });
  }
}

function main() {
  if (process.platform !== 'win32') {
    throw new Error('Windows MSI packaging must run on a Windows host.');
  }

  const { values } = parseArgs({
    options: {
      'payload-dir': { type: 'string' },
      'out-dir': { type: 'string' },
      version: { type: 'string' },
      wix: { type: 'string', default: 'wix' },
      'skip-solo-exe-check': { type: 'boolean', default: false },
    },
  });

  const target = 'win32-x64';
  const rootPkg = JSON.parse(
    readFileSync(join(repoRoot, 'package.json'), 'utf8'),
  );
  const rawVersion = values.version || rootPkg.version;
  const versions = formatTargetVersions(rawVersion);
  const payloadDir = resolve(
    repoRoot,
    values['payload-dir'] || join('dist', target),
  );
  const outDir = resolve(
    repoRoot,
    values['out-dir'] || join('dist/installers', target),
  );

  const { binPath } = validatePayloadDir(payloadDir, target);
  mkdirSync(outDir, { recursive: true });
  const artifacts = resolveArtifactPaths({ rawVersion, target, outDir });

  // Work on a clean copy of the payload so signing/MSI staging never mutates dist/{target}.
  const stageDir = join(tmpdir(), `m31a-win-stage-${process.pid}`);
  const payloadStage = join(stageDir, 'payload');
  rmSync(stageDir, { recursive: true, force: true });
  mkdirSync(payloadStage, { recursive: true });

  const pfxBase64 = process.env['WINDOWS_PFX_BASE64'] || '';
  const pfxPassword = process.env['WINDOWS_PFX_PASSWORD'] || '';
  const hasPartialSigning = Boolean(pfxBase64) !== Boolean(pfxPassword);
  if (hasPartialSigning) {
    throw new Error(
      'Partial Windows signing configuration: both WINDOWS_PFX_BASE64 and WINDOWS_PFX_PASSWORD must be provided.',
    );
  }

  let tempPfxPath = null;
  try {
    cpSync(payloadDir, payloadStage, { recursive: true });
    const stagedExe = join(payloadStage, 'm31a.exe');

    if (pfxBase64 && pfxPassword) {
      tempPfxPath = join(stageDir, 'codesign.pfx');
      writeFileSync(tempPfxPath, Buffer.from(pfxBase64, 'base64'));
      signWindowsArtifact(stagedExe, tempPfxPath, pfxPassword);
      console.log('Signed staged m31a.exe with Authenticode.');
    } else {
      console.log(
        'Note: WINDOWS_PFX_BASE64/WINDOWS_PFX_PASSWORD not set; building unsigned Windows installers.',
      );
    }

    if (!values['skip-solo-exe-check']) {
      verifySoloPortableExecutable(stagedExe, versions.base);
    }
    copyFileSync(stagedExe, artifacts.exe);
    console.log(`Prepared portable executable: ${artifacts.exe}`);

    const wxsPath = join(repoRoot, 'packaging/windows/m31a.wxs');
    run(values.wix, [
      'build',
      wxsPath,
      '-arch',
      'x64',
      '-d',
      `MsiVersion=${versions.msiVersion}`,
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

    if (!existsSync(artifacts.msi) || !existsSync(binPath)) {
      throw new Error(
        'Windows packaging failed to produce expected MSI output.',
      );
    }
  } finally {
    rmSync(stageDir, { recursive: true, force: true });
  }
}

try {
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
