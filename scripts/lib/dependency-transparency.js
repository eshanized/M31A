//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { builtinModules } from 'node:module';
import path from 'node:path';

/** @type {Set<string>} */
const NODE_BUILTINS = new Set([
  ...builtinModules,
  ...builtinModules.map((m) => `node:${m}`),
]);

const CLASSIFICATION_PRIORITY = {
  'platform-specific': 5,
  optional: 4,
  'external-runtime': 3,
  bundled: 2,
  'embedded-component': 1,
  'development-only': 0,
};

const VALID_CLASSIFICATIONS = new Set(Object.keys(CLASSIFICATION_PRIORITY));

/**
 * Safely reads and parses a JSON file.
 * @param {string} filePath
 * @returns {any}
 */
export function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

/**
 * Safely reads JSON if the file exists, otherwise returns null.
 * @param {string} filePath
 * @returns {any | null}
 */
export function readJsonIfExists(filePath) {
  if (!fs.existsSync(filePath)) return null;
  return readJson(filePath);
}

/**
 * Returns a valid npm PURL (pkg:npm/...) per the Package URL spec.
 * Scoped packages encode `@` as `%40`.
 * @param {string} name
 * @param {string} version
 * @param {string} [ecosystem='npm']
 * @returns {string}
 */
export function buildPurl(name, version, ecosystem = 'npm') {
  const safeVersion = version && version !== 'unknown' ? `@${version}` : '';
  if (ecosystem === 'npm') {
    if (name.startsWith('@')) {
      const [scope, pkgName] = name.split('/');
      return `pkg:npm/${encodeURIComponent(scope)}/${encodeURIComponent(pkgName)}${safeVersion}`;
    }
    return `pkg:npm/${encodeURIComponent(name)}${safeVersion}`;
  }
  const encodedName = name
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return `pkg:${ecosystem}/${encodedName}${safeVersion}`;
}

/**
 * Canonical deduplication key for a component.
 * @param {string} name
 * @param {string} version
 * @param {string} [ecosystem='npm']
 * @returns {string}
 */
export function componentKey(name, version, ecosystem = 'npm') {
  return `${ecosystem}:${name}@${version || 'unknown'}`;
}

/**
 * Extracts a normalized repository URL from package.json's `repository` field.
 * @param {unknown} repository
 * @returns {string | null}
 */
export function normalizeRepoUrl(repository) {
  if (!repository) return null;
  let raw = '';
  if (typeof repository === 'string') {
    raw = repository.trim();
  } else if (typeof repository === 'object' && 'url' in repository) {
    raw = String(repository.url || '').trim();
  }
  if (!raw) return null;

  if (raw.startsWith('github:')) {
    return `https://github.com/${raw.slice('github:'.length).replace(/\.git$/, '')}`;
  }
  if (raw.startsWith('gitlab:')) {
    return `https://gitlab.com/${raw.slice('gitlab:'.length).replace(/\.git$/, '')}`;
  }
  if (raw.startsWith('bitbucket:')) {
    return `https://bitbucket.org/${raw.slice('bitbucket:'.length).replace(/\.git$/, '')}`;
  }
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(raw)) {
    return `https://github.com/${raw.replace(/\.git$/, '')}`;
  }
  if (raw.startsWith('git+https://')) {
    return raw.slice('git+'.length).replace(/\.git$/, '');
  }
  if (raw.startsWith('git+http://')) {
    return raw.slice('git+'.length).replace(/\.git$/, '');
  }
  if (raw.startsWith('git://github.com/')) {
    return `https://github.com/${raw.slice('git://github.com/'.length).replace(/\.git$/, '')}`;
  }
  if (raw.startsWith('git+ssh://git@github.com/')) {
    return `https://github.com/${raw.slice('git+ssh://git@github.com/'.length).replace(/\.git$/, '')}`;
  }
  if (raw.startsWith('ssh://git@github.com/')) {
    return `https://github.com/${raw.slice('ssh://git@github.com/'.length).replace(/\.git$/, '')}`;
  }
  if (raw.startsWith('git@github.com:')) {
    return `https://github.com/${raw.slice('git@github.com:'.length).replace(/\.git$/, '')}`;
  }
  if (raw.startsWith('git://')) {
    return `https://${raw.slice('git://'.length).replace(/\.git$/, '')}`;
  }
  if (/^https?:\/\//i.test(raw)) {
    return raw.replace(/\.git$/, '');
  }
  return null;
}

/**
 * Extracts a normalized license string from package.json.
 * @param {any} pkgJson
 * @param {any} [lockEntry]
 * @returns {string}
 */
export function extractLicenseString(pkgJson, lockEntry) {
  if (pkgJson) {
    if (typeof pkgJson.license === 'string' && pkgJson.license.trim()) {
      return pkgJson.license.trim();
    }
    if (
      pkgJson.license &&
      typeof pkgJson.license === 'object' &&
      typeof pkgJson.license.type === 'string' &&
      pkgJson.license.type.trim()
    ) {
      return pkgJson.license.type.trim();
    }
    if (Array.isArray(pkgJson.licenses) && pkgJson.licenses.length > 0) {
      const ids = pkgJson.licenses
        .map((l) => (typeof l === 'string' ? l : l?.type))
        .filter((s) => typeof s === 'string' && s.trim())
        .map((s) => s.trim());
      if (ids.length === 1) return ids[0];
      if (ids.length > 1) return `(${ids.join(' OR ')})`;
    }
  }
  if (
    lockEntry &&
    typeof lockEntry.license === 'string' &&
    lockEntry.license.trim()
  ) {
    return lockEntry.license.trim();
  }
  return 'UNKNOWN';
}

const COMMON_LICENSE_NORMALIZATIONS = new Map([
  ['apache 2', 'Apache-2.0'],
  ['apache 2.0', 'Apache-2.0'],
  ['apache-2', 'Apache-2.0'],
  ['apache2', 'Apache-2.0'],
  ['apache license 2.0', 'Apache-2.0'],
  ['apache license, version 2.0', 'Apache-2.0'],
  ['mit license', 'MIT'],
  ['bsd', 'BSD-3-Clause'],
  ['bsd-2', 'BSD-2-Clause'],
  ['bsd-3', 'BSD-3-Clause'],
  ['bsd 2-clause', 'BSD-2-Clause'],
  ['bsd 3-clause', 'BSD-3-Clause'],
  ['public domain', 'CC0-1.0'],
  ['sil ofl 1.1', 'OFL-1.1'],
  ['isc license', 'ISC'],
]);

/**
 * Loads valid SPDX license identifiers from the vendored CycloneDX schema.
 * @param {string} spdxSchemaPath
 * @returns {Set<string>}
 */
export function loadSpdxLicenseIds(spdxSchemaPath) {
  const schema = readJsonIfExists(spdxSchemaPath);
  if (schema && Array.isArray(schema.enum)) {
    return new Set(schema.enum);
  }
  return new Set();
}

/**
 * Formats a license string as a CycloneDX 1.6 `licenses` array entry.
 * Only emits `license.id` / `expression` when valid per SPDX schema;
 * otherwise falls back safely to `license.name`.
 * @param {string} rawLicense
 * @param {Set<string>} spdxIds
 * @returns {Array<Record<string, any>>}
 */
export function toCycloneDxLicenses(rawLicense, spdxIds) {
  const trimmed = (rawLicense || '').trim();
  if (!trimmed || trimmed === 'UNKNOWN') {
    return [];
  }
  const normalized =
    COMMON_LICENSE_NORMALIZATIONS.get(trimmed.toLowerCase()) || trimmed;

  if (spdxIds.has(normalized)) {
    return [{ license: { id: normalized } }];
  }
  // Handle simple valid SPDX expressions like "(MIT OR Apache-2.0)" or "MIT AND ISC".
  if (/\b(AND|OR|WITH)\b/.test(normalized)) {
    const tokens = normalized
      .replace(/[()]/g, ' ')
      .split(/\s+/)
      .filter(Boolean);
    const hasWith = tokens.includes('WITH');
    if (!hasWith) {
      const validExpr = tokens.every(
        (tok) => tok === 'AND' || tok === 'OR' || spdxIds.has(tok),
      );
      if (validExpr) {
        return [{ expression: normalized }];
      }
    }
  }
  return [{ license: { name: trimmed } }];
}

/**
 * Converts a package.json npm alias specifier like `npm:@jrichman/ink@6.6.9`
 * into `{ name: '@jrichman/ink', version: '6.6.9' }`.
 * @param {string} spec
 * @returns {{ name: string, version: string | null } | null}
 */
