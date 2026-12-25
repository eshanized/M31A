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
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

// Use @m31a/core's AJV v8 paired with ajv-formats v3 for full draft-07 support.
const coreRequire = createRequire(
  path.join(rootDir, 'packages', 'core', 'package.json'),
);
const Ajv = coreRequire('ajv');
const addFormats = coreRequire('ajv-formats');

/**
 * Loads the official vendored CycloneDX 1.6 JSON Schema validator.
 * @param {string} [schemasDir]
 */
export function createCycloneDxValidator(
  schemasDir = path.join(rootDir, 'schemas', 'cyclonedx'),
) {
  const ajv = new Ajv({
    allErrors: true,
    strict: false,
    validateSchema: false,
  });
  addFormats(ajv);
  // Register RFC 3987 / RFC 6531 formats referenced by CycloneDX 1.6 schema.
  ajv.addFormat('iri-reference', {
    type: 'string',
    validate: (value) => {
      if (typeof value !== 'string' || !value.length) return false;
      if (/\s/.test(value)) return false;
      try {
        // Accepts both absolute IRIs and relative references.
        new URL(value, 'https://example.invalid/');
        return true;
      } catch {
        return false;
      }
    },
  });
  ajv.addFormat('idn-email', {
    type: 'string',
    validate: (value) =>
      typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value),
  });

  // Register referenced sub-schemas before main BOM schema.
  for (const name of ['jsf-0.82.schema.json', 'spdx.schema.json']) {
    const schemaPath = path.join(schemasDir, name);
    if (!fs.existsSync(schemaPath)) {
      throw new Error(`Missing required CycloneDX schema file: ${schemaPath}`);
    }
    const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));
    ajv.addSchema(schema, name);
  }

  const bomSchemaPath = path.join(schemasDir, 'bom-1.6.schema.json');
  if (!fs.existsSync(bomSchemaPath)) {
    throw new Error(`Missing CycloneDX BOM schema: ${bomSchemaPath}`);
  }
  const bomSchema = JSON.parse(fs.readFileSync(bomSchemaPath, 'utf8'));
  return ajv.compile(bomSchema);
}

