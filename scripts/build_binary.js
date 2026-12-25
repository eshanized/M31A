import { spawnSync } from 'node:child_process';
import {
  cpSync,
  rmSync,
  mkdirSync,
  existsSync,
  copyFileSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  chmodSync,
} from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { globSync } from 'glob';
import { createHash } from 'node:crypto';
import { ensureHostLightpandaBinary } from './download-lightpanda-binaries.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');
const distDir = join(root, 'dist');
const bundleDir = join(root, 'bundle');
const stagingDir = join(bundleDir, 'native_modules');
const seaConfigPath = join(root, 'sea-config.json');
const manifestPath = join(bundleDir, 'manifest.json');
const entitlementsPath = join(root, 'scripts/entitlements.plist');

// --- Helper Functions ---

/**
 * Safely executes a command using spawnSync.
 * @param {string} command
 * @param {string[]} args
 * @param {object} options
 */
function runCommand(command, args, options = {}) {
  let finalCommand = command;
  let useShell = options.shell || false;

  // On Windows, npm/npx are batch files and need a shell
  if (
    process.platform === 'win32' &&
    (command === 'npm' || command === 'npx')
  ) {
    finalCommand = `${command}.cmd`;
    useShell = true;
  }

  const finalOptions = {
    stdio: 'inherit',
    cwd: root,
    shell: useShell,
    ...options,
  };

  const result = spawnSync(finalCommand, args, finalOptions);

  if (result.status !== 0) {
    if (result.error) {
      throw result.error;
    }
    throw new Error(
      `Command failed with exit code ${result.status}: ${command}`,
    );
  }

  return result;
}

/**
 * Removes existing digital signatures from a binary.
 * @param {string} filePath
 */
function removeSignature(filePath) {
  console.log(`Removing signature from ${filePath}...`);
  const platform = process.platform;
  try {
    if (platform === 'darwin') {
      spawnSync('codesign', ['--remove-signature', filePath], {
        stdio: 'ignore',
      });
    } else if (platform === 'win32') {
      spawnSync(resolveSignTool(), ['remove', '/s', filePath], {
        stdio: 'ignore',
      });
    }
  } catch {
    // Best effort: Ignore failures
  }
}

/**
 * Resolves signtool.exe: WINDOWS_SIGNTOOL_PATH override, then PATH, then the
 * newest Windows SDK installation (signtool is often not on PATH even when
 * the SDK is installed).
 * @returns {string}
 */
