import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(fileURLToPath(new URL('..', import.meta.url)));

function stripJsonc(raw) {
  return raw
    .replace(/\\"|"(?:\\"|[^"])*"|(\/\/.*|\/\*[\s\S]*?\*\/)/g, (m, g) =>
      g ? '' : m,
    )
    .replace(/,\s*([}\]])/g, '$1');
}

function collectJsFiles(dir) {
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectJsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      results.push(full);
    }
  }
  return results;
}

function assert(cond, msg) {
  if (!cond) {
    throw new Error(msg);
  }
}

const configPath = join(rootDir, 'tgcloud.jsonc');
assert(existsSync(configPath), 'Missing tgcloud.jsonc');
const tgConfig = JSON.parse(stripJsonc(readFileSync(configPath, 'utf8')));
assert(
  typeof tgConfig.handlers === 'string' &&
    existsSync(join(rootDir, tgConfig.handlers)),
  'tgcloud.jsonc "handlers" directory does not exist',
);
assert(
  typeof tgConfig.schema === 'string' &&
    existsSync(join(rootDir, tgConfig.schema)),
  'tgcloud.jsonc "schema" file does not exist',
);

const tgcloudDir = join(rootDir, 'tgcloud');
const jsFiles = collectJsFiles(tgcloudDir);
assert(jsFiles.length > 0, 'No .js files found under tgcloud/');

const importRe = /(?:^|\n)\s*import\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g;

for (const file of jsFiles) {
  if (file.endsWith(join('tgcloud', 'lib', 'config.js'))) {
    continue;
  }
  execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  const source = readFileSync(file, 'utf8');
  let match;
  while ((match = importRe.exec(source)) !== null) {
    const spec = match[1];
    const allowed =
      spec === 'sdk' ||
      spec === 'sdk/db' ||
      ((spec.startsWith('./') || spec.startsWith('../')) &&
        spec.endsWith('.js'));
    assert(
      allowed,
      `Disallowed import "${spec}" in ${file}: tgcloud V8 workers only permit "sdk", "sdk/db", and relative .js imports.`,
    );
  }
}

const exampleConfigPath = join(tgcloudDir, 'lib', 'config.example.js');
assert(existsSync(exampleConfigPath), 'Missing tgcloud/lib/config.example.js');
const exampleSrc = readFileSync(exampleConfigPath, 'utf8');
assert(
  exampleSrc.includes('REPLACE_WITH_GATEWAY_SECRET'),
  'config.example.js must retain placeholder secret',
);

process.stdout.write(
  `Validated ${jsFiles.length} tgcloud JS file(s) and tgcloud.jsonc.\n`,
);