export function parseNpmAlias(spec) {
  if (typeof spec !== 'string' || !spec.startsWith('npm:')) return null;
  const rest = spec.slice('npm:'.length);
  if (rest.startsWith('@')) {
    const slashIdx = rest.indexOf('/');
    if (slashIdx === -1) return null;
    const atIdx = rest.indexOf('@', slashIdx + 1);
    if (atIdx === -1) return { name: rest, version: null };
    return { name: rest.slice(0, atIdx), version: rest.slice(atIdx + 1) };
  }
  const atIdx = rest.indexOf('@');
  if (atIdx === -1) return { name: rest, version: null };
  return { name: rest.slice(0, atIdx), version: rest.slice(atIdx + 1) };
}

/**
 * Extracts the deepest `node_modules/<pkg>` directory path from a file path
 * (handling esbuild namespace prefixes and scoped packages).
 * @param {string} rawInput
 * @param {string} baseDir
 * @returns {string | null} absolute package directory path, or null
 */
export function resolvePackageDirFromInput(rawInput, baseDir) {
  if (!rawInput || typeof rawInput !== 'string') return null;
  if (rawInput.startsWith('empty:') || rawInput.startsWith('wasm-runtime:')) {
    return null;
  }
  // Strip non-Windows esbuild namespace prefix like `wasm-embedded:`.
  const cleaned = rawInput.replace(/^[a-z][a-z0-9+.-]{1,}:(?!\/\\)/i, '');
  const absPath = path.isAbsolute(cleaned)
    ? path.normalize(cleaned)
    : path.resolve(baseDir, cleaned);
  const posix = absPath.replaceAll('\\', '/');
  const marker = '/node_modules/';
  const idx = posix.lastIndexOf(marker);
  if (idx === -1) return null;
  const after = posix.slice(idx + marker.length);
  const parts = after.split('/').filter(Boolean);
  if (parts.length === 0) return null;
  const pkgSegments = parts[0].startsWith('@') ? parts.slice(0, 2) : [parts[0]];
  if (parts[0].startsWith('@') && pkgSegments.length < 2) return null;
  return path.normalize(
    posix.slice(0, idx + marker.length) + pkgSegments.join('/'),
  );
}

/**
 * Parses a workspace-relative package path from `node_modules/...`.
 * @param {string} lockKey
 * @returns {string}
 */
export function inferNameFromLockKey(lockKey) {
  const posix = lockKey.replaceAll('\\', '/');
  const marker = 'node_modules/';
  const idx = posix.lastIndexOf(marker);
  return idx === -1 ? posix : posix.slice(idx + marker.length);
}

/**
 * Finds all workspace package directories and names from root `package.json`.
 * @param {string} rootDir
 * @param {any} rootPkg
 * @returns {Map<string, { name: string, dir: string, pkg: any }>}
 */
export function discoverWorkspaces(rootDir, rootPkg) {
  const workspaces = new Map();
  const patterns = Array.isArray(rootPkg.workspaces)
    ? rootPkg.workspaces
    : Array.isArray(rootPkg.workspaces?.packages)
      ? rootPkg.workspaces.packages
      : [];

  for (const pattern of patterns) {
    const clean = pattern.replace(/\\/g, '/').replace(/\/+$/, '');
    if (clean.endsWith('/*')) {
      const parentDir = path.join(rootDir, clean.slice(0, -2));
      if (!fs.existsSync(parentDir)) continue;
      for (const entry of fs.readdirSync(parentDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const wsDir = path.join(parentDir, entry.name);
        const wsPkg = readJsonIfExists(path.join(wsDir, 'package.json'));
        if (wsPkg && wsPkg.name) {
          workspaces.set(wsPkg.name, {
            name: wsPkg.name,
            dir: wsDir,
            pkg: wsPkg,
          });
        }
      }
    } else {
      const wsDir = path.join(rootDir, clean);
      const wsPkg = readJsonIfExists(path.join(wsDir, 'package.json'));
      if (wsPkg && wsPkg.name) {
        workspaces.set(wsPkg.name, {
          name: wsPkg.name,
          dir: wsDir,
          pkg: wsPkg,
        });
      }
    }
  }
  return workspaces;
}

/**
 * Resolves a package's lockfile key and entry following Node module resolution
 * rules from a starting lockfile location.
 * @param {Record<string, any>} lockPackages
 * @param {string} fromLockKey e.g. `node_modules/@lydell/node-pty` or ``
 * @param {string} depName
 * @returns {{ lockKey: string, entry: any } | null}
 */
export function resolveLockDependency(lockPackages, fromLockKey, depName) {
  let cursor = fromLockKey;
  while (true) {
    const candidate = cursor
      ? `${cursor}/node_modules/${depName}`
      : `node_modules/${depName}`;
    if (Object.hasOwn(lockPackages, candidate)) {
      return { lockKey: candidate, entry: lockPackages[candidate] };
    }
    if (!cursor) break;
    const nmIdx = cursor.lastIndexOf('/node_modules/');
    if (nmIdx !== -1) {
      cursor = cursor.slice(0, nmIdx);
    } else if (cursor.startsWith('node_modules/')) {
      cursor = '';
    } else {
      cursor = '';
    }
  }
  return null;
}

/**
 * Collects alias names (e.g. `ink` -> `@jrichman/ink`) declared across root and
 * workspace manifests.
 * @param {any} rootPkg
 * @param {Map<string, { name: string, dir: string, pkg: any }>} workspaces
 * @returns {Map<string, Set<string>>} realPackageName -> Set of alias names
 */
export function collectDeclaredAliases(rootPkg, workspaces) {
  const aliases = new Map();
  const manifests = [rootPkg, ...[...workspaces.values()].map((w) => w.pkg)];
  for (const manifest of manifests) {
    for (const section of [
      manifest.dependencies,
      manifest.optionalDependencies,
      manifest.devDependencies,
      manifest.overrides,
    ]) {
      if (!section || typeof section !== 'object') continue;
      for (const [aliasName, spec] of Object.entries(section)) {
        const parsed = parseNpmAlias(spec);
        if (!parsed || parsed.name === aliasName) continue;
        if (!aliases.has(parsed.name)) aliases.set(parsed.name, new Set());
        aliases.get(parsed.name).add(aliasName);
      }
    }
  }
  return aliases;
}

/**
 * Collects direct dependency package names declared by workspace manifests
 * (excluding devDependencies and workspace packages themselves).
 * @param {any} rootPkg
 * @param {Map<string, { name: string, dir: string, pkg: any }>} workspaces
 * @returns {Set<string>}
 */
export function collectDirectRuntimeNames(rootPkg, workspaces) {
  const direct = new Set();
  const wsNames = new Set(workspaces.keys());
  const manifests = [rootPkg, ...[...workspaces.values()].map((w) => w.pkg)];
  for (const manifest of manifests) {
    for (const section of [
      manifest.dependencies,
      manifest.optionalDependencies,
    ]) {
      if (!section || typeof section !== 'object') continue;
      for (const [name, spec] of Object.entries(section)) {
        if (wsNames.has(name)) continue;
        const parsed = parseNpmAlias(spec);
        direct.add(parsed ? parsed.name : name);
      }
    }
  }
  return direct;
}

/**
 * Reads license and notice files from a package directory on disk.
 * @param {string} pkgDir
 * @returns {Array<{ filename: string, content: string, sha256: string }>}
 */
export function collectLicenseFiles(pkgDir) {
  if (!pkgDir || !fs.existsSync(pkgDir)) return [];
  const results = [];
  let entries = [];
  try {
    entries = fs.readdirSync(pkgDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const matcher = /^(license|licence|notice|copying)(\.[a-z0-9_-]+)?$/i;
  const skipExt = /\.(js|cjs|mjs|ts|tsx|json|map|wasm|node)$/i;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!matcher.test(entry.name) || skipExt.test(entry.name)) continue;
    const fullPath = path.join(pkgDir, entry.name);
    try {
      const content = fs.readFileSync(fullPath, 'utf8').replace(/\r\n/g, '\n');
      if (!content.trim()) continue;
      const sha256 = createHash('sha256').update(content).digest('hex');
      results.push({ filename: entry.name, content: content.trim(), sha256 });
    } catch {
      // Skip unreadable files
    }
  }
  results.sort((a, b) => a.filename.localeCompare(b.filename));
  return results;
}

/**
 * Extracts copyright lines from a license/notice text.
 * @param {string} text
 * @returns {string[]}
 */
export function extractCopyrightLines(text) {
  const lines = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (
      /^copyright\s*(\(c\)|©)?\s*\d{4}/i.test(trimmed) ||
      /^©\s*\d{4}/.test(trimmed)
    ) {
      lines.push(trimmed);
    }
  }
  return [...new Set(lines)];
}

