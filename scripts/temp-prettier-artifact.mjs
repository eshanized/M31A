import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import * as prettier from 'prettier';

const run = promisify(execFile);
const files = [
  'packages/core/src/agents/team/semanticCoordination.test.ts',
  'packages/core/src/agents/team/team-tool.test.ts',
  'packages/core/src/impact/providers/jsonManifestProvider.ts',
  'packages/core/src/impact/providers/providers.test.ts',
  'packages/core/src/impact/providers/typescriptProvider.ts',
  'packages/core/src/impact/service.test.ts',
  'packages/core/src/impact/service.ts',
];

for (const file of files) {
  const source = await fs.readFile(file, 'utf8');
  const config = (await prettier.resolveConfig(file)) ?? {};
  const formatted = await prettier.format(source, {
    ...config,
    filepath: file,
  });
  await fs.writeFile(file, formatted, 'utf8');
}

await run('git', ['config', 'user.name', 'github-actions[bot]']);
await run('git', [
  'config',
  'user.email',
  '41898282+github-actions[bot]@users.noreply.github.com',
]);
await run('git', ['rm', '.github/workflows/temp-prettier-artifact.yml', 'scripts/temp-prettier-artifact.mjs']);
await run('git', ['add', ...files]);
await run('git', ['commit', '-m', 'style(impact): apply repository Prettier formatting']);
await run('git', ['push', 'origin', 'HEAD:fix/impact-correctness-phase-1']);
