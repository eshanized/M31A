import fs from 'node:fs/promises';
import path from 'node:path';
import * as prettier from 'prettier';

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
  const outputPath = path.join('.temp-prettier-output', file);
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, formatted, 'utf8');
}