/**
 * Parses upstream Chromium-style `THIRD_PARTY_NOTICES` files (such as the one
 * shipped inside `chrome-devtools-mcp/build/src/third_party/THIRD_PARTY_NOTICES`).
 * @param {string} content
 * @returns {Array<{ name: string, version: string, license: string, url: string | null, noticeText: string }>}
 */
export function parseThirdPartyNoticesFile(content) {
  const normalized = content.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const blocks = [];
  let current = null;

  const flush = () => {
    if (!current) return;
    current.noticeText = current.bodyLines.join('\n').trim();
    delete current.bodyLines;
    blocks.push(current);
    current = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('Name:')) {
      // Confirm this begins a real metadata header block (URL/Version/License nearby)
      const lookahead = lines.slice(i + 1, i + 6).join('\n');
      if (/^(URL|Version|License):/m.test(lookahead)) {
        flush();
        current = {
          name: line.slice('Name:'.length).trim(),
          url: null,
          version: 'unknown',
          license: 'UNKNOWN',
          inHeader: true,
          bodyLines: [],
        };
        continue;
      }
    }
    if (!current) continue;
    if (current.inHeader) {
      if (line.startsWith('URL:')) {
        const rawUrl = line.slice('URL:'.length).trim();
        current.url = normalizeRepoUrl(rawUrl) || rawUrl || null;
        continue;
      }
      if (line.startsWith('Version:')) {
        const ver = line.slice('Version:'.length).trim();
        current.version = ver || 'unknown';
        continue;
      }
      if (line.startsWith('License:')) {
        const lic = line.slice('License:'.length).trim();
        current.license = lic || 'UNKNOWN';
        continue;
      }
      if (line.trim() === '') {
        current.inHeader = false;
        continue;
      }
      // Some blocks omit blank line before separator/license
      if (/^[-=]{10,}$/.test(line.trim())) {
        current.inHeader = false;
        continue;
      }
    }
    if (/^[-=]{20,}$/.test(line.trim())) {
      continue;
    }
    current.bodyLines.push(line);
  }
  flush();
  return blocks;
}

/**
 * Extracts font asset metadata dynamically from `bundle/fonts/` (or `assets/fonts/cascadia-mono-nf/`).
 * @param {string} fontsDir
 * @returns {object | null}
 */
export function inspectBundledFontAsset(fontsDir) {
  if (!fontsDir || !fs.existsSync(fontsDir)) return null;
  const readmePath = path.join(fontsDir, 'README.md');
  const licensePath = path.join(fontsDir, 'LICENSE-OFL.txt');
  const ttfFiles = fs
    .readdirSync(fontsDir)
    .filter((f) => f.toLowerCase().endsWith('.ttf'))
    .sort();
  if (ttfFiles.length === 0) return null;

  let version = 'unknown';
  let homepage = null;
  let license = 'OFL-1.1';
  if (fs.existsSync(readmePath)) {
    const readme = fs.readFileSync(readmePath, 'utf8');
    const upstreamMatch = readme.match(/\*\*Upstream:\*\*\s*<([^>]+)>/i);
    if (upstreamMatch) homepage = upstreamMatch[1];
    const relMatch = readme.match(/release\s+`?v?([0-9]+(?:\.[0-9]+)*)`?/i);
    if (relMatch) version = relMatch[1];
    if (/SIL Open Font License 1\.1/i.test(readme)) license = 'OFL-1.1';
  }

  const fileHashes = ttfFiles.map((file) => {
    const full = path.join(fontsDir, file);
    const data = fs.readFileSync(full);
    return {
      file,
      sha256: createHash('sha256').update(data).digest('hex'),
    };
  });

  const combinedHash = createHash('sha256')
    .update(fileHashes.map((h) => `${h.file}:${h.sha256}`).join('\n'))
    .digest('hex');

  const licenseFiles = fs.existsSync(licensePath)
    ? [
        {
          filename: 'LICENSE-OFL.txt',
          content: fs
            .readFileSync(licensePath, 'utf8')
            .replace(/\r\n/g, '\n')
            .trim(),
          sha256: createHash('sha256')
            .update(fs.readFileSync(licensePath, 'utf8').replace(/\r\n/g, '\n'))
            .digest('hex'),
        },
      ]
    : [];

  return {
    name: 'cascadia-mono-nf',
    displayName: 'Cascadia Mono NF',
    version,
    ecosystem: 'generic',
    purl: buildPurl('cascadia-mono-nf', version, 'generic'),
    license,
    homepage,
    repository: homepage,
    classification: 'embedded-component',
    classifications: ['embedded-component'],
    bundled: true,
    direct: true,
    optional: false,
    platformSpecific: false,
    asset: true,
    os: null,
    cpu: null,
    aliases: [],
    sources: ['bundle/fonts'],
    dependsOn: [],
    integrity: `sha256-${Buffer.from(combinedHash, 'hex').toString('base64')}`,
    sha256: combinedHash,
    files: fileHashes,
    licenseFiles,
    copyrightNotices: licenseFiles.flatMap((lf) =>
      extractCopyrightLines(lf.content),
    ),
    noticeReference: 'bundle/fonts/LICENSE-OFL.txt',
  };
}

/**
 * Normalizes a CycloneDX integrity string (e.g. npm `sha512-...`) into
 * CycloneDX `hashes` array entries.
 * @param {string | null | undefined} integrity
 * @returns {Array<{ alg: string, content: string }>}
 */
export function parseIntegrityToHashes(integrity) {
  if (!integrity || typeof integrity !== 'string') return [];
  const dash = integrity.indexOf('-');
  if (dash === -1) return [];
  const algPrefix = integrity.slice(0, dash).toLowerCase();
  const b64 = integrity.slice(dash + 1).trim();
  const algMap = {
    sha512: 'SHA-512',
    sha384: 'SHA-384',
    sha256: 'SHA-256',
    sha1: 'SHA-1',
  };
  const alg = algMap[algPrefix];
  if (!alg || !b64) return [];
  try {
    const hex = Buffer.from(b64, 'base64').toString('hex');
    if (!hex) return [];
    return [{ alg, content: hex }];
  } catch {
    return [];
  }
}

/**
 * Checks whether an import specifier refers to a Node.js built-in module.
 * @param {string} spec
 * @returns {boolean}
 */
export function isNodeBuiltin(spec) {
  if (!spec) return false;
  return spec.startsWith('node:') || NODE_BUILTINS.has(spec);
}

/**
 * Merges a component record into the canonical map keyed by ecosystem:name@version.
 * @param {Map<string, any>} map
 * @param {any} incoming
 */
export function upsertComponent(map, incoming) {
  const key = componentKey(incoming.name, incoming.version, incoming.ecosystem);
  if (!map.has(key)) {
    map.set(key, {
      ...incoming,
      classifications: [
        ...new Set(incoming.classifications || [incoming.classification]),
      ],
      aliases: [...new Set(incoming.aliases || [])],
      sources: [...new Set(incoming.sources || [])],
      dependsOn: [...new Set(incoming.dependsOn || [])],
      licenseFiles: incoming.licenseFiles || [],
      copyrightNotices: [...new Set(incoming.copyrightNotices || [])],
      os: incoming.os ? [...new Set(incoming.os)].sort() : null,
      cpu: incoming.cpu ? [...new Set(incoming.cpu)].sort() : null,
    });
    return map.get(key);
  }
  const existing = map.get(key);
  const incomingPriority =
    CLASSIFICATION_PRIORITY[incoming.classification] ?? -1;
  const existingPriority =
    CLASSIFICATION_PRIORITY[existing.classification] ?? -1;
  if (incomingPriority > existingPriority) {
    existing.classification = incoming.classification;
  }
  for (const c of incoming.classifications || [incoming.classification]) {
    if (!existing.classifications.includes(c)) existing.classifications.push(c);
  }
  for (const a of incoming.aliases || []) {
    if (!existing.aliases.includes(a)) existing.aliases.push(a);
  }
  for (const s of incoming.sources || []) {
    if (!existing.sources.includes(s)) existing.sources.push(s);
  }
  for (const d of incoming.dependsOn || []) {
    if (!existing.dependsOn.includes(d)) existing.dependsOn.push(d);
  }
  for (const cn of incoming.copyrightNotices || []) {
    if (!existing.copyrightNotices.includes(cn))
      existing.copyrightNotices.push(cn);
  }
  if (incoming.licenseFiles?.length) {
    const seen = new Set(existing.licenseFiles.map((l) => l.sha256));
    for (const lf of incoming.licenseFiles) {
      if (!seen.has(lf.sha256)) {
        existing.licenseFiles.push(lf);
        seen.add(lf.sha256);
      }
    }
  }
  existing.bundled = Boolean(existing.bundled || incoming.bundled);
  existing.direct = Boolean(existing.direct || incoming.direct);
  existing.optional = Boolean(existing.optional || incoming.optional);
  existing.platformSpecific = Boolean(
    existing.platformSpecific || incoming.platformSpecific,
  );
  existing.asset = Boolean(existing.asset || incoming.asset);
  if (
    existing.license === 'UNKNOWN' &&
    incoming.license &&
    incoming.license !== 'UNKNOWN'
  ) {
    existing.license = incoming.license;
  }
  if (!existing.homepage && incoming.homepage)
    existing.homepage = incoming.homepage;
  if (!existing.repository && incoming.repository)
    existing.repository = incoming.repository;
  if (!existing.integrity && incoming.integrity)
    existing.integrity = incoming.integrity;
  if (!existing.resolved && incoming.resolved)
    existing.resolved = incoming.resolved;
  if (!existing.noticeReference && incoming.noticeReference) {
    existing.noticeReference = incoming.noticeReference;
  }
  if (incoming.os) {
    existing.os = [...new Set([...(existing.os || []), ...incoming.os])].sort();
  }
  if (incoming.cpu) {
    existing.cpu = [
      ...new Set([...(existing.cpu || []), ...incoming.cpu]),
    ].sort();
  }
  return existing;
}

