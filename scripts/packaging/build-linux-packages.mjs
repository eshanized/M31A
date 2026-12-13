#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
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
  getTargetInfo,
  NFPM_SHA256,
  NFPM_VERSION,
  renderNfpmConfig,
  renderTemplate,
  resolveArtifactPaths,
  validatePayloadDir,
} from './metadata.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '../..');

function run(cmd, args, opts = {}) {
  const result = spawnSync(cmd, args, {
    stdio: 'inherit',
    cwd: repoRoot,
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

async function ensureNfpmBinary(nfpmOverride) {
  if (nfpmOverride) {
    if (!existsSync(nfpmOverride)) {
      throw new Error(`Configured nfpm binary not found: ${nfpmOverride}`);
    }
    return resolve(nfpmOverride);
  }

  const which = spawnSync('which', ['nfpm'], { encoding: 'utf8' });
  if (which.status === 0 && which.stdout.trim()) {
    return which.stdout.trim();
  }

  const hostArch = process.arch;
  if (hostArch !== 'x64' && hostArch !== 'arm64') {
    throw new Error(
      `Unsupported Linux host architecture for nFPM: ${hostArch}`,
    );
  }
  const tarArch = hostArch === 'x64' ? 'x86_64' : 'arm64';
  const expectedSha = NFPM_SHA256[hostArch];
  const cacheDir = join(tmpdir(), `m31a-nfpm-${NFPM_VERSION}-${hostArch}`);
  const binPath = join(cacheDir, 'nfpm');
  if (existsSync(binPath)) {
    return binPath;
  }

  mkdirSync(cacheDir, { recursive: true });
  const archiveName = `nfpm_${NFPM_VERSION}_Linux_${tarArch}.tar.gz`;
  const url = `https://github.com/goreleaser/nfpm/releases/download/v${NFPM_VERSION}/${archiveName}`;
  console.log(`Downloading pinned nfpm v${NFPM_VERSION} (${tarArch})...`);
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`Failed downloading nfpm (${resp.status}): ${url}`);
  }
  const data = Buffer.from(await resp.arrayBuffer());
  const actualSha = createHash('sha256').update(data).digest('hex');
  if (actualSha !== expectedSha) {
    throw new Error(
      `SHA-256 mismatch for ${archiveName}: expected ${expectedSha}, got ${actualSha}`,
    );
  }
  const archivePath = join(cacheDir, archiveName);
  writeFileSync(archivePath, data);
  run('tar', ['-xzf', archivePath, '-C', cacheDir, 'nfpm']);
  chmodSync(binPath, 0o755);
  rmSync(archivePath, { force: true });
  return binPath;
}

function buildDebAndRpm({
  target,
  payloadDir,
  outDir,
  version,
  nfpmBin,
  formats,
}) {
  const info = getTargetInfo(target);
  const versions = formatTargetVersions(version);
  const artifacts = resolveArtifactPaths({
    rawVersion: version,
    target,
    outDir,
  });
  const licensePath = join(repoRoot, 'LICENSE');
  const templatePath = join(repoRoot, 'packaging/linux/nfpm.yaml.tmpl');
  const template = readFileSync(templatePath, 'utf8');
  // Previous-release payloads (upgrade tests) have no fonts/ directory;
  // renderNfpmConfig drops the fonts entry for them instead of failing.
  const fontsPresent = existsSync(join(payloadDir, 'fonts'));
  const workDir = join(tmpdir(), `m31a-nfpm-work-${target}-${process.pid}`);
  mkdirSync(workDir, { recursive: true });

  try {
    if (formats.has('deb')) {
      const debYaml = renderNfpmConfig(
        template,
        {
          NFPM_ARCH: info.nfpmArch,
          PKG_VERSION: versions.deb,
          PAYLOAD_DIR: payloadDir,
          LICENSE_PATH: licensePath,
        },
        { fontsPresent },
      );
      const cfgPath = join(workDir, 'nfpm-deb.yaml');
      writeFileSync(cfgPath, debYaml, 'utf8');
      run(nfpmBin, [
        'package',
        '-f',
        cfgPath,
        '-p',
        'deb',
        '-t',
        artifacts.deb,
      ]);
      console.log(`Built Debian package: ${artifacts.deb}`);
    }

    if (formats.has('rpm')) {
      const rpmYaml = renderNfpmConfig(
        template,
        {
          NFPM_ARCH: info.nfpmArch,
          PKG_VERSION: versions.rpmVersion,
          PAYLOAD_DIR: payloadDir,
          LICENSE_PATH: licensePath,
        },
        { fontsPresent },
      );
      const cfgPath = join(workDir, 'nfpm-rpm.yaml');
      writeFileSync(cfgPath, rpmYaml, 'utf8');
      run(nfpmBin, [
        'package',
        '-f',
        cfgPath,
        '-p',
        'rpm',
        '-t',
        artifacts.rpm,
      ]);
      console.log(`Built RPM package: ${artifacts.rpm}`);
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

function buildArchPackage({ target, payloadDir, outDir, version }) {
  if (target !== 'linux-x64') {
    throw new Error('Arch Linux packaging is only supported for linux-x64.');
  }
  const versions = formatTargetVersions(version);
  const artifacts = resolveArtifactPaths({
    rawVersion: version,
    target,
    outDir,
  });
  const workDir = join(tmpdir(), `m31a-arch-work-${process.pid}`);
  rmSync(workDir, { recursive: true, force: true });
  mkdirSync(join(workDir, 'stage/payload'), { recursive: true });

  try {
    cpSync(payloadDir, join(workDir, 'stage/payload'), { recursive: true });
    const payloadTar = join(workDir, 'm31a-payload.tar.gz');
    run('tar', ['-czf', payloadTar, '-C', join(workDir, 'stage'), 'payload']);

    const licenseDest = join(workDir, 'LICENSE');
    cpSync(join(repoRoot, 'LICENSE'), licenseDest);

    const sha = (p) =>
      createHash('sha256').update(readFileSync(p)).digest('hex');

    const pkgbuildTmpl = readFileSync(
      join(repoRoot, 'packaging/arch/PKGBUILD.tmpl'),
      'utf8',
    );
    const pkgbuild = renderTemplate(pkgbuildTmpl, {
      ARCH_PKGVER: versions.archPkgver,
      ARCH_PKGREL: versions.archPkgrel,
      PAYLOAD_SHA256: sha(payloadTar),
      LICENSE_SHA256: sha(licenseDest),
    });
    writeFileSync(join(workDir, 'PKGBUILD'), pkgbuild, 'utf8');

    const makepkgCheck = spawnSync('which', ['makepkg'], { encoding: 'utf8' });
    if (makepkgCheck.status !== 0) {
      throw new Error(
        'makepkg binary not found on PATH; run inside an Arch Linux environment or container.',
      );
    }

    run('makepkg', ['-f', '--noconfirm', '--nocheck'], {
      cwd: workDir,
      env: {
        ...process.env,
        PKGDEST: workDir,
      },
    });

    const expectedMakepkgFile = join(
      workDir,
      `m31a-${versions.archPkgver}-${versions.archPkgrel}-x86_64.pkg.tar.zst`,
    );
    if (!existsSync(expectedMakepkgFile)) {
      throw new Error(
        `makepkg did not produce expected archive: ${expectedMakepkgFile}`,
      );
    }
    cpSync(expectedMakepkgFile, artifacts.arch);
    console.log(`Built Arch Linux package: ${artifacts.arch}`);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      target: { type: 'string', default: `linux-${process.arch}` },
      'payload-dir': { type: 'string' },
      'out-dir': { type: 'string' },
      version: { type: 'string' },
      formats: { type: 'string', default: 'deb,rpm' },
      nfpm: { type: 'string' },
    },
  });

  const rootPkg = JSON.parse(
    readFileSync(join(repoRoot, 'package.json'), 'utf8'),
  );
  const rawVersion = values.version || rootPkg.version;
  const target = values.target;
  const payloadDir = resolve(
    repoRoot,
    values['payload-dir'] || join('dist', target),
  );
  const outDir = resolve(
    repoRoot,
    values['out-dir'] || join('dist/installers', target),
  );
  const formats = new Set(
    values.formats
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );

  validatePayloadDir(payloadDir, target);
  mkdirSync(outDir, { recursive: true });

  if (formats.has('deb') || formats.has('rpm')) {
    const nfpmBin = await ensureNfpmBinary(values.nfpm);
    buildDebAndRpm({
      target,
      payloadDir,
      outDir,
      version: rawVersion,
      nfpmBin,
      formats,
    });
  }

  if (formats.has('arch')) {
    buildArchPackage({
      target,
      payloadDir,
      outDir,
      version: rawVersion,
    });
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
