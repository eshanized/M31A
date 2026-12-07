#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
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
  requireMsiVersion,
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
    shell: false,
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

function redactSecret(text, secret) {
  if (!secret) return text;
  return text.replaceAll(secret, '******');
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
}

function verifyInkWorkerIpc(executablePath, cwd) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(executablePath, [], {
      cwd,
      env: { ...process.env, INK_WORKER: 'true' },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      shell: false,
    });
    let stderr = '';
    let settled = false;
    let shuttingDown = false;
    let pollTimer;
    let timeoutTimer;
    const resolveAfterExit = (err) => {
      if (settled) return;
      settled = true;
      if (pollTimer) clearInterval(pollTimer);
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (err) {
        rejectPromise(err);
      } else {
        resolvePromise();
      }
    };
    const finish = (err) => {
      if (shuttingDown || settled) return;
      shuttingDown = true;
      if (pollTimer) clearInterval(pollTimer);
      if (timeoutTimer) clearTimeout(timeoutTimer);
      const killTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // Ignore if process already exited
        }
        resolveAfterExit(err);
      }, 3000);
      child.once('close', () => {
        clearTimeout(killTimer);
        resolveAfterExit(err);
      });
      try {
        if (child.exitCode !== null || child.signalCode !== null) {
          clearTimeout(killTimer);
          resolveAfterExit(err);
        } else {
          child.kill();
        }
      } catch {
        clearTimeout(killTimer);
        resolveAfterExit(err);
      }
    };
    timeoutTimer = setTimeout(() => {
      finish(
        new Error(
          `Timed out waiting for Ink worker IPC handshake from ${executablePath}. stderr=${stderr}`,
        ),
      );
    }, 15000);

    child.stderr?.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', (err) => finish(err));
    child.on('exit', (code, signal) => {
      if (!shuttingDown) {
        finish(
          new Error(
            `Ink worker exited unexpectedly (code=${code}, signal=${signal}): ${stderr}`,
          ),
        );
      }
    });
    child.on('message', (msg) => {
      if (msg && msg.type === 'clearDone') {
        finish(null);
      }
    });

    const probe = () => {
      if (settled || !child.connected) return;
      child.send({
        type: 'init',
        columns: 80,
        rows: 24,
        debugRainbowEnabled: false,
        isAlternateBufferEnabled: false,
      });
      child.send({ type: 'clear' });
    };
    pollTimer = setInterval(probe, 250);
    probe();
  });
}

async function verifySoloPortableExecutable(exePath, expectedVersion) {
  const soloDir = join(tmpdir(), `m31a solo win-${process.pid}`);
  const testCwd = join(tmpdir(), `m31a solo cwd-${process.pid}`);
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
      shell: false,
    });
    if (verRes.status !== 0 || !verRes.stdout.includes(expectedVersion)) {
      throw new Error(
        `Standalone m31a.exe --version failed (status=${verRes.status}): ${verRes.stdout} ${verRes.stderr}`,
      );
    }

    const helpRes = spawnSync(isolatedExe, ['--help'], {
      cwd: testCwd,
      encoding: 'utf8',
      shell: false,
    });
    if (helpRes.status !== 0 || !helpRes.stdout.includes('Usage: m31a')) {
      throw new Error(
        `Standalone m31a.exe --help failed (status=${helpRes.status}): ${helpRes.stderr}`,
      );
    }

    await verifyInkWorkerIpc(isolatedExe, testCwd);

    const localAppData = process.env['LOCALAPPDATA'];
    if (localAppData) {
      const m31aLocalDir = join(localAppData, 'M31A');
      if (existsSync(m31aLocalDir)) {
        const runtimePrefix = `m31a-runtime-${expectedVersion}-`;
        const runtimeDirName = readdirSync(m31aLocalDir).find((name) =>
          name.startsWith(runtimePrefix),
        );
        if (!runtimeDirName) {
          throw new Error(
            `Expected extracted SEA runtime matching "${runtimePrefix}*" in ${m31aLocalDir}`,
          );
        }
        const extractedRoot = join(m31aLocalDir, runtimeDirName);
        for (const requiredRel of [
          'm31a.mjs',
          join('worker', 'worker-entry.js'),
          join('vendor', 'ripgrep', 'rg-win32-x64.exe'),
          'builtin',
          'docs',
          'examples',
          join('bundled', 'chrome-devtools-mcp.mjs'),
        ]) {
          if (!existsSync(join(extractedRoot, requiredRel))) {
            throw new Error(
              `Solo executable runtime missing extracted asset: ${requiredRel}`,
            );
          }
        }
      }
    }

    console.log(
      `Verified standalone m31a.exe executes independently (CLI + Ink worker IPC + extracted assets) (${verRes.stdout.trim()}).`,
    );
  } finally {
    rmSync(soloDir, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    });
    rmSync(testCwd, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    });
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
      'skip-solo-exe-check': { type: 'boolean', default: false },
    },
  });

  const target = 'win32-x64';
  const rootPkg = JSON.parse(
    readFileSync(join(repoRoot, 'package.json'), 'utf8'),
  );
  const rawVersion = values.version || rootPkg.version;
  const versions = formatTargetVersions(rawVersion);
  const msiVersion = requireMsiVersion(versions);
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
      await verifySoloPortableExecutable(stagedExe, versions.base);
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

    if (!existsSync(artifacts.msi) || !existsSync(binPath)) {
      throw new Error(
        'Windows packaging failed to produce expected MSI output.',
      );
    }
  } finally {
    rmSync(stageDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