/**
 * Normalizes a metafile analysis and collects package metadata + dependency edges.
 * @param {object} params
 * @param {string} params.label e.g. 'cli', 'worker', 'devtools-client', 'browser-mcp'
 * @param {string} params.baseDir
 * @param {any} params.metafile
 * @param {string} params.rootDir
 * @param {Record<string, any>} params.lockPackages
 * @param {Set<string>} params.workspaceNames
 * @param {Map<string, Set<string>>} params.declaredAliases
 * @param {string} params.classification
 * @param {boolean} params.isEmbedded
 */
function analyzeMetafile({
  label,
  baseDir,
  metafile,
  rootDir,
  lockPackages,
  workspaceNames,
  declaredAliases,
  classification,
  isEmbedded,
}) {
  const pkgInfoByDir = new Map();
  const edges = new Map(); // fromKey -> Set<toKey>
  const directKeys = new Set();
  const unexpectedExternals = new Map(); // specifier -> Set<importerPkgOrSource>
  const excludedVirtual = new Set();

  if (!metafile || !metafile.inputs) {
    return {
      pkgInfoByDir,
      edges,
      directKeys,
      unexpectedExternals,
      excludedVirtual,
    };
  }

  // First pass: map every node_modules input file to its resolved package record.
  const inputToKey = new Map();
  for (const rawInput of Object.keys(metafile.inputs)) {
    if (rawInput.startsWith('empty:')) {
      excludedVirtual.add(rawInput.slice('empty:'.length));
      continue;
    }
    const pkgDir = resolvePackageDirFromInput(rawInput, baseDir);
    if (!pkgDir) continue;
    if (!pkgInfoByDir.has(pkgDir)) {
      const pkgJson = readJsonIfExists(path.join(pkgDir, 'package.json'));
      const relLockKey = path.relative(rootDir, pkgDir).replaceAll('\\', '/');
      const lockEntry = Object.hasOwn(lockPackages, relLockKey)
        ? lockPackages[relLockKey]
        : null;
      if (lockEntry?.link) {
        pkgInfoByDir.set(pkgDir, null);
        continue;
      }
      const name =
        pkgJson?.name || lockEntry?.name || inferNameFromLockKey(relLockKey);
      if (workspaceNames.has(name)) {
        pkgInfoByDir.set(pkgDir, null);
        continue;
      }
      const version = pkgJson?.version || lockEntry?.version || 'unknown';
      const key = componentKey(name, version, 'npm');
      const license = extractLicenseString(pkgJson, lockEntry);
      const licenseFiles = collectLicenseFiles(pkgDir);
      const copyrightNotices = licenseFiles.flatMap((lf) =>
        extractCopyrightLines(lf.content),
      );
      const aliasSet = declaredAliases.get(name);
      pkgInfoByDir.set(pkgDir, {
        name,
        version,
        ecosystem: 'npm',
        purl: buildPurl(name, version, 'npm'),
        key,
        lockKey: lockEntry ? relLockKey : null,
        license,
        homepage: pkgJson?.homepage || null,
        repository: normalizeRepoUrl(pkgJson?.repository),
        integrity: lockEntry?.integrity || null,
        resolved: lockEntry?.resolved || null,
        os: lockEntry?.os || pkgJson?.os || null,
        cpu: lockEntry?.cpu || pkgJson?.cpu || null,
        classification,
        classifications: [classification],
        bundled: !isEmbedded,
        direct: false,
        optional: Boolean(lockEntry?.optional),
        platformSpecific: Boolean(
          (lockEntry?.os || pkgJson?.os || []).length > 0 ||
          (lockEntry?.cpu || pkgJson?.cpu || []).length > 0,
        ),
        asset: false,
        aliases: aliasSet ? [...aliasSet].sort() : [],
        sources: [label],
        dependsOn: [],
        licenseFiles,
        copyrightNotices,
        pkgDir,
      });
    }
    const info = pkgInfoByDir.get(pkgDir);
    if (info) {
      inputToKey.set(rawInput, info.key);
    }
  }

  // Second pass: derive direct vs transitive edges and capture external imports.
  for (const [rawInput, meta] of Object.entries(metafile.inputs)) {
    const fromKey = inputToKey.get(rawInput) || null;
    for (const imp of meta.imports || []) {
      if (imp.external) {
        if (imp.path !== '<runtime>' && !isNodeBuiltin(imp.path)) {
          if (!unexpectedExternals.has(imp.path)) {
            unexpectedExternals.set(imp.path, new Set());
          }
          unexpectedExternals.get(imp.path).add(fromKey || rawInput);
        }
        continue;
      }
      const toKey = inputToKey.get(imp.path) || null;
      if (!toKey) continue;
      if (!fromKey) {
        // Imported directly by first-party workspace source code.
        directKeys.add(toKey);
      } else if (fromKey !== toKey) {
        if (!edges.has(fromKey)) edges.set(fromKey, new Set());
        edges.get(fromKey).add(toKey);
      }
    }
  }

  return {
    pkgInfoByDir,
    edges,
    directKeys,
    unexpectedExternals,
    excludedVirtual,
  };
}

/**
 * Generates the complete, classified dependency inventory for M31A.
 *
 * @param {object} options
 * @param {string} options.rootDir
 * @param {string} [options.bundleDir] defaults to `<rootDir>/bundle`
 * @param {string} [options.schemasDir] defaults to `<rootDir>/schemas/cyclonedx`
 * @param {Array<{ label: string, baseDir: string, metafilePath: string, classification?: string, isEmbedded?: boolean }>} [options.metafiles]
 * @param {string[]} [options.externalModules] override external list (else reads `bundle/esbuild-externals.json`)
 * @param {string} [options.browserMcpThirdPartyDir]
 * @param {string} [options.browserMcpBuildExternalsPath]
 * @param {string} [options.fontsDir]
 * @param {boolean} [options.includeDevDependencies] include full dev-only list in inventory
 * @returns {object} structured inventory
 */
