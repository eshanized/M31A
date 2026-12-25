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

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildCycloneDxSbom,
  buildDependencyInventory,
  buildThirdPartyNoticesMarkdown,
  loadSpdxLicenseIds,
  resolveReproducibleTimestamp,
} from './lib/dependency-transparency.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const outDir = path.resolve(
  process.env.M31A_TRANSPARENCY_OUT_DIR ||
    path.join(rootDir, 'dist', 'transparency'),
);
const sbomDir = path.join(outDir, 'sbom');
const spdxSchemaPath = path.join(
  rootDir,
  'schemas',
  'cyclonedx',
  'spdx.schema.json',
);

const bundleDir = path.join(rootDir, 'bundle');
if (!fs.existsSync(bundleDir)) {
  console.error(
    'Error: bundle/ directory not found. Run `npm run bundle` before generating transparency artifacts.',
  );
  process.exit(1);
}

for (const requiredMeta of [
  path.join(bundleDir, 'esbuild-cli.meta.json'),
  path.join(bundleDir, 'esbuild-worker.meta.json'),
  path.join(bundleDir, 'esbuild-externals.json'),
]) {
  if (!fs.existsSync(requiredMeta)) {
    console.error(
      `Error: Missing required bundler metadata: ${path.relative(rootDir, requiredMeta)}. Run \`npm run bundle\` first.`,
    );
    process.exit(1);
  }
}

const inventory = buildDependencyInventory({
  rootDir,
  bundleDir,
  includeDevDependencies: true,
});

const spdxIds = loadSpdxLicenseIds(spdxSchemaPath);
const timestamp = resolveReproducibleTimestamp();
const sbom = buildCycloneDxSbom(inventory, { spdxIds, timestamp });
const notices = buildThirdPartyNoticesMarkdown(inventory);

fs.mkdirSync(sbomDir, { recursive: true });

// Keep full inventory (without verbose license file bodies) for auditability.
const inventoryForDisk = {
  ...inventory,
  components: inventory.components.map((c) => {
    const { licenseFiles, ...rest } = c;
    return {
      ...rest,
      licenseFileCount: licenseFiles?.length || 0,
    };
  }),
};

fs.writeFileSync(
  path.join(outDir, 'dependency-inventory.json'),
  JSON.stringify(inventoryForDisk, null, 2) + '\n',
);
fs.writeFileSync(
  path.join(sbomDir, 'cyclonedx.json'),
  JSON.stringify(sbom, null, 2) + '\n',
);
fs.writeFileSync(path.join(outDir, 'THIRD_PARTY_NOTICES.md'), notices);

console.log(
  `Generated dependency transparency artifacts in ${path.relative(rootDir, outDir)}:`,
);
console.log(
  `  Shipped components: ${inventory.counts.totalShipped} ` +
    `(bundled=${inventory.counts.bundled}, ` +
    `external-runtime=${inventory.counts['external-runtime']}, ` +
    `optional=${inventory.counts.optional}, ` +
    `platform-specific=${inventory.counts['platform-specific']}, ` +
    `embedded=${inventory.counts['embedded-component']})`,
);
console.log(
  `  Development-only (excluded from SBOM): ${inventory.counts['development-only']}`,
);
console.log(`  SBOM components: ${sbom.components.length}`);
