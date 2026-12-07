import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(fileURLToPath(new URL('..', import.meta.url)));

function assert(cond, msg) {
  if (!cond) {
    throw new Error(msg);
  }
}

const srcDir = join(rootDir, 'src');
const files = readdirSync(srcDir)
  .filter((f) => f.endsWith('.js'))
  .map((f) => join(srcDir, f));
assert(files.length > 0, 'No source files found under src/');

for (const file of files) {
  execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
}

assert(existsSync(join(rootDir, 'Dockerfile')), 'Missing Dockerfile');
const envExamplePath = join(rootDir, '.env.example');
assert(existsSync(envExamplePath), 'Missing .env.example');
const envExample = readFileSync(envExamplePath, 'utf8');
assert(
  !/\b\d{5,}:(?!REPLACE_WITH_)[A-Za-z0-9_-]{20,}\b/.test(envExample),
  '.env.example must not contain a real Telegram bot token',
);

process.stdout.write(
  `Validated ${files.length} remote-cloud source file(s), Dockerfile, and .env.example.\n`,
);