export function buildDependencyInventory(options) {
  const rootDir = path.resolve(options.rootDir);
  const bundleDir = path.resolve(
    options.bundleDir || path.join(rootDir, 'bundle'),
  );
  const rootPkg = readJson(path.join(rootDir, 'package.json'));
  const lockfile = readJson(path.join(rootDir, 'package-lock.json'));
  const lockPackages = lockfile.packages || {};

  const workspaces = discoverWorkspaces(rootDir, rootPkg);
  const workspaceNames = new Set(workspaces.keys());
  const declaredAliases = collectDeclaredAliases(rootPkg, workspaces);
  const directRuntimeNames = collectDirectRuntimeNames(rootPkg, workspaces);

  const esbuildExternals =
    readJsonIfExists(path.join(bundleDir, 'esbuild-externals.json')) || {};
  const externalModules =
    options.externalModules ?? esbuildExternals.external ?? [];

  const defaultMetafiles = [
    {
      label: 'cli',
      baseDir: rootDir,
      metafilePath: path.join(bundleDir, 'esbuild-cli.meta.json'),
      classification: 'bundled',
      isEmbedded: false,
    },
    {
      label: 'worker',
      baseDir: rootDir,
      metafilePath: path.join(bundleDir, 'esbuild-worker.meta.json'),
      classification: 'bundled',
      isEmbedded: false,
    },
    {
      label: 'devtools-client',
      baseDir: path.join(rootDir, 'packages/devtools'),
      metafilePath: path.join(
        rootDir,
        'packages/devtools/dist/client/metafile.json',
      ),
      classification: 'bundled',
      isEmbedded: false,
    },
    {
      label: 'browser-mcp',
      baseDir: path.join(rootDir, 'packages/core'),
      metafilePath: path.join(
        rootDir,
        'packages/core/dist/bundled/metafile.json',
      ),
      classification: 'embedded-component',
      isEmbedded: true,
    },
  ];

  const metafiles = options.metafiles || defaultMetafiles;

  const componentsMap = new Map();
  const claimedLockKeys = new Set();
  const externalImportProbes = new Map(); // specifier -> Set<importer>
  const limitations = [];
  const bundleStats = {};

  // 1. Analyze every esbuild metafile
  for (const mf of metafiles) {
    const metafile = readJsonIfExists(mf.metafilePath);
    if (!metafile) {
      limitations.push({
        category: 'missing-metafile',
        message: `Metafile for "${mf.label}" not found at ${path.relative(rootDir, mf.metafilePath).replaceAll('\\', '/')}.`,
      });
      continue;
    }
    const analysis = analyzeMetafile({
      label: mf.label,
      baseDir: mf.baseDir,
      metafile,
      rootDir,
      lockPackages,
      workspaceNames,
      declaredAliases,
      classification: mf.classification || 'bundled',
      isEmbedded: Boolean(mf.isEmbedded),
    });

    let count = 0;
    for (const info of analysis.pkgInfoByDir.values()) {
      if (!info) continue;
      count++;
      if (info.lockKey) claimedLockKeys.add(info.lockKey);
      const isDirect =
        analysis.directKeys.has(info.key) ||
        directRuntimeNames.has(info.name) ||
        (mf.isEmbedded && analysis.directKeys.size === 0);
      const entry = { ...info, direct: isDirect };
      upsertComponent(componentsMap, entry);
    }

    // Wire dependency edges onto canonical components
    for (const [fromKey, targets] of analysis.edges.entries()) {
      const fromComp = componentsMap.get(fromKey);
      if (!fromComp) continue;
      for (const toKey of targets) {
        const toComp = componentsMap.get(toKey);
        if (!toComp || toComp.key === fromComp.key) continue;
        if (!fromComp.dependsOn.includes(toComp.purl)) {
          fromComp.dependsOn.push(toComp.purl);
        }
      }
    }

    for (const [spec, importers] of analysis.unexpectedExternals.entries()) {
      if (!externalImportProbes.has(spec)) {
        externalImportProbes.set(spec, new Set());
      }
      for (const imp of importers) {
        externalImportProbes.get(spec).add(`${mf.label}:${imp}`);
      }
    }

    bundleStats[mf.label] = {
      inputs: Object.keys(metafile.inputs || {}).length,
      packagesResolved: count,
      excludedVirtualModules: [...analysis.excludedVirtual].sort(),
    };
  }

  // 2. Analyze declared external runtime, optional, and platform-specific dependencies
  const rootOptionalDeps = rootPkg.optionalDependencies || {};
  const rootDeps = rootPkg.dependencies || {};
  const externalSet = new Set(externalModules);
  const resolvedExternalPurls = new Set();

  /**
   * @param {string} pkgName
   * @param {string} parentLockKey
   * @param {boolean} inheritedOptional
   * @param {string} sourceLabel
   * @param {Set<string>} visited
   */
  const walkExternal = (
    pkgName,
    parentLockKey,
    inheritedOptional,
    sourceLabel,
    visited,
  ) => {
    const resolved = resolveLockDependency(
      lockPackages,
      parentLockKey,
      pkgName,
    );
    if (!resolved) {
      limitations.push({
        category: 'unresolved-external',
        message: `External dependency "${pkgName}" declared in ${sourceLabel} was not found in package-lock.json.`,
      });
      return null;
    }
    const { lockKey, entry } = resolved;
    if (entry.link) return null;
    if (visited.has(lockKey)) {
      const diskPkg = readJsonIfExists(
        path.join(rootDir, lockKey, 'package.json'),
      );
      const realName =
        diskPkg?.name || entry.name || inferNameFromLockKey(lockKey);
      return buildPurl(
        realName,
        diskPkg?.version || entry.version || 'unknown',
        'npm',
      );
    }
    visited.add(lockKey);
    claimedLockKeys.add(lockKey);

    const pkgDir = path.join(rootDir, lockKey);
    const diskPkg = readJsonIfExists(path.join(pkgDir, 'package.json'));
    const realName =
      diskPkg?.name || entry.name || inferNameFromLockKey(lockKey);
    const version = diskPkg?.version || entry.version || 'unknown';
    const isOptional = Boolean(
      inheritedOptional ||
      entry.optional ||
      Object.hasOwn(rootOptionalDeps, pkgName),
    );
    const osList = entry.os || diskPkg?.os || null;
    const cpuList = entry.cpu || diskPkg?.cpu || null;
    const isPlatformSpecific = Boolean(
      (osList && osList.length > 0) || (cpuList && cpuList.length > 0),
    );

    const classification = isPlatformSpecific
      ? 'platform-specific'
      : isOptional
        ? 'optional'
        : 'external-runtime';

    const license = extractLicenseString(diskPkg, entry);
    const licenseFiles = collectLicenseFiles(pkgDir);
    const copyrightNotices = licenseFiles.flatMap((lf) =>
      extractCopyrightLines(lf.content),
    );
    const aliasSet = declaredAliases.get(realName);
    const purl = buildPurl(realName, version, 'npm');

    const childPurls = [];
    const childMaps = [
      {
        deps: diskPkg?.dependencies || entry.dependencies || {},
        opt: isOptional,
      },
      {
        deps: diskPkg?.optionalDependencies || entry.optionalDependencies || {},
        opt: true,
      },
    ];
    for (const { deps, opt } of childMaps) {
      for (const childName of Object.keys(deps)) {
        const childPurl = walkExternal(
          childName,
          lockKey,
          opt,
          `${realName}@${version}`,
          visited,
        );
        if (
          childPurl &&
          childPurl !== purl &&
          !childPurls.includes(childPurl)
        ) {
          childPurls.push(childPurl);
        }
      }
    }

    const comp = upsertComponent(componentsMap, {
      name: realName,
      version,
      ecosystem: 'npm',
      purl,
      key: componentKey(realName, version, 'npm'),
      lockKey,
      license,
      homepage: diskPkg?.homepage || null,
      repository: normalizeRepoUrl(diskPkg?.repository),
      integrity: entry.integrity || null,
      resolved: entry.resolved || null,
      os: osList,
      cpu: cpuList,
      classification,
      classifications: [classification],
      bundled: false,
      direct: parentLockKey === '',
      optional: isOptional,
      platformSpecific: isPlatformSpecific,
      asset: false,
      aliases: aliasSet ? [...aliasSet].sort() : [],
      sources: [sourceLabel],
      dependsOn: childPurls,
      licenseFiles,
      copyrightNotices,
    });
    if (parentLockKey === '') {
      resolvedExternalPurls.add(comp.purl);
    }
    return comp.purl;
  };

  const visitedExternals = new Set();
  const rootExternalNames = [
    ...new Set([...externalSet, ...Object.keys(rootOptionalDeps)]),
  ].sort();

  for (const name of rootExternalNames) {
    const isOpt = Object.hasOwn(rootOptionalDeps, name);
    walkExternal(name, '', isOpt, 'esbuild-external', visitedExternals);
  }

  // Record root dependencies that are ALREADY bundled (key root-cause insight!)
  const bundledRootDeclarations = [];
  for (const [depName, spec] of Object.entries(rootDeps)) {
    if (externalSet.has(depName)) continue;
    const alias = parseNpmAlias(spec);
    const realName = alias ? alias.name : depName;
    const matching = [...componentsMap.values()].filter(
      (c) => c.ecosystem === 'npm' && c.name === realName && c.bundled,
    );
    if (matching.length > 0) {
      bundledRootDeclarations.push({
        declaredName: depName,
        specifier: spec,
        resolvedName: realName,
        resolvedVersions: matching.map((m) => m.version).sort(),
      });
    }
  }

  // 3. Parse embedded component notices (`chrome-devtools-mcp/third_party/`)
  const browserMcpThirdPartyDir =
    options.browserMcpThirdPartyDir ||
    path.join(bundleDir, 'bundled', 'third_party');
  const browserMcpBuildExternals = readJsonIfExists(
    options.browserMcpBuildExternalsPath ||
      path.join(rootDir, 'packages/core/dist/bundled/build-externals.json'),
  );

  const browserMcpComp = [...componentsMap.values()].find(
    (c) => c.name === 'chrome-devtools-mcp',
  );
  const bundledPackagesJson = readJsonIfExists(
    path.join(browserMcpThirdPartyDir, 'bundled-packages.json'),
  );
  const noticesPath = path.join(browserMcpThirdPartyDir, 'THIRD_PARTY_NOTICES');
  const parsedNotices = fs.existsSync(noticesPath)
    ? parseThirdPartyNoticesFile(fs.readFileSync(noticesPath, 'utf8'))
    : [];

  const embeddedPurls = new Set();
  const noticesByName = new Map();
  let embeddedMissingMetaCount = 0;
  for (const notice of parsedNotices) {
    if (!notice.name) continue;
    let version = notice.version;
    if (
      (!version || version === 'unknown') &&
      bundledPackagesJson &&
      typeof bundledPackagesJson === 'object' &&
      Object.hasOwn(bundledPackagesJson, notice.name)
    ) {
      version = String(bundledPackagesJson[notice.name]).replace(
        /^[\^~>=<]+/,
        '',
      );
    }
    const purl = buildPurl(notice.name, version, 'npm');
    const sources = ['chrome-devtools-mcp/third_party/THIRD_PARTY_NOTICES'];
    if (version !== notice.version) {
      sources.push('chrome-devtools-mcp/third_party/bundled-packages.json');
    }
    if (version === 'unknown' || notice.license === 'UNKNOWN') {
      embeddedMissingMetaCount++;
    }
    const entry = {
      name: notice.name,
      version,
      ecosystem: 'npm',
      purl,
      key: componentKey(notice.name, version, 'npm'),
      lockKey: null,
      license: notice.license || 'UNKNOWN',
      homepage: notice.url || null,
      repository: normalizeRepoUrl(notice.url),
      integrity: null,
      resolved: null,
      os: null,
      cpu: null,
      classification: 'embedded-component',
      classifications: ['embedded-component'],
      bundled: true,
      direct: false,
      optional: false,
      platformSpecific: false,
      asset: false,
      aliases: [],
      sources,
      dependsOn: [],
      licenseFiles: [],
      copyrightNotices: extractCopyrightLines(notice.noticeText || ''),
      noticeReference: 'bundle/bundled/third_party/THIRD_PARTY_NOTICES',
    };
    const merged = upsertComponent(componentsMap, entry);
    embeddedPurls.add(merged.purl);
    if (!noticesByName.has(notice.name)) noticesByName.set(notice.name, []);
    noticesByName.get(notice.name).push(merged);
  }
  if (embeddedMissingMetaCount > 0) {
    limitations.push({
      category: 'embedded-incomplete-upstream-notices',
      message: `${embeddedMissingMetaCount} embedded notice block(s) in chrome-devtools-mcp/third_party/THIRD_PARTY_NOTICES omit Version or License headers upstream; verbatim license texts are preserved in bundle/bundled/third_party/THIRD_PARTY_NOTICES.`,
    });
  }

  // Cross-check bundled-packages.json entries not already present in THIRD_PARTY_NOTICES
  if (bundledPackagesJson && typeof bundledPackagesJson === 'object') {
    for (const [name, rawVer] of Object.entries(bundledPackagesJson)) {
      const version = String(rawVer).replace(/^[\^~>=<]+/, '');
      if (noticesByName.has(name)) continue;
      const purl = buildPurl(name, version, 'npm');
      const merged = upsertComponent(componentsMap, {
        name,
        version,
        ecosystem: 'npm',
        purl,
        key: componentKey(name, version, 'npm'),
        lockKey: null,
        license: 'UNKNOWN',
        homepage: null,
        repository: null,
        integrity: null,
        resolved: null,
        os: null,
        cpu: null,
        classification: 'embedded-component',
        classifications: ['embedded-component'],
        bundled: true,
        direct: false,
        optional: false,
        platformSpecific: false,
        asset: false,
        aliases: [],
        sources: ['chrome-devtools-mcp/third_party/bundled-packages.json'],
        dependsOn: [],
        licenseFiles: [],
        copyrightNotices: [],
        noticeReference: 'bundle/bundled/third_party/THIRD_PARTY_NOTICES',
      });
      embeddedPurls.add(merged.purl);
      limitations.push({
        category: 'embedded-metadata-gap',
        message: `Embedded package "${name}@${version}" appears in bundled-packages.json without a matching THIRD_PARTY_NOTICES entry; license metadata is unavailable from upstream notice file.`,
      });
    }
  }

  if (browserMcpComp) {
    for (const purl of embeddedPurls) {
      if (
        purl !== browserMcpComp.purl &&
        !browserMcpComp.dependsOn.includes(purl)
      ) {
        browserMcpComp.dependsOn.push(purl);
      }
    }
  }

  if (browserMcpBuildExternals) {
    if (browserMcpBuildExternals.excludedThirdPartyFiles?.length) {
      limitations.push({
        category: 'embedded-excluded-files',
        message: `Excluded from bundle/bundled/third_party/ during build: ${browserMcpBuildExternals.excludedThirdPartyFiles.join(', ')}. Some upstream THIRD_PARTY_NOTICES entries (e.g., lighthouse / devtools trace engine) may therefore list code that is not actually shipped.`,
      });
    }
    if (browserMcpBuildExternals.excludedTools?.length) {
      limitations.push({
        category: 'embedded-excluded-tools',
        message: `Excluded chrome-devtools-mcp tool modules stubbed to empty modules: ${browserMcpBuildExternals.excludedTools.join(', ')}.`,
      });
    }
  }

  // 4. Inspect shipped static third-party font assets (`bundle/fonts/`)
  const fontsDir = options.fontsDir || path.join(bundleDir, 'fonts');
  const fontAsset = inspectBundledFontAsset(fontsDir);
  if (fontAsset) {
    upsertComponent(componentsMap, fontAsset);
  }

  // 5. Document unexpected external import probes (e.g. ws optional peer deps, ts source-map-support, puppeteer-core BiDi)
  const sortedProbes = [...externalImportProbes.entries()].sort((a, b) =>
    a[0].localeCompare(b[0]),
  );
  const probeSummary = [];
  for (const [specifier, importers] of sortedProbes) {
    if (externalSet.has(specifier)) continue;
    probeSummary.push({
      specifier,
      importers: [...importers].sort(),
    });
  }
  if (probeSummary.length > 0) {
    limitations.push({
      category: 'unshipped-external-probes',
      message: `Bundled code contains ${probeSummary.length} external/optional import specifier(s) not shipped in the npm tarball (typically optional try/catch probes or excluded browser paths): ${probeSummary.map((p) => p.specifier).join(', ')}.`,
    });
  }

  limitations.push({
    category: 'npm-vs-sea-binaries',
    message:
      'SEA/OS-native installer builds embed additional platform binaries (ripgrep v13.0.0-10 MIT/Unlicense and Lightpanda v1.0.7 AGPL-3.0). Those binaries are not included in the npm package tarball and are therefore excluded from the npm release SBOM.',
  });

  // 6. Classify remaining lockfile packages as development-only
  const devOnlyComponents = [];
  for (const [lockKey, entry] of Object.entries(lockPackages)) {
    if (!lockKey || !lockKey.includes('node_modules')) continue;
    if (entry.link) continue;
    if (claimedLockKeys.has(lockKey)) continue;
    const name = entry.name || inferNameFromLockKey(lockKey);
    if (workspaceNames.has(name)) continue;
    const version = entry.version || 'unknown';
    devOnlyComponents.push({
      name,
      version,
      ecosystem: 'npm',
      purl: buildPurl(name, version, 'npm'),
      license: entry.license || 'UNKNOWN',
      classification: 'development-only',
      lockKey,
    });
  }
  devOnlyComponents.sort((a, b) => a.purl.localeCompare(b.purl));

  // 7. Sort shipped components deterministically
  const shippedComponents = [...componentsMap.values()]
    .map((comp) => ({
      ...comp,
      dependsOn: [...comp.dependsOn].sort(),
      classifications: [...comp.classifications].sort(),
      sources: [...comp.sources].sort(),
      aliases: [...comp.aliases].sort(),
      copyrightNotices: [...comp.copyrightNotices].sort(),
    }))
    .sort((a, b) => a.purl.localeCompare(b.purl));

  // Deduplicate counts by primary classification
  const counts = {
    bundled: 0,
    'external-runtime': 0,
    optional: 0,
    'platform-specific': 0,
    'embedded-component': 0,
    'development-only': devOnlyComponents.length,
    totalShipped: shippedComponents.length,
  };
  for (const comp of shippedComponents) {
    if (VALID_CLASSIFICATIONS.has(comp.classification)) {
      counts[comp.classification]++;
    }
  }

  return {
    schemaVersion: 1,
    project: {
      name: rootPkg.name,
      version: rootPkg.version,
      license: rootPkg.license || 'MIT',
      author:
        typeof rootPkg.author === 'string'
          ? rootPkg.author
          : rootPkg.author?.name || 'Eshan Roy',
      repository: normalizeRepoUrl(rootPkg.repository),
      homepage: rootPkg.homepage || null,
      bugsUrl: rootPkg.bugs?.url || null,
      engines: rootPkg.engines || null,
      purl: buildPurl(rootPkg.name, rootPkg.version, 'npm'),
    },
    counts,
    bundledRootDeclarations,
    externalRuntimePackages: shippedComponents
      .filter((c) => c.classification === 'external-runtime')
      .map((c) => ({ name: c.name, version: c.version, purl: c.purl })),
    optionalExternalPackages: shippedComponents
      .filter(
        (c) =>
          (c.classification === 'optional' ||
            c.classification === 'platform-specific') &&
          c.direct,
      )
      .map((c) => ({ name: c.name, version: c.version, purl: c.purl })),
    bundleStats,
    externalImportProbes: probeSummary,
    limitations,
    components: shippedComponents,
    ...(options.includeDevDependencies !== false
      ? { developmentOnly: devOnlyComponents }
      : {}),
  };
}