/**
 * Validates a CycloneDX 1.6 SBOM object against schema and semantic invariants.
 * @param {any} sbom
 * @param {object} [options]
 * @param {string} [options.expectedVersion]
 * @param {string[]} [options.requiredOptionalNames]
 * @param {Set<string>} [options.workspaceNames]
 * @param {string} [options.noticesMarkdown]
 * @param {string} [options.schemasDir]
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validateCycloneDxSbom(sbom, options = {}) {
  const errors = [];
  const validate = createCycloneDxValidator(options.schemasDir);
  if (!validate(sbom)) {
    for (const err of validate.errors || []) {
      errors.push(
        `schema: ${err.instancePath || '/'} ${err.message} (${JSON.stringify(err.params)})`,
      );
    }
  }

  if (!sbom || typeof sbom !== 'object') {
    return { valid: false, errors: ['SBOM must be a JSON object'] };
  }

  if (sbom.bomFormat !== 'CycloneDX' || sbom.specVersion !== '1.6') {
    errors.push(
      `Expected CycloneDX 1.6, got ${sbom.bomFormat} ${sbom.specVersion}`,
    );
  }

  const rootRef = sbom.metadata?.component?.['bom-ref'];
  if (!rootRef) {
    errors.push('Missing metadata.component.bom-ref');
  }

  if (
    options.expectedVersion &&
    sbom.metadata?.component?.version !== options.expectedVersion
  ) {
    errors.push(
      `SBOM version "${sbom.metadata?.component?.version}" does not match expected "${options.expectedVersion}"`,
    );
  }

  const components = Array.isArray(sbom.components) ? sbom.components : [];
  const seenRefs = new Set(rootRef ? [rootRef] : []);
  const seenPurls = new Set();
  const componentByName = new Map();

  for (const comp of components) {
    const ref = comp['bom-ref'];
    if (!ref) {
      errors.push(`Component "${comp.name}" is missing bom-ref`);
    } else if (seenRefs.has(ref)) {
      errors.push(`Duplicate bom-ref: ${ref}`);
    } else {
      seenRefs.add(ref);
    }

    if (comp.purl) {
      if (seenPurls.has(comp.purl)) {
        errors.push(`Duplicate purl: ${comp.purl}`);
      }
      seenPurls.add(comp.purl);
    }

    if (options.workspaceNames?.has(comp.name)) {
      errors.push(
        `First-party workspace package leaked into SBOM: ${comp.name}`,
      );
    }

    const classificationProp = comp.properties?.find(
      (p) => p.name === 'm31a:classification',
    );
    if (classificationProp?.value === 'development-only') {
      errors.push(
        `Development-only component must not be in release SBOM: ${comp.name}@${comp.version}`,
      );
    }

    if (!componentByName.has(comp.name)) componentByName.set(comp.name, []);
    componentByName.get(comp.name).push(comp);
  }

  for (const reqName of options.requiredOptionalNames || []) {
    if (!componentByName.has(reqName)) {
      errors.push(
        `Required external/optional dependency missing from SBOM: ${reqName}`,
      );
    }
  }

  for (const dep of sbom.dependencies || []) {
    if (!seenRefs.has(dep.ref)) {
      errors.push(`dependencies[].ref does not exist: ${dep.ref}`);
    }
    for (const target of dep.dependsOn || []) {
      if (!seenRefs.has(target)) {
        errors.push(
          `dependencies[].dependsOn target does not exist: ${target} (from ${dep.ref})`,
        );
      }
    }
  }

  if (typeof options.noticesMarkdown === 'string') {
    if (!options.noticesMarkdown.trim()) {
      errors.push('THIRD_PARTY_NOTICES.md is empty');
    } else {
      for (const comp of components) {
        if (!options.noticesMarkdown.includes(comp.name)) {
          errors.push(
            `THIRD_PARTY_NOTICES.md is missing component name: ${comp.name}`,
          );
        }
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

function main() {
  const args = process.argv.slice(2);
  const sbomPath = path.resolve(
    args[0] ||
      path.join(rootDir, 'dist', 'transparency', 'sbom', 'cyclonedx.json'),
  );
  const noticesPath = path.resolve(
    args[1] ||
      path.join(rootDir, 'dist', 'transparency', 'THIRD_PARTY_NOTICES.md'),
  );

  if (!fs.existsSync(sbomPath)) {
    console.error(`Error: SBOM file not found at ${sbomPath}`);
    process.exit(1);
  }
  if (!fs.existsSync(noticesPath)) {
    console.error(`Error: Notices file not found at ${noticesPath}`);
    process.exit(1);
  }

  const rootPkg = JSON.parse(
    fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'),
  );
  const sbom = JSON.parse(fs.readFileSync(sbomPath, 'utf8'));
  const noticesMarkdown = fs.readFileSync(noticesPath, 'utf8');

  const workspaceNames = new Set([
    '@m31a/cli',
    '@m31a/core',
    '@m31a/devtools',
    '@m31a/genai',
    '@m31a/test-utils',
  ]);
  const requiredOptionalNames = Object.keys(rootPkg.optionalDependencies || {});

  const result = validateCycloneDxSbom(sbom, {
    expectedVersion: rootPkg.version,
    requiredOptionalNames,
    workspaceNames,
    noticesMarkdown,
  });

  if (!result.valid) {
    console.error(
      `SBOM validation failed with ${result.errors.length} error(s):`,
    );
    for (const err of result.errors.slice(0, 50)) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  console.log(
    `SBOM validation passed: ${path.relative(rootDir, sbomPath)} ` +
      `(CycloneDX ${sbom.specVersion}, ${sbom.components.length} components, verified against ${path.relative(rootDir, noticesPath)})`,
  );
}

const isDirectExecution =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectExecution) {
  main();
}
