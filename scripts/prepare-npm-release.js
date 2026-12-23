import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const sourceBundleDir = path.resolve(rootDir, 'bundle');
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

fs.rmSync(releaseDir, { recursive: true, force: true });
fs.mkdirSync(releaseDir, { recursive: true });

fs.cpSync(sourceBundleDir, path.join(releaseDir, 'bundle'), {
  recursive: true,
});
fs.rmSync(path.join(releaseDir, 'bundle/esbuild.json'), { force: true });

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

const rootPkg = readJson('package.json');
const optionalDependencies = { ...(rootPkg.optionalDependencies || {}) };
delete optionalDependencies['m31a-devtools'];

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
  files: ['bundle/', 'README.md', 'LICENSE'],
  // Runtime libraries are bundled into bundle/m31a.js by esbuild, but list
  // them as dependencies so the published registry metadata reflects what
  // ships (npm shows 0 dependencies when this field is omitted).
  dependencies: { ...(rootPkg.dependencies || {}) },
  devDependencies: { ...(rootPkg.devDependencies || {}) },
  optionalDependencies,
};

fs.writeFileSync(
  path.join(releaseDir, 'package.json'),
  JSON.stringify(publishPkg, null, 2) + '\n',
);

console.log(
  `Prepared unscoped npm package "${publishPkg.name}@${publishPkg.version}" in ${releaseDir}`,
);