/**
 * Formats a deterministic RFC 4122-compatible UUID string derived from SHA-256.
 * @param {string} seed
 * @returns {string}
 */
export function deterministicUuid(seed) {
  const hash = createHash('sha256').update(seed).digest();
  hash[6] = (hash[6] & 0x0f) | 0x50; // version 5
  hash[8] = (hash[8] & 0x3f) | 0x80; // RFC 4122 variant
  const hex = hash.toString('hex');
  return `urn:uuid:${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Builds a CycloneDX 1.6 JSON SBOM from the generated inventory.
 * Excludes all development-only components.
 *
 * @param {object} inventory
 * @param {object} [options]
 * @param {Set<string>} [options.spdxIds]
 * @param {string | null} [options.timestamp] ISO timestamp (e.g. from SOURCE_DATE_EPOCH); omitted for strict determinism when null
 * @returns {object}
 */
export function buildCycloneDxSbom(inventory, options = {}) {
  const spdxIds = options.spdxIds || new Set();
  const rootBomRef = inventory.project.purl;

  const components = [];
  const validRefs = new Set([rootBomRef]);
  const directRefs = new Set();
  const depMap = new Map();

  for (const comp of inventory.components) {
    if (comp.classification === 'development-only') continue;
    const bomRef = comp.purl;
    if (validRefs.has(bomRef)) continue;
    validRefs.add(bomRef);

    const externalReferences = [];
    if (comp.homepage && /^https?:\/\//i.test(comp.homepage)) {
      externalReferences.push({ type: 'website', url: comp.homepage });
    }
    if (comp.repository && /^https?:\/\//i.test(comp.repository)) {
      externalReferences.push({ type: 'vcs', url: comp.repository });
    }

    const properties = [
      { name: 'm31a:classification', value: comp.classification },
      { name: 'm31a:bundled', value: String(Boolean(comp.bundled)) },
      { name: 'm31a:direct', value: String(Boolean(comp.direct)) },
      { name: 'm31a:optional', value: String(Boolean(comp.optional)) },
      {
        name: 'm31a:platform-specific',
        value: String(Boolean(comp.platformSpecific)),
      },
    ];
    if (comp.classifications?.length > 1) {
      properties.push({
        name: 'm31a:all-classifications',
        value: comp.classifications.join(','),
      });
    }
    if (comp.sources?.length) {
      properties.push({
        name: 'm31a:sources',
        value: comp.sources.join(','),
      });
    }
    if (comp.aliases?.length) {
      properties.push({
        name: 'm31a:aliases',
        value: comp.aliases.join(','),
      });
    }
    if (comp.os?.length) {
      properties.push({ name: 'm31a:os', value: comp.os.join(',') });
    }
    if (comp.cpu?.length) {
      properties.push({ name: 'm31a:cpu', value: comp.cpu.join(',') });
    }
    if (comp.asset) {
      properties.push({ name: 'm31a:asset', value: 'true' });
    }
    if (comp.noticeReference) {
      properties.push({
        name: 'm31a:notice-reference',
        value: comp.noticeReference,
      });
    }

    const hashes = parseIntegrityToHashes(comp.integrity);
    const licenses = toCycloneDxLicenses(comp.license, spdxIds);

    const cdxComp = {
      type: comp.asset ? 'data' : 'library',
      'bom-ref': bomRef,
      name: comp.name,
      version: comp.version,
      scope: comp.optional ? 'optional' : 'required',
      purl: comp.purl,
      ...(licenses.length > 0 ? { licenses } : {}),
      ...(hashes.length > 0 ? { hashes } : {}),
      ...(externalReferences.length > 0 ? { externalReferences } : {}),
      properties,
    };

    components.push(cdxComp);
    if (comp.direct) directRefs.add(bomRef);
    depMap.set(bomRef, comp.dependsOn || []);
  }

  // Sort components deterministically by bom-ref
  components.sort((a, b) => a['bom-ref'].localeCompare(b['bom-ref']));

  const dependencies = [
    {
      ref: rootBomRef,
      dependsOn: [...directRefs].filter((r) => validRefs.has(r)).sort(),
    },
  ];
  for (const comp of components) {
    const ref = comp['bom-ref'];
    const deps = (depMap.get(ref) || [])
      .filter((d) => d !== ref && validRefs.has(d))
      .sort();
    dependencies.push({
      ref,
      ...(deps.length > 0 ? { dependsOn: [...new Set(deps)] } : {}),
    });
  }

  const rootExtRefs = [];
  if (inventory.project.repository) {
    rootExtRefs.push({ type: 'vcs', url: inventory.project.repository });
  }
  if (inventory.project.homepage) {
    rootExtRefs.push({ type: 'website', url: inventory.project.homepage });
  }
  if (inventory.project.bugsUrl) {
    rootExtRefs.push({
      type: 'issue-tracker',
      url: inventory.project.bugsUrl,
    });
  }

  const metadataProperties = [
    { name: 'm31a:distribution', value: 'npm' },
    {
      name: 'm31a:bundling-architecture',
      value: 'esbuild-bundled-cli-with-optional-native-externals',
    },
  ];
  for (const lim of inventory.limitations || []) {
    metadataProperties.push({
      name: `m31a:limitation:${lim.category}`,
      value: lim.message,
    });
  }

  const body = {
    $schema: 'http://cyclonedx.org/schema/bom-1.6.schema.json',
    bomFormat: 'CycloneDX',
    specVersion: '1.6',
    version: 1,
    metadata: {
      ...(options.timestamp ? { timestamp: options.timestamp } : {}),
      tools: {
        components: [
          {
            type: 'application',
            name: 'm31a-dependency-transparency',
            version: '1.0.0',
          },
        ],
      },
      component: {
        type: 'application',
        'bom-ref': rootBomRef,
        name: inventory.project.name,
        version: inventory.project.version,
        purl: rootBomRef,
        supplier: {
          name: inventory.project.author,
          ...(inventory.project.homepage
            ? { url: [inventory.project.homepage] }
            : {}),
        },
        licenses: toCycloneDxLicenses(inventory.project.license, spdxIds),
        ...(rootExtRefs.length > 0 ? { externalReferences: rootExtRefs } : {}),
      },
      properties: metadataProperties,
    },
    components,
    dependencies,
  };

  const serialNumber = deterministicUuid(JSON.stringify(body));
  return {
    $schema: body.$schema,
    bomFormat: body.bomFormat,
    specVersion: body.specVersion,
    serialNumber,
    version: body.version,
    metadata: body.metadata,
    components: body.components,
    dependencies: body.dependencies,
  };
}

/**
 * Escapes pipe characters for Markdown table cells.
 * @param {string} value
 * @returns {string}
 */
function mdCell(value) {
  return String(value ?? '—')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' ');
}

/**
 * Formats a repository/homepage link for Markdown.
 * @param {any} comp
 * @returns {string}
 */
function formatLink(comp) {
  const url = comp.repository || comp.homepage;
  if (!url || !/^https?:\/\//i.test(url)) return '—';
  return `[link](${url})`;
}

/**
 * Generates human-readable `THIRD_PARTY_NOTICES.md` with grouped inventory
 * tables and deduplicated license/copyright texts.
 * @param {object} inventory
 * @returns {string}
 */
export function buildThirdPartyNoticesMarkdown(inventory) {
  const { project, counts, components, limitations, bundledRootDeclarations } =
    inventory;
  const lines = [];

  lines.push(`# Third-Party Notices for ${project.name} (${project.version})`);
  lines.push('');
  lines.push(
    '> This file is generated automatically during the M31A release build from actual esbuild metafiles, `package-lock.json`, external import declarations, embedded component notices, and shipped static assets. Do not edit manually.',
  );
  lines.push('');
  lines.push('## Why npm Shows Fewer Dependencies');
  lines.push('');
  lines.push(
    'M31A uses **esbuild** to bundle its workspace packages and JavaScript runtime dependencies into self-contained files under `bundle/`. Because npm only reports dependencies that remain external and must be installed separately in `package.json`, the dependency counter on npmjs.com does **not** represent M31A’s full third-party software footprint.',
  );
  lines.push('');
  if (bundledRootDeclarations?.length) {
    lines.push(
      `Notably, root declarations such as ${bundledRootDeclarations.map((d) => `\`${d.declaredName}\` (\`${d.specifier}\`)`).join(', ')} are compiled directly into M31A’s bundles at build time and do not require separate runtime installation from npm.`,
    );
    lines.push('');
  }
  lines.push(
    'Machine-readable SBOM (CycloneDX 1.6 JSON): [`sbom/cyclonedx.json`](./sbom/cyclonedx.json)',
  );
  lines.push('');
  lines.push('## Dependency Summary');
  lines.push('');
  lines.push(
    '| Classification | Count | Installed Separately? | Description |',
  );
  lines.push('| --- | ---: | --- | --- |');
  lines.push(
    `| External runtime | ${counts['external-runtime']} | Yes | Required separately at runtime |`,
  );
  lines.push(
    `| Optional | ${counts.optional} | Optional | Optional runtime integrations and their transitive deps |`,
  );
  lines.push(
    `| Platform-specific | ${counts['platform-specific']} | Optional (OS/CPU) | Native or OS/CPU-specific optional packages |`,
  );
  lines.push(
    `| Bundled | ${counts.bundled} | No (bundled) | Third-party code compiled into \`bundle/\` (CLI, Ink worker, DevTools client) |`,
  );
  lines.push(
    `| Embedded component | ${counts['embedded-component']} | No (embedded) | \`chrome-devtools-mcp\`, its upstream notices, and bundled static font assets |`,
  );
  lines.push(
    `| **Total shipped** | **${counts.totalShipped}** | — | Unique third-party components in the npm distribution |`,
  );
  lines.push(
    `| Development-only (excluded) | ${counts['development-only']} | No | Build/test/lint dependencies excluded from the release SBOM |`,
  );
  lines.push('');

  const groups = [
    {
      title: 'External Runtime Dependencies',
      filter: (c) => c.classification === 'external-runtime',
      extraCols: false,
      note: 'Packages that remain external in `package.json` `dependencies` and are installed by npm.',
    },
    {
      title: 'Optional Runtime Dependencies',
      filter: (c) => c.classification === 'optional',
      extraCols: false,
      note: 'Optional native or runtime integrations declared under `optionalDependencies` and their non-platform transitive dependencies.',
    },
    {
      title: 'Platform-Specific Dependencies',
      filter: (c) => c.classification === 'platform-specific',
      extraCols: true,
      note: 'Optional packages restricted to specific operating systems and CPU architectures.',
    },
    {
      title: 'Bundled JavaScript Dependencies',
      filter: (c) => c.classification === 'bundled',
      extraCols: false,
      note: 'Third-party code compiled directly into M31A’s distributable JavaScript (`bundle/m31a.js`, split chunks, `bundle/worker/worker-entry.js`, and the embedded DevTools client).',
    },
    {
      title: 'Embedded Components & Static Third-Party Assets',
      filter: (c) => c.classification === 'embedded-component',
      extraCols: false,
      note: 'Dependencies embedded inside separately bundled components (`bundle/bundled/chrome-devtools-mcp.mjs` and its upstream `THIRD_PARTY_NOTICES`) plus copied third-party font assets (`bundle/fonts/`).',
    },
  ];

  for (const group of groups) {
    const items = components.filter(group.filter);
    lines.push(`## ${group.title} (${items.length})`);
    lines.push('');
    lines.push(group.note);
    lines.push('');
    if (items.length === 0) {
      lines.push('_None._');
      lines.push('');
      continue;
    }
    if (group.extraCols) {
      lines.push(
        '| Package | Version | License | OS / CPU | Direct? | Delivery | Repository / Homepage |',
      );
      lines.push('| --- | --- | --- | --- | --- | --- | --- |');
      for (const c of items) {
        const target = [
          c.os?.join(',') || 'any',
          c.cpu?.join(',') || 'any',
        ].join(' / ');
        lines.push(
          `| \`${mdCell(c.name)}\` | \`${mdCell(c.version)}\` | ${mdCell(c.license)} | ${mdCell(target)} | ${c.direct ? 'Direct' : 'Transitive'} | ${c.bundled ? 'Bundled' : 'External install'} | ${formatLink(c)} |`,
        );
      }
    } else {
      lines.push(
        '| Package | Version | License | Direct? | Delivery | Repository / Homepage |',
      );
      lines.push('| --- | --- | --- | --- | --- | --- |');
      for (const c of items) {
        const delivery = c.asset
          ? 'Bundled asset'
          : c.bundled
            ? 'Bundled'
            : 'External install';
        const aliasSuffix = c.aliases?.length
          ? ` (alias: ${c.aliases.map((a) => `\`${a}\``).join(', ')})`
          : '';
        lines.push(
          `| \`${mdCell(c.name)}\`${aliasSuffix} | \`${mdCell(c.version)}\` | ${mdCell(c.license)} | ${c.direct ? 'Direct' : 'Transitive'} | ${delivery} | ${formatLink(c)} |`,
        );
      }
    }
    lines.push('');
  }

  lines.push('## Provenance & Known Limitations');
  lines.push('');
  for (const lim of limitations || []) {
    lines.push(`- **${lim.category}**: ${lim.message}`);
  }
  lines.push('');

  lines.push('## Additional Upstream Notice Files Included in Distribution');
  lines.push('');
  lines.push(
    '- **Chrome DevTools MCP embedded third-party notices:** [`bundle/bundled/third_party/THIRD_PARTY_NOTICES`](./bundle/bundled/third_party/THIRD_PARTY_NOTICES)',
  );
  lines.push(
    '- **Cascadia Mono NF font license (SIL OFL 1.1):** [`bundle/fonts/LICENSE-OFL.txt`](./bundle/fonts/LICENSE-OFL.txt)',
  );
  lines.push('');

  // Full deduplicated license & notice texts from installed npm packages + font OFL
  lines.push('## License and Copyright Notices');
  lines.push('');
  lines.push(
    'Unique license and notice texts collected from the shipped packages (grouped by identical text SHA-256 to avoid unnecessary duplication):',
  );
  lines.push('');

  /** @type {Map<string, { content: string, filename: string, packages: string[] }>} */
  const licenseGroups = new Map();
  for (const comp of components) {
    if (!comp.licenseFiles?.length) continue;
    for (const lf of comp.licenseFiles) {
      if (!licenseGroups.has(lf.sha256)) {
        licenseGroups.set(lf.sha256, {
          content: lf.content,
          filename: lf.filename,
          packages: [],
        });
      }
      const label = `${comp.name}@${comp.version}`;
      const group = licenseGroups.get(lf.sha256);
      if (!group.packages.includes(label)) {
        group.packages.push(label);
      }
    }
  }

  const sortedGroups = [...licenseGroups.entries()].sort((a, b) =>
    a[1].packages[0].localeCompare(b[1].packages[0]),
  );

  for (const [, group] of sortedGroups) {
    group.packages.sort();
    lines.push(`### ${group.packages.join(', ')}`);
    lines.push('');
    lines.push(`_Source file: \`${group.filename}\`_`);
    lines.push('');
    // Use 4-backtick fence if content itself contains triple backticks
    const fence = group.content.includes('```') ? '````' : '```';
    lines.push(`${fence}text`);
    lines.push(group.content);
    lines.push(fence);
    lines.push('');
  }

  return lines.join('\n').trimEnd() + '\n';
}

/**
 * Resolves a reproducible timestamp from `SOURCE_DATE_EPOCH` if set.
 * @returns {string | null}
 */
export function resolveReproducibleTimestamp() {
  const epoch = process.env.SOURCE_DATE_EPOCH;
  if (!epoch || !/^\d+$/.test(epoch)) return null;
  const date = new Date(Number(epoch) * 1000);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
