#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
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
  MACOS_PKG_IDENTIFIER,
  renderTemplate,
  resolveArtifactPaths,
  validatePayloadDir,
} from './metadata.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '../..');

function redactArgs(args) {
  const redacted = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--password' && i + 1 < args.length) {
      redacted.push(arg, '[REDACTED]');
      i++;
      continue;
    }
    if (arg.startsWith('--password=')) {
      redacted.push('--password=[REDACTED]');
      continue;
    }
    redacted.push(arg);
  }
  return redacted;
}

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
      `Command failed (${result.status}): ${cmd} ${redactArgs(args).join(' ')}`,
    );
  }
}

function collectExecutables(rootDir, results = []) {
  for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
    const fullPath = join(rootDir, entry.name);
    if (entry.isDirectory()) {
      collectExecutables(fullPath, results);
    } else if (
      entry.isFile() &&
      (entry.name === 'm31a' ||
        entry.name.endsWith('.node') ||
        entry.name.endsWith('.dylib') ||
        entry.name.startsWith('rg-') ||
        entry.name.startsWith('lightpanda-'))
    ) {
      results.push(fullPath);
    }
  }
  return results;
}

function resolveSigningConfig() {
  const appIdentity =
    process.env['MACOS_APP_SIGN_IDENTITY'] ||
    process.env['APPLE_IDENTITY'] ||
    '';
  const installerIdentity = process.env['MACOS_INSTALLER_IDENTITY'] || '';
  const appleId = process.env['APPLE_ID'] || '';
  const applePassword = process.env['APPLE_APP_SPECIFIC_PASSWORD'] || '';
  const teamId = process.env['APPLE_TEAM_ID'] || '';
  const apiKeyPath = process.env['APPLE_API_KEY_PATH'] || '';
  const apiKeyId = process.env['APPLE_API_KEY_ID'] || '';
  const apiIssuer = process.env['APPLE_API_ISSUER_ID'] || '';

  const hasAnySigning = Boolean(appIdentity || installerIdentity);
  if (hasAnySigning && (!appIdentity || !installerIdentity)) {
    throw new Error(
      'Partial macOS signing configuration: set both MACOS_APP_SIGN_IDENTITY (or APPLE_IDENTITY) and MACOS_INSTALLER_IDENTITY.',
    );
  }

  const hasPasswordAuth = Boolean(appleId && applePassword && teamId);
  const hasApiAuth = Boolean(apiKeyPath && apiKeyId && apiIssuer);
  const hasAnyNotary = Boolean(
    appleId || applePassword || teamId || apiKeyPath || apiKeyId || apiIssuer,
  );
  if (hasAnyNotary && !hasPasswordAuth && !hasApiAuth) {
    throw new Error(
      'Incomplete Apple notarization credentials: provide (APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, APPLE_TEAM_ID) or (APPLE_API_KEY_PATH, APPLE_API_KEY_ID, APPLE_API_ISSUER_ID).',
    );
  }
  if ((hasPasswordAuth || hasApiAuth) && !hasAnySigning) {
    throw new Error(
      'Apple notarization credentials require MACOS_APP_SIGN_IDENTITY and MACOS_INSTALLER_IDENTITY.',
    );
  }

  return {
    signEnabled: Boolean(appIdentity && installerIdentity),
    notarizeEnabled: Boolean(hasPasswordAuth || hasApiAuth),
    appIdentity,
    installerIdentity,
    authArgs: hasApiAuth
      ? ['--key', apiKeyPath, '--key-id', apiKeyId, '--issuer', apiIssuer]
      : [
          '--apple-id',
          appleId,
          '--password',
          applePassword,
          '--team-id',
          teamId,
        ],
  };
}

function notarizeAndStaple(artifactPath, notaryAuthArgs) {
  console.log(`Submitting ${artifactPath} for Apple notarization...`);
  run('xcrun', [
    'notarytool',
    'submit',
    artifactPath,
    ...notaryAuthArgs,
    '--wait',
  ]);
  console.log(`Stapling notarization ticket to ${artifactPath}...`);
  run('xcrun', ['stapler', 'staple', artifactPath]);
  run('xcrun', ['stapler', 'validate', artifactPath]);
}

