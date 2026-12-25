import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const sourceBundleDir = path.resolve(rootDir, 'bundle');
const transparencyDir = path.resolve(
  process.env.M31A_TRANSPARENCY_OUT_DIR ||
    path.join(rootDir, 'dist/transparency'),
);
const releaseDir = path.resolve(rootDir, 'dist/npm-release/m31a');

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(path.resolve(rootDir, filePath), 'utf-8'));
}

if (!fs.existsSync(sourceBundleDir)) {
  console.error(
    'Error: bundle/ directory not found at project root. Please run `npm run bundle` first.',
  );
  process.exit(1);
}

const noticesSrc = path.join(transparencyDir, 'THIRD_PARTY_NOTICES.md');
const sbomSrc = path.join(transparencyDir, 'sbom', 'cyclonedx.json');
const inventorySrc = path.join(transparencyDir, 'dependency-inventory.json');

for (const [label, filePath] of [
  ['THIRD_PARTY_NOTICES.md', noticesSrc],
  ['sbom/cyclonedx.json', sbomSrc],
  ['dependency-inventory.json', inventorySrc],
]) {
  if (!fs.existsSync(filePath)) {
    console.error(
      `Error: Missing required transparency artifact "${label}" at ${filePath}.\n` +
        'Run `npm run transparency:generate` (and `npm run transparency:validate`) before preparing the npm package.',
    );
    process.exit(1);
  }
}

fs.rmSync(releaseDir, { recursive: true, force: true });
fs.mkdirSync(releaseDir, { recursive: true });

fs.cpSync(sourceBundleDir, path.join(releaseDir, 'bundle'), {
  recursive: true,
});
// Strip build-time metadata and SEA-only vendor binaries so they never leak into the npm tarball.
for (const stalePath of [
  'bundle/esbuild.json',
  'bundle/esbuild-cli.meta.json',
  'bundle/esbuild-worker.meta.json',
  'bundle/esbuild-externals.json',
  'bundle/bundled/metafile.json',
  'bundle/bundled/build-externals.json',
  'bundle/vendor',
]) {
  fs.rmSync(path.join(releaseDir, stalePath), {
    recursive: true,
    force: true,
  });
}

const WEBSITE_BASE = 'https://eshanized.is-a.dev/M31A';
const GITHUB_BLOB_BASE = 'https://github.com/eshanized/M31A/blob/master';
const GITHUB_RAW_BASE =
  'https://raw.githubusercontent.com/eshanized/M31A/master';

/**
 * Rewrites repository-relative Markdown/HTML links so that `README.md` renders
 * cleanly with working images and docs links on npmjs.com.
 * @param {string} readmeText
 */
function transformReadmeForNpm(readmeText) {
  return (
    readmeText
      .replaceAll(
        'src="./assets/M31A_logo.svg',
        `src="${GITHUB_RAW_BASE}/assets/M31A_logo.svg`,
      )
      .replaceAll(
        'src="./assets/M31A_logo_light.svg',
        `src="${GITHUB_RAW_BASE}/assets/M31A_logo_light.svg`,
      )
      // npmjs always renders on a light background: keep only the light logo.
      .replace(/<img[^>]*#gh-dark-mode-only[^>]*>\n?/g, '')
      .replaceAll('#gh-light-mode-only', '')
      .replaceAll(
        'src="./.screenshots/',
        `src="${GITHUB_RAW_BASE}/.screenshots/`,
      )
      .replace(
        /\]\(\.\/docs\/content\/(en|bn|hi)\/([^)#\s]+)\.md(#[^)\s]+)?\)/g,
        (_match, locale, docPath, hash = '') => {
          const cleanPath = docPath
            .split('/')
            .map((segment) => segment.replace(/^\d+\./, ''))
            .join('/')
            .replace(/\/index$/, '');
          return `](${WEBSITE_BASE}/${locale}/${cleanPath}${hash})`;
        },
      )
      .replace(
        /\]\(\.\/(?:website|docs)\/docs\/([^)#\s]+)\.md(#[^)\s]+)?\)/g,
        (_match, docPath, hash = '') =>
          `](${WEBSITE_BASE}/en/${docPath}${hash})`,
      )
      .replace(
        /(href="|]\()\.\//g,
        (_match, prefix) => `${prefix}${GITHUB_BLOB_BASE}/`,
      )
  );
}

for (const file of ['README.md', 'LICENSE']) {
  const src = path.resolve(rootDir, file);
  if (fs.existsSync(src)) {
    if (file === 'README.md') {
      const content = fs.readFileSync(src, 'utf-8');
      fs.writeFileSync(
        path.join(releaseDir, file),
        transformReadmeForNpm(content),
      );
    } else {
      fs.copyFileSync(src, path.join(releaseDir, file));
    }
  }
}

// Copy generated transparency artifacts into the npm package root.
fs.copyFileSync(noticesSrc, path.join(releaseDir, 'THIRD_PARTY_NOTICES.md'));
fs.mkdirSync(path.join(releaseDir, 'sbom'), { recursive: true });
fs.copyFileSync(sbomSrc, path.join(releaseDir, 'sbom', 'cyclonedx.json'));

const rootPkg = readJson('package.json');
const inventory = readJson(inventorySrc);
const optionalDependencies = { ...(rootPkg.optionalDependencies || {}) };
delete optionalDependencies['m31a-devtools'];

// Only declare dependencies that genuinely require separate installation by npm.
// Bundled packages (including aliased `ink`) are compiled into bundle/ by esbuild
// and documented in THIRD_PARTY_NOTICES.md and sbom/cyclonedx.json instead.
const externalRuntimeDeps = {};
for (const ext of inventory.externalRuntimePackages || []) {
  if (rootPkg.dependencies?.[ext.name]) {
    externalRuntimeDeps[ext.name] = rootPkg.dependencies[ext.name];
  } else if (ext.version && ext.version !== 'unknown') {
    externalRuntimeDeps[ext.name] = ext.version;
  }
}

const publishPkg = {
  name: rootPkg.name || 'm31a',
  version: rootPkg.version,
  description:
    'M31A — open-source terminal AI coding agent powered by NVIDIA NIM, Groq, OpenRouter, TokenRouter, OrcaRouter, Cloudflare Workers AI, and MCP',
  keywords: [
    'ai',
    'cli',
    'coding-agent',
    'nvidia-nim',
    'groq',
    'openrouter',
    'tokenrouter',
    'orcarouter',
    'cloudflare-workers-ai',
    'mcp',
    'telegram',
    'impact-analysis',
    'm31a',
    'terminal',
  ],
  author: rootPkg.author,
  license: rootPkg.license,
  engines: rootPkg.engines,
  type: rootPkg.type,
  repository: rootPkg.repository,
  homepage: rootPkg.homepage,
  bugs: rootPkg.bugs,
  bin: {
    m31a: 'bundle/m31a.js',
  },
  ...(rootPkg.config ? { config: rootPkg.config } : {}),
  files: ['bundle/', 'README.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'sbom/'],
  dependencies: externalRuntimeDeps,
  optionalDependencies,
};

fs.writeFileSync(
  path.join(releaseDir, 'package.json'),
  JSON.stringify(publishPkg, null, 2) + '\n',
);

console.log(
  `Prepared unscoped npm package "${publishPkg.name}@${publishPkg.version}" in ${releaseDir}`,
);