function resolveSignTool() {
  if (process.env.WINDOWS_SIGNTOOL_PATH)
    return process.env.WINDOWS_SIGNTOOL_PATH;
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

/**
 * Signs a binary using hardcoded tools for the platform.
 * @param {string} filePath
 */
function signFile(filePath) {
  if (process.env.SKIP_SIGNING === 'true') {
    console.log(`Skipping signing for ${filePath} (SKIP_SIGNING=true)`);
    return;
  }

  const platform = process.platform;

  if (platform === 'darwin') {
    const identity = process.env.APPLE_IDENTITY || '-';
    console.log(`Signing ${filePath} (Identity: ${identity})...`);

    const args = [
      '--sign',
      identity,
      '--force',
      '--timestamp',
      '--options',
      'runtime',
    ];

    if (existsSync(entitlementsPath)) {
      args.push('--entitlements', entitlementsPath);
    }

    args.push(filePath);

    runCommand('codesign', args);
  } else if (platform === 'win32') {
    const pfxFile = process.env.WINDOWS_PFX_FILE || '';
    const pfxBase64 = process.env.WINDOWS_PFX_BASE64 || '';
    const pfxPassword = process.env.WINDOWS_PFX_PASSWORD || '';
    const hasFile = Boolean(pfxFile);
    const hasBase64 = Boolean(pfxBase64);

    if (
      (hasFile && hasBase64) ||
      Boolean(pfxPassword) !== (hasFile || hasBase64)
    ) {
      throw new Error(
        'Windows signing requires exactly one of WINDOWS_PFX_FILE or WINDOWS_PFX_BASE64, together with WINDOWS_PFX_PASSWORD.',
      );
    }

    if (!hasFile && !hasBase64) {
      // No certificate configured: leave the binary unsigned instead of
      // falling back to `signtool /a`, which would pick an arbitrary
      // certificate from the build machine's store (or fail soft and ship
      // an unsigned "signed" artifact). Release packaging
      // (package_windows) is the single signing point for published
      // artifacts; this build-stage binary is only a transport payload.
      console.log(
        `Windows signing not configured (WINDOWS_PFX_FILE/WINDOWS_PFX_BASE64 unset); leaving ${filePath} unsigned.`,
      );
      return;
    }

    let tempPfxPath = null;
    try {
      let effectivePfxPath = pfxFile;
      if (hasBase64) {
        tempPfxPath = join(tmpdir(), `m31a-sign-${process.pid}.pfx`);
        writeFileSync(tempPfxPath, Buffer.from(pfxBase64, 'base64'));
        effectivePfxPath = tempPfxPath;
      }
      const args = [
        'sign',
        '/f',
        effectivePfxPath,
        '/p',
        pfxPassword,
        '/fd',
        'SHA256',
        '/td',
        'SHA256',
        '/tr',
        'http://timestamp.digicert.com',
        filePath,
      ];
      console.log(`Signing ${filePath}...`);
      runCommand(resolveSignTool(), args, { stdio: 'pipe' });
    } catch (e) {
      let msg = e.message;
      if (pfxPassword) {
        msg = msg.replaceAll(pfxPassword, '******');
      }
      throw new Error(msg);
    } finally {
      if (tempPfxPath) {
        try {
          writeFileSync(tempPfxPath, Buffer.alloc(0));
          rmSync(tempPfxPath, { force: true });
        } catch {
          // Best effort: ignore failures removing the temporary certificate
        }
      }
    }
  } else if (platform === 'linux') {
    console.log(`Skipping signing for ${filePath} on Linux.`);
  }
}

console.log('Build Binary Script Started...');

// 1. Clean dist
if (existsSync(distDir)) {
  console.log('Cleaning dist directory...');
  rmSync(distDir, { recursive: true, force: true });
}
mkdirSync(distDir, { recursive: true });

// 2. Build Bundle
if (process.env.SKIP_INSTALL === 'true') {
  console.log(
    'Skipping npm clean and install (SKIP_INSTALL=true); running bundle...',
  );
} else {
  console.log('Running npm clean, install, and bundle...');
}
try {
  if (process.env.SKIP_INSTALL !== 'true') {
    runCommand('npm', ['run', 'clean']);
    runCommand('npm', ['install']);
  }
  runCommand('npm', ['run', 'bundle']);
} catch (e) {
  console.error('Build step failed:', e.message);
  process.exit(1);
}

// 2b. Copy host-platform ripgrep binary into the bundle for the SEA.
// (npm tarballs omit these to stay under the registry upload limit.)
const ripgrepVendorSrc = join(root, 'packages/core/vendor/ripgrep');
const ripgrepVendorDest = join(bundleDir, 'vendor', 'ripgrep');
if (existsSync(ripgrepVendorSrc)) {
  const rgBinName = `rg-${process.platform}-${process.arch}${
    process.platform === 'win32' ? '.exe' : ''
  }`;
  const rgSrc = join(ripgrepVendorSrc, rgBinName);
  if (existsSync(rgSrc)) {
    mkdirSync(ripgrepVendorDest, { recursive: true });
    cpSync(rgSrc, join(ripgrepVendorDest, rgBinName), { dereference: true });
    console.log(`Copied ${rgBinName} to bundle/vendor/ripgrep/`);
  } else {
    console.warn(
      `Warning: bundled ripgrep binary not found for ${process.platform}/${process.arch} at ${rgSrc}. ` +
        `The SEA will fall back to system grep at runtime.`,
    );
  }
}

// 2c. Ensure and copy the host-platform Lightpanda binary into the bundle.
// Lightpanda binaries are 75-95 MB each and are not checked into git (unlike
// ripgrep); they are downloaded build-time from the pinned, SHA-256-verified
// upstream release (scripts/download-lightpanda-binaries.mjs) unless
// SKIP_LIGHTPANDA_DOWNLOAD=true. Missing binaries degrade to a PATH-installed
// `lightpanda` at runtime. Windows has no native Lightpanda binary (WSL2 only).
const lightpandaVendorSrc = join(root, 'packages/core/vendor/lightpanda');
const lightpandaVendorDest = join(bundleDir, 'vendor', 'lightpanda');
const lightpandaBinName = `lightpanda-${process.platform}-${process.arch}`;
if (process.platform === 'win32') {
  console.log(
    'Skipping bundled Lightpanda: no native Windows binary (requires WSL2 or a PATH-installed lightpanda).',
  );
} else {
  let lightpandaSrc = join(lightpandaVendorSrc, lightpandaBinName);
  if (
    !existsSync(lightpandaSrc) &&
    process.env.SKIP_LIGHTPANDA_DOWNLOAD !== 'true'
  ) {
    try {
      lightpandaSrc =
        (await ensureHostLightpandaBinary({
          vendorDir: lightpandaVendorSrc,
        })) ?? lightpandaSrc;
    } catch (e) {
      console.warn(
        `Warning: failed to download bundled Lightpanda binary: ${e.message}. ` +
          `The SEA will fall back to a PATH-installed lightpanda at runtime.`,
      );
    }
  }
  if (existsSync(lightpandaSrc)) {
    mkdirSync(lightpandaVendorDest, { recursive: true });
    cpSync(lightpandaSrc, join(lightpandaVendorDest, lightpandaBinName), {
      dereference: true,
    });
    chmodSync(join(lightpandaVendorDest, lightpandaBinName), 0o755);
    // Ship the upstream AGPL-3.0 license text alongside the binary.
    const lightpandaLicenseSrc = join(
      lightpandaVendorSrc,
      'LICENSE-lightpanda.txt',
    );
    if (existsSync(lightpandaLicenseSrc)) {
      cpSync(
        lightpandaLicenseSrc,
        join(lightpandaVendorDest, 'LICENSE-lightpanda.txt'),
        { dereference: true },
      );
    }
    console.log(`Copied ${lightpandaBinName} to bundle/vendor/lightpanda/`);
  } else {
    console.warn(
      `Warning: bundled Lightpanda binary not found for ${process.platform}/${process.arch} at ${lightpandaSrc}. ` +
        `The SEA will fall back to a PATH-installed lightpanda at runtime.`,
    );
  }
}

// 3. Stage & Sign Native Modules
const includeNativeModules = process.env.BUNDLE_NATIVE_MODULES !== 'false';
console.log(`Include Native Modules: ${includeNativeModules}`);

if (includeNativeModules) {
  console.log('Staging and signing native modules...');
  // Prepare staging
  if (existsSync(stagingDir))
    rmSync(stagingDir, { recursive: true, force: true });
  mkdirSync(stagingDir, { recursive: true });

  // Copy @lydell/node-pty to staging
  const lydellSrc = join(root, 'node_modules/@lydell');
  const lydellStaging = join(stagingDir, 'node_modules/@lydell');

  if (existsSync(lydellSrc)) {
    mkdirSync(dirname(lydellStaging), { recursive: true });
    cpSync(lydellSrc, lydellStaging, { recursive: true });
  } else {
    console.warn(
      'Warning: @lydell/node-pty not found in node_modules. Native terminal features may fail.',
    );
  }

  // Copy @github/keytar to staging
  const githubSrc = join(root, 'node_modules/@github');
  const githubStaging = join(stagingDir, 'node_modules/@github');

  if (existsSync(githubSrc)) {
    mkdirSync(dirname(githubStaging), { recursive: true });
    cpSync(githubSrc, githubStaging, { recursive: true });
  } else {
    console.warn(
      'Warning: @github/keytar not found in node_modules. Secure keychain features will use file fallback.',
    );
  }

  // Sign Staged .node files
  try {
    const nodeFiles = globSync('**/*.node', {
      cwd: stagingDir,
      absolute: true,
    });
    for (const file of nodeFiles) {
      signFile(file);
    }
  } catch (e) {
    console.warn('Warning: Failed to sign native modules:', e.code);
  }
} else {
  console.log('Skipping native modules bundling (BUNDLE_NATIVE_MODULES=false)');
}

// 4. Generate SEA Configuration and Manifest
console.log('Generating SEA configuration and manifest...');
const packageJson = JSON.parse(
  readFileSync(join(root, 'package.json'), 'utf8'),
);

// Helper to calc hash
const sha256 = (content) => createHash('sha256').update(content).digest('hex');

const assets = {
  'manifest.json': 'bundle/manifest.json',
};

const manifest = {
  main: 'm31a.mjs',
  mainHash: '',
  version: packageJson.version,
  files: [],
};

// Add all javascript chunks from the bundle directory
const jsFiles = globSync('*.js', { cwd: bundleDir });
for (const jsFile of jsFiles) {
  const fsPath = join(bundleDir, jsFile);
  const content = readFileSync(fsPath);
  const hash = sha256(content);

  // Node SEA requires the main entry point to be explicitly mapped
  if (jsFile === 'm31a.js') {
    assets['m31a.mjs'] = fsPath;
    manifest.mainHash = hash;
  } else {
    // Other chunks need to be mapped exactly as they are named so dynamic imports find them
    assets[jsFile] = fsPath;
    manifest.files.push({ key: jsFile, path: jsFile, hash: hash });
  }
}

// Helper to recursively find files from STAGING
function addAssetsFromDir(baseDir, runtimePrefix) {
  const fullDir = join(stagingDir, baseDir);
  if (!existsSync(fullDir)) return;

  const items = globSync('**/*', { cwd: fullDir, nodir: true });
  for (const item of items) {
    const relativePath = join(runtimePrefix, item);
    const assetKey = `files:${relativePath}`;
    const fsPath = join(fullDir, item);

    // Calc hash
    const content = readFileSync(fsPath);
    const hash = sha256(content);

    assets[assetKey] = fsPath;
    manifest.files.push({ key: assetKey, path: relativePath, hash: hash });
  }
}

// Add sb files
const sbFiles = globSync('sandbox-macos-*.sb', { cwd: bundleDir });
for (const sbFile of sbFiles) {
  const fsPath = join(bundleDir, sbFile);
  const content = readFileSync(fsPath);
  const hash = sha256(content);
  assets[sbFile] = fsPath;
  manifest.files.push({ key: sbFile, path: sbFile, hash: hash });
}

// Add policy files
const policyDir = join(bundleDir, 'policies');
if (existsSync(policyDir)) {
  const policyFiles = globSync('*.toml', { cwd: policyDir });
  for (const policyFile of policyFiles) {
    const fsPath = join(policyDir, policyFile);
    const relativePath = join('policies', policyFile);
    const content = readFileSync(fsPath);
    const hash = sha256(content);
    // Use a unique key to avoid collision if filenames overlap (though unlikely here)
    // But sea-launch writes to 'path', so key is just for lookup.
    const assetKey = `policies:${policyFile}`;
    assets[assetKey] = fsPath;
    manifest.files.push({ key: assetKey, path: relativePath, hash: hash });
  }
}

// Helper to embed a bundle subdirectory so __dirname-relative runtime lookups
// (builtin skills, internal docs, bundled MCPs) work inside SEA.
function addBundleSubdirAssets(subDir, keyPrefix) {
  const fullDir = join(bundleDir, subDir);
  if (!existsSync(fullDir)) return;

  const items = globSync('**/*', { cwd: fullDir, nodir: true });
  for (const item of items) {
    const fsPath = join(fullDir, item);
    const relativePath = join(subDir, item);
    const content = readFileSync(fsPath);
    const hash = sha256(content);
    const assetKey = `${keyPrefix}:${item}`;
    assets[assetKey] = fsPath;
    manifest.files.push({ key: assetKey, path: relativePath, hash: hash });
  }
}

addBundleSubdirAssets('builtin', 'builtin');
addBundleSubdirAssets('docs', 'docs');
addBundleSubdirAssets('bundled', 'bundled');
addBundleSubdirAssets('worker', 'worker');

// Add the bundled terminal font (Cascadia Mono NF; copied into bundle/fonts/
// by scripts/copy_bundle_assets.js during step 2). Embedded here so the SEA
// extracts it to <runtime>/fonts/ on first run, where the Windows per-user
// auto-installer (packages/cli/src/utils/bundledFont.ts) finds it. It also
// remains in the external dist/<target>/ payload via
// copyExternalBundleAssets. Missing fonts degrade to install hints only.
if (existsSync(join(bundleDir, 'fonts'))) {
  addBundleSubdirAssets('fonts', 'fonts');
} else {
  console.warn(
    'Warning: bundle/fonts not found; the terminal font will not be embedded in the SEA binary.',
  );
}

// Add ripgrep binary (copied in step 2b). Must be registered here so that
// sea-launch.cjs extracts it to runtimeDir/vendor/ripgrep/ on startup; the
// runtime resolver in packages/core/src/tools/ripGrep.ts uses __dirname-
// relative paths to find it.
if (existsSync(ripgrepVendorDest)) {
  const rgFiles = globSync('*', { cwd: ripgrepVendorDest, nodir: true });
  for (const rgFile of rgFiles) {
    const fsPath = join(ripgrepVendorDest, rgFile);
    const relativePath = join('vendor', 'ripgrep', rgFile);
    const content = readFileSync(fsPath);
    const hash = sha256(content);
    const assetKey = `vendor:${rgFile}`;
    assets[assetKey] = fsPath;
    manifest.files.push({ key: assetKey, path: relativePath, hash: hash });
  }
}

// Add Lightpanda binary (copied in step 2c), registered the same way as
// ripgrep so sea-launch.cjs extracts it to runtimeDir/vendor/lightpanda/
// on startup; the runtime resolver in lightpanda-renderer.ts finds it via
// __dirname-relative vendor paths.
if (existsSync(lightpandaVendorDest)) {
  const lightpandaFiles = globSync('*', {
    cwd: lightpandaVendorDest,
    nodir: true,
  });
  for (const lightpandaFile of lightpandaFiles) {
    const fsPath = join(lightpandaVendorDest, lightpandaFile);
    const relativePath = join('vendor', 'lightpanda', lightpandaFile);
    const content = readFileSync(fsPath);
    const hash = sha256(content);
    const assetKey = `lightpanda:${lightpandaFile}`;
    assets[assetKey] = fsPath;
    manifest.files.push({ key: assetKey, path: relativePath, hash: hash });
  }
}

// Add the Windows native sandbox helper (compiled into bundle/ by
// scripts/copy_bundle_assets.js during step 2). Registered as a root-level
// asset so sea-launch.cjs extracts it to <runtimeDir>/M31aSandbox.exe -
// where the bundled WindowsSandboxManager resolves it from the extracted
// chunk's __dirname. The manifest SHA-256 entry also gives integrity
// verification on reuse (see verifyIntegrity in sea/sea-launch.cjs).
// Windows builds only: the helper is a win32 binary and other platforms
// never load it (issue #226).
if (process.platform === 'win32') {
  const sandboxHelperPath = join(bundleDir, 'M31aSandbox.exe');
  if (!existsSync(sandboxHelperPath)) {
    console.error(
      `Error: Windows sandbox helper not found at ${sandboxHelperPath}.\n` +
        `Run "npm run bundle" first (scripts/copy_bundle_assets.js compiles and copies it).`,
    );
    process.exit(1);
  }
  const sandboxHelperKey = 'sandbox-helper:M31aSandbox.exe';
  assets[sandboxHelperKey] = sandboxHelperPath;
  manifest.files.push({
    key: sandboxHelperKey,
    path: 'M31aSandbox.exe',
    hash: sha256(readFileSync(sandboxHelperPath)),
  });
  console.log('Embedded Windows sandbox helper (M31aSandbox.exe) in SEA.');
}

// Add assets from Staging
if (includeNativeModules) {
  addAssetsFromDir('node_modules/@lydell', 'node_modules/@lydell');
  addAssetsFromDir('node_modules/@github', 'node_modules/@github');
}

/**
 * Returns true if the current Node.js runtime natively supports `--build-sea`
 * (added in Node.js v25.5.0), which avoids external `postject` ELF/Mach-O issues.
 * @returns {boolean}
 */
function supportsNativeBuildSea() {
  const [major = 0, minor = 0] = process.versions.node.split('.').map(Number);
  return major > 25 || (major === 25 && minor >= 5);
}

/**
 * Copies non-embedded bundle assets into the target output directory while
 * removing JS/manifest/native staging files that are embedded in the SEA.
 * @param {string} targetDir
 */
function copyExternalBundleAssets(targetDir) {
  console.log('Copying additional resources...');
  if (existsSync(bundleDir)) {
    cpSync(bundleDir, targetDir, { recursive: true });
  }

  const filesToRemove = [
    'm31a.mjs',
    'm31a.mjs.map',
    'm31a-sea.cjs',
    'sea-launch.cjs',
    'manifest.json',
    'native_modules',
    'policies',
    'examples',
    // Windows sandbox helper: embedded in the SEA on win32 (see the
    // sandbox-helper asset above) and extracted to the runtime dir, where
    // the bundled manager resolves it. The external payload copy would
    // just duplicate it beside the binary (issue #226).
    'M31aSandbox.exe',
    'M31aSandbox.cs',
  ];

  for (const f of filesToRemove) {
    const p = join(targetDir, f);
    if (existsSync(p)) rmSync(p, { recursive: true, force: true });
  }

  for (const f of globSync('*.{js,js.map}', { cwd: targetDir })) {
    rmSync(join(targetDir, f));
  }

  for (const f of globSync('sandbox-macos-*.sb', { cwd: targetDir })) {
    rmSync(join(targetDir, f));
  }
}

/**
 * Prepares a clean, thinned (on macOS), unsigned base Node binary at `destPath`.
 * @param {string} destPath
 * @param {string} arch
 * @param {string} platform
 */
function prepareBaseNodeBinary(destPath, arch, platform) {
  const nodeBinary = process.execPath;
  console.log(`Copying node binary from ${nodeBinary} to ${destPath}...`);
  copyFileSync(nodeBinary, destPath);

  if (platform === 'darwin') {
    console.log(`Thinning universal binary for ${arch}...`);
    try {
      // Attempt to thin the binary. Will fail safely if it's not a fat binary.
      runCommand('lipo', [destPath, '-thin', arch, '-output', destPath]);
    } catch (e) {
      console.log(`Skipping lipo thinning: ${e.message}`);
    }
  }

  removeSignature(destPath);
}

function cleanupTempArtifacts(extraPaths = []) {
  for (const p of [seaConfigPath, manifestPath, ...extraPaths]) {
    if (p && existsSync(p)) {
      rmSync(p, { recursive: true, force: true });
    }
  }
  if (existsSync(stagingDir)) {
    rmSync(stagingDir, { recursive: true, force: true });
  }
}

writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

const platform = process.platform;
const arch = process.arch;
const targetName = `${platform}-${arch}`;
console.log(`Targeting: ${targetName}`);

const targetDir = join(distDir, targetName);
mkdirSync(targetDir, { recursive: true });

const binaryName = platform === 'win32' ? 'm31a.exe' : 'm31a';
const targetBinaryPath = join(targetDir, binaryName);
const useNativeBuildSea = supportsNativeBuildSea();

if (useNativeBuildSea) {
  const baseBinaryPath = join(distDir, `${binaryName}.base`);
  prepareBaseNodeBinary(baseBinaryPath, arch, platform);

  const seaConfig = {
    main: 'sea/sea-launch.cjs',
    executable: baseBinaryPath,
    output: targetBinaryPath,
    disableExperimentalSEAWarning: true,
    assets: assets,
  };

  writeFileSync(seaConfigPath, JSON.stringify(seaConfig, null, 2));
  console.log(
    `Configured ${Object.keys(assets).length} embedded assets (using native --build-sea).`,
  );

  try {
    console.log('Building single executable with node --build-sea...');
    runCommand('node', ['--build-sea', 'sea-config.json']);
    chmodSync(targetBinaryPath, 0o755);
  } catch (e) {
    console.error('Failed to build SEA binary:', e.message);
    cleanupTempArtifacts([baseBinaryPath]);
    process.exit(1);
  }

  copyExternalBundleAssets(targetDir);

  console.log('Signing final executable...');
  try {
    signFile(targetBinaryPath);
  } catch (e) {
    console.warn('Warning: Final signing failed:', e.code);
    console.warn('Continuing without signing...');
  }

  console.log('Cleaning up artifacts...');
  cleanupTempArtifacts([baseBinaryPath]);
} else {
  const blobPath = join(distDir, 'sea-prep.blob');
  const seaConfig = {
    main: 'sea/sea-launch.cjs',
    output: 'dist/sea-prep.blob',
    disableExperimentalSEAWarning: true,
    assets: assets,
  };

  writeFileSync(seaConfigPath, JSON.stringify(seaConfig, null, 2));
  console.log(`Configured ${Object.keys(assets).length} embedded assets.`);

  // 5. Generate SEA Blob
  console.log('Generating SEA blob...');
  try {
    runCommand('node', ['--experimental-sea-config', 'sea-config.json']);
  } catch (e) {
    console.error('Failed to generate SEA blob:', e.message);
    cleanupTempArtifacts([blobPath]);
    process.exit(1);
  }

  if (!existsSync(blobPath)) {
    console.error('Error: sea-prep.blob not found in dist/');
    process.exit(1);
  }

  // 6. Identify Target & Prepare Binary
  prepareBaseNodeBinary(targetBinaryPath, arch, platform);
  copyExternalBundleAssets(targetDir);

  // 7. Inject Blob
  console.log('Injecting SEA blob...');
  const sentinelFuse = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';

  try {
    chmodSync(targetBinaryPath, 0o755);
    const args = [
      'postject',
      targetBinaryPath,
      'NODE_SEA_BLOB',
      blobPath,
      '--sentinel-fuse',
      sentinelFuse,
    ];

    if (platform === 'darwin') {
      args.push('--macho-segment-name', 'NODE_SEA');
    }

    runCommand('npx', ['--yes', ...args]);
    console.log('Injection successful.');
  } catch (e) {
    console.error('Postject failed:', e.message);
    cleanupTempArtifacts([blobPath]);
    process.exit(1);
  }

  // 8. Final Signing
  console.log('Signing final executable...');
  try {
    signFile(targetBinaryPath);
  } catch (e) {
    console.warn('Warning: Final signing failed:', e.code);
    console.warn('Continuing without signing...');
  }

  // 9. Cleanup
  console.log('Cleaning up artifacts...');
  cleanupTempArtifacts([blobPath]);
}

console.log(`Binary built successfully in ${targetDir}`);