function main() {
  if (process.platform !== 'darwin') {
    throw new Error('macOS PKG/DMG packaging must run on a macOS host.');
  }

  const { values } = parseArgs({
    options: {
      target: { type: 'string', default: `darwin-${process.arch}` },
      'payload-dir': { type: 'string' },
      'out-dir': { type: 'string' },
      version: { type: 'string' },
      'skip-dmg': { type: 'boolean', default: false },
      'skip-notarize': { type: 'boolean', default: false },
    },
  });

  const target = values.target;
  const info = getTargetInfo(target);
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

  validatePayloadDir(payloadDir, target);
  mkdirSync(outDir, { recursive: true });
  const artifacts = resolveArtifactPaths({ rawVersion, target, outDir });
  const signing = resolveSigningConfig();

  const workDir = join(tmpdir(), `m31a-macos-stage-${target}-${process.pid}`);
  const pkgRoot = join(workDir, 'root');
  const libDir = join(pkgRoot, 'usr/local/lib/m31a');
  const binDir = join(pkgRoot, 'usr/local/bin');
  const dmgStage = join(workDir, 'dmg');
  rmSync(workDir, { recursive: true, force: true });

  try {
    mkdirSync(libDir, { recursive: true, mode: 0o755 });
    mkdirSync(binDir, { recursive: true, mode: 0o755 });
    cpSync(payloadDir, libDir, { recursive: true });
    chmodSync(join(libDir, 'm31a'), 0o755);

    for (const vendorSubdir of ['vendor/ripgrep', 'vendor/lightpanda']) {
      const vendorDir = join(libDir, vendorSubdir);
      if (existsSync(vendorDir)) {
        for (const f of readdirSync(vendorDir)) {
          chmodSync(join(vendorDir, f), 0o755);
        }
      }
    }

    symlinkSync('/usr/local/lib/m31a/m31a', join(binDir, 'm31a'));

    if (signing.signEnabled) {
      const entitlements = join(repoRoot, 'scripts/entitlements.plist');
      const machOs = collectExecutables(libDir);
      for (const file of machOs) {
        const signArgs = [
          '--sign',
          signing.appIdentity,
          '--force',
          '--timestamp',
          '--options',
          'runtime',
          ...(file.endsWith('/m31a') && existsSync(entitlements)
            ? ['--entitlements', entitlements]
            : []),
          file,
        ];
        run('codesign', signArgs);
      }
    } else {
      console.log(
        'Note: macOS signing credentials not configured; producing explicitly unsigned PKG/DMG artifacts.',
      );
    }

    const componentPkg = join(workDir, 'm31a-component.pkg');
    run('pkgbuild', [
      '--root',
      pkgRoot,
      '--identifier',
      MACOS_PKG_IDENTIFIER,
      '--version',
      versions.pkgVersion,
      '--install-location',
      '/',
      componentPkg,
    ]);

    const resourcesDir = join(workDir, 'resources');
    mkdirSync(resourcesDir, { recursive: true });
    cpSync(join(repoRoot, 'LICENSE'), join(resourcesDir, 'LICENSE'));

    const distTemplate = readFileSync(
      join(repoRoot, 'packaging/macos/distribution.xml.tmpl'),
      'utf8',
    );
    const distXml = renderTemplate(distTemplate, {
      DISPLAY_VERSION: versions.tag,
      IDENTIFIER: MACOS_PKG_IDENTIFIER,
      HOST_ARCH: info.hostArch,
      PKG_VERSION: versions.pkgVersion,
    });
    const distXmlPath = join(workDir, 'distribution.xml');
    writeFileSync(distXmlPath, distXml, 'utf8');

    const productArgs = [
      '--distribution',
      distXmlPath,
      '--resources',
      resourcesDir,
      '--package-path',
      workDir,
      ...(signing.signEnabled ? ['--sign', signing.installerIdentity] : []),
      artifacts.pkg,
    ];
    run('productbuild', productArgs);
    console.log(`Built macOS PKG: ${artifacts.pkg}`);

    if (signing.notarizeEnabled && !values['skip-notarize']) {
      notarizeAndStaple(artifacts.pkg, signing.authArgs);
    }

    if (!values['skip-dmg']) {
      mkdirSync(dmgStage, { recursive: true });
      cpSync(
        artifacts.pkg,
        join(dmgStage, `M31A-${versions.tag}-${target}.pkg`),
      );
      cpSync(join(repoRoot, 'LICENSE'), join(dmgStage, 'LICENSE.txt'));

      run('hdiutil', [
        'create',
        '-volname',
        `M31A ${versions.tag}`,
        '-srcfolder',
        dmgStage,
        '-ov',
        '-format',
        'UDZO',
        artifacts.dmg,
      ]);

      if (signing.signEnabled) {
        run('codesign', [
          '--sign',
          signing.appIdentity,
          '--force',
          '--timestamp',
          artifacts.dmg,
        ]);
        if (signing.notarizeEnabled && !values['skip-notarize']) {
          notarizeAndStaple(artifacts.dmg, signing.authArgs);
        }
      }
      console.log(`Built macOS DMG: ${artifacts.dmg}`);
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

try {
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
