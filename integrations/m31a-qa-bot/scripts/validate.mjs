import { readdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dirs = [join(root, 'src'), join(root, 'api')];

function collectJs(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) collectJs(path, out);
    else if (path.endsWith('.js')) out.push(path);
  }
  return out;
}

const files = dirs.flatMap((d) => collectJs(d));
for (const file of files) {
  execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
}
console.log(`validate: ${files.length} files syntax OK`);
