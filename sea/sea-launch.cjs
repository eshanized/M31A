const { getAsset } = require('node:sea');
const process = require('node:process');
const nodeModule = require('node:module');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const fs = require('node:fs');
const os = require('node:os');
const crypto = require('node:crypto');

// --- Helper Functions ---

/**
 * Strips the "ghost" argument that Node SEA sometimes injects (argv[2] == argv[0]),
 * including when argv[2] is a symlink pointing to execPath.
 * @param {string[]} argv
 * @param {string} execPath
 * @param {function} resolveFn
 * @param {function} realpathFn
 * @returns {boolean} True if an argument was removed.
 */
function sanitizeArgv(
  argv,
  execPath,
  resolveFn = path.resolve,
  realpathFn = resolveFn === path.resolve ? fs.realpathSync : undefined,
) {
  if (argv.length > 2) {
    let binaryAbs = resolveFn(execPath);
    if (typeof realpathFn === 'function') {
      try {
        binaryAbs = realpathFn(binaryAbs);
      } catch {
        // Keep resolved path when execPath does not exist (e.g. mocked tests).
      }
    }
    let arg2Abs = resolveFn(argv[2]);
    if (typeof realpathFn === 'function') {
      try {
        arg2Abs = realpathFn(arg2Abs);
      } catch {
        // Keep resolved path when argv[2] is a non-path argument.
      }
    }
    if (binaryAbs === arg2Abs) {
      argv.splice(2, 1);
      return true;
    }
  }
  return false;
}

/**
 * Sanitizes a string for use in file paths.
 * @param {string} name
 * @returns {string}
 */
function getSafeName(name) {
  return (name || 'unknown').toString().replace(/[^a-zA-Z0-9.-]/g, '_');
}

/**
 * Verifies the integrity of the runtime directory against the manifest.
 * @param {string} dir
 * @param {object} manifest
 * @param {object} fsMod
 * @param {object} cryptoMod
 * @returns {boolean}
 */
function verifyIntegrity(dir, manifest, fsMod = fs, cryptoMod = crypto) {
  try {
    const calculateHash = (filePath) => {
      const hash = cryptoMod.createHash('sha256');
      const fd = fsMod.openSync(filePath, 'r');
      const buffer = new Uint8Array(65536); // 64KB
      try {
        let bytesRead = 0;
        while (
          (bytesRead = fsMod.readSync(fd, buffer, 0, buffer.length, null)) !== 0
        ) {
          hash.update(buffer.subarray(0, bytesRead));
        }
      } finally {
        fsMod.closeSync(fd);
      }
      return hash.digest('hex');
    };

    if (calculateHash(path.join(dir, 'm31a.mjs')) !== manifest.mainHash)
      return false;
    if (manifest.files) {
      for (const file of manifest.files) {
        if (calculateHash(path.join(dir, file.path)) !== file.hash)
          return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Prepares the runtime directory, extracting assets if necessary.
 * @param {object} manifest
 * @param {function} getAssetFn
 * @param {object} deps Dependencies (fs, os, path, processEnv)
 * @returns {string} The path to the prepared runtime directory.
 */
function prepareRuntime(manifest, getAssetFn, deps = {}) {
  const fsMod = deps.fs || fs;
  const osMod = deps.os || os;
  const pathMod = deps.path || path;
  const processEnv = deps.processEnv || process.env;
  const processPid = deps.processPid || process.pid;
  const processUid =
    deps.processUid || (process.getuid ? process.getuid() : 'unknown');
  const platform = deps.platform || process.platform;

  const version = manifest.version || '0.0.0';
  const safeVersion = getSafeName(version);
  const userInfo = osMod.userInfo();
  const username =
    userInfo.username || processEnv.USER || processUid || 'unknown';
  const safeUsername = getSafeName(username);

  let tempBase = osMod.tmpdir();

  if (platform === 'win32' && processEnv.LOCALAPPDATA) {
    const appDir = pathMod.join(processEnv.LOCALAPPDATA, 'M31A');
    try {
      if (!fsMod.existsSync(appDir)) {
        fsMod.mkdirSync(appDir, { recursive: true, mode: 0o700 });
      }
      tempBase = appDir;
    } catch {
      // Fallback to tmpdir
    }
  }

  const finalRuntimeDir = pathMod.join(
    tempBase,
    `m31a-runtime-${safeVersion}-${safeUsername}`,
  );

  let runtimeDir;
  let useExisting = false;

  const isSecure = (dir) => {
    try {
      const stat = fsMod.lstatSync(dir);
      if (!stat.isDirectory()) return false;
      if (processUid !== 'unknown' && stat.uid !== processUid) return false;
      // Skip strict permission check on Windows as it's unreliable with standard fs.stat
      if (platform !== 'win32' && (stat.mode & 0o777) !== 0o700) return false;
      return true;
    } catch {
      return false;
    }
  };
  const isDanglingSymlink = (target) => {
    try {
      return fsMod.lstatSync(target).isSymbolicLink();
    } catch {
      return false;
    }
  };
  if (fsMod.existsSync(finalRuntimeDir) || isDanglingSymlink(finalRuntimeDir)) {
    if (isSecure(finalRuntimeDir)) {
      if (
        verifyIntegrity(finalRuntimeDir, manifest, fsMod, deps.crypto || crypto)
      ) {
        runtimeDir = finalRuntimeDir;
        useExisting = true;
      } else {
        try {
          fsMod.rmSync(finalRuntimeDir, { recursive: true, force: true });
        } catch {}
      }
    } else {
      try {
        fsMod.rmSync(finalRuntimeDir, { recursive: true, force: true });
      } catch {}
    }
  }

  if (!useExisting) {
    const cryptoMod = deps.crypto || crypto;
    const randSuffix =
      typeof cryptoMod.randomBytes === 'function'
        ? cryptoMod.randomBytes(16).toString('hex')
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const setupDir = pathMod.join(
      tempBase,
      `m31a-setup-${processPid}-${randSuffix}`,
    );

    try {
      // Exclusive creation (recursive: false) ensures a pre-created directory
      // in shared tmpdir cannot be silently hijacked.
      fsMod.mkdirSync(setupDir, { recursive: false, mode: 0o700 });
      const writeToSetup = (assetKey, relPath) => {
        const content = getAssetFn(assetKey);
        if (!content) return;
        const destPath = pathMod.join(setupDir, relPath);
        const destDir = pathMod.dirname(destPath);
        if (!fsMod.existsSync(destDir))
          fsMod.mkdirSync(destDir, { recursive: true, mode: 0o700 });
        fsMod.writeFileSync(destPath, new Uint8Array(content), {
          mode: 0o700,
        });
      };
      writeToSetup('m31a.mjs', 'm31a.mjs');
      if (manifest.files) {
        for (const file of manifest.files) {
          writeToSetup(file.key, file.path);
        }
      }
      try {
        fsMod.renameSync(setupDir, finalRuntimeDir);
        runtimeDir = finalRuntimeDir;
      } catch (renameErr) {
        if (
          fsMod.existsSync(finalRuntimeDir) &&
          isSecure(finalRuntimeDir) &&
          verifyIntegrity(
            finalRuntimeDir,
            manifest,
            fsMod,
            deps.crypto || crypto,
          )
        ) {
          runtimeDir = finalRuntimeDir;
          try {
            fsMod.rmSync(setupDir, { recursive: true, force: true });
          } catch {}
        } else {
          throw renameErr;
        }
      }
    } catch (e) {
      console.error(
        'Fatal Error: Failed to setup secure runtime. Please try running again and if error persists please reinstall.',
        e,
      );
      try {
        fsMod.rmSync(setupDir, { recursive: true, force: true });
      } catch {}
      process.exit(1);
    }
  }

  return runtimeDir;
}

/**
 * Resolve which entrypoint inside the integrity-verified runtime directory
 * should be imported. Ink spawns its terminal buffer renderer via child_process.fork
 * with INK_WORKER=true, which launches process.execPath inside a SEA binary.
 */
function resolveEntryTarget(
  runtimeDir,
  env = process.env,
  fsMod = fs,
  pathMod = path,
) {
  if (env && env.INK_WORKER === 'true') {
    const workerPath = pathMod.join(runtimeDir, 'worker', 'worker-entry.js');
    if (!fsMod.existsSync(workerPath)) {
      throw new Error(
        `Missing verified Ink worker entrypoint at ${workerPath}. Please reinstall.`,
      );
    }
    return workerPath;
  }
  return pathMod.join(runtimeDir, 'm31a.mjs');
}

// --- Main Execution ---

async function main(getAssetFn = getAsset) {
  process.env.IS_BINARY = 'true';

  if (nodeModule.enableCompileCache) {
    nodeModule.enableCompileCache();
  }

  process.noDeprecation = true;

  sanitizeArgv(process.argv, process.execPath);

  process.title = 'm31a';

  const manifestJson = getAssetFn('manifest.json', 'utf8');
  if (!manifestJson) {
    console.error('Fatal Error: Corrupted binary. Please reinstall.');
    process.exit(1);
  }

  const manifest = JSON.parse(manifestJson);

  const runtimeDir = prepareRuntime(manifest, getAssetFn, {
    fs,
    os,
    path,
    processEnv: process.env,
    crypto,
  });

  const bootPath = path.join(runtimeDir, 'sea-boot.cjs');

  // Inside a Node SEA embedder entry point, direct import() only resolves built-in
  // modules (ERR_UNKNOWN_BUILTIN_MODULE for file:// URLs). Evaluating import() from
  // an on-disk CommonJS trampoline delegates through Node's standard ESM loader.
  try {
    const entryPath = resolveEntryTarget(runtimeDir, process.env, fs, path);
    if (!fs.existsSync(bootPath)) {
      fs.writeFileSync(
        bootPath,
        'module.exports = (specifier) => import(specifier);\n',
        { mode: 0o600 },
      );
    }
    const importFromDisk = nodeModule.createRequire(bootPath)(bootPath);
    await importFromDisk(pathToFileURL(entryPath).href);
  } catch (err) {
    console.error('Fatal Error: Failed to launch. Please reinstall.', err);
    console.error(err);
    process.exit(1);
  }
}

// Only execute if this is the main module (standard Node behavior)
// or if explicitly running as the SEA entry point (heuristic).
if (require.main === module) {
  main().catch((err) => {
    console.error('Unhandled error in sea-launch:', err);
    process.exit(1);
  });
}

module.exports = {
  sanitizeArgv,
  getSafeName,
  verifyIntegrity,
  prepareRuntime,
  resolveEntryTarget,
  main,
};
