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

import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, cpSync } from 'node:fs';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { glob } from 'glob';
import { copyDocsToTarget } from './utils/docus-docs.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');
const bundleDir = join(root, 'bundle');

// Create the bundle directory if it doesn't exist
if (!existsSync(bundleDir)) {
  mkdirSync(bundleDir);
}

// 1. Copy Sandbox definitions (.sb)
const sbFiles = glob.sync('packages/**/*.sb', { cwd: root });
for (const file of sbFiles) {
  copyFileSync(join(root, file), join(bundleDir, basename(file)));
}

// 2. Copy Policy definitions (.toml)
const policyDir = join(bundleDir, 'policies');
if (!existsSync(policyDir)) {
  mkdirSync(policyDir);
}

// Locate policy files specifically in the core package
const policyFiles = glob.sync('packages/core/src/policy/policies/*.toml', {
  cwd: root,
});

for (const file of policyFiles) {
  copyFileSync(join(root, file), join(policyDir, basename(file)));
}

console.log(`Copied ${policyFiles.length} policy files to bundle/policies/`);

// 3. Copy Documentation (docs/content/en/ or legacy docs/) into bundle/docs/
const docsDest = join(bundleDir, 'docs');
const copiedKind = copyDocsToTarget(root, docsDest);
if (copiedKind === 'docus') {
  console.log('Copied docs/content/en to bundle/docs/');
} else if (copiedKind === 'legacy') {
  console.log('Copied docs to bundle/docs/');
}

// 4. Copy Built-in Skills (packages/core/src/skills/builtin)
// Fail closed: silently omitting the first-party catalogue would ship a
// bundle with no project-aware skills (issue #192).
const builtinSkillsSrc = join(root, 'packages/core/src/skills/builtin');
const builtinSkillsDest = join(bundleDir, 'builtin');
if (!existsSync(builtinSkillsSrc)) {
  console.error(
    `Error: built-in skills not found at ${builtinSkillsSrc}.\n` +
      `Run this from a complete checkout (packages/core/src/skills/builtin is tracked in git).`,
  );
  process.exit(1);
}
cpSync(builtinSkillsSrc, builtinSkillsDest, {
  recursive: true,
  dereference: true,
});
console.log('Copied built-in skills to bundle/builtin/');

// 5. Copy bundled chrome-devtools-mcp
const bundleMcpSrc = join(root, 'packages/core/dist/bundled');
const bundleMcpDest = join(bundleDir, 'bundled');
if (!existsSync(bundleMcpSrc)) {
  console.error(
    `Error: chrome-devtools-mcp bundle not found at ${bundleMcpSrc}.\n` +
      `Run "npm run bundle:browser-mcp -w @m31a/core" first.`,
  );
  process.exit(1);
}
cpSync(bundleMcpSrc, bundleMcpDest, { recursive: true, dereference: true });
console.log('Copied bundled chrome-devtools-mcp to bundle/bundled/');

// 6. Copy the bundled terminal font (Cascadia Mono NF, OFL-1.1; see
// assets/fonts/cascadia-mono-nf/README.md). The fonts ship in bundle/fonts/
// for the npm package, are embedded into the SEA binary by
// scripts/build_binary.js, and are installed to system font directories by
// the Linux packages. Fail closed: silently omitting them reintroduces
// missing-glyph (tofu) rendering in Windows Terminal.
const bundledFontsSrc = join(root, 'assets/fonts/cascadia-mono-nf');
const bundledFontsDest = join(bundleDir, 'fonts');
if (!existsSync(bundledFontsSrc)) {
  console.error(
    `Error: bundled Cascadia Mono NF fonts not found at ${bundledFontsSrc}.\n` +
      `Run this from a complete checkout (assets/fonts/cascadia-mono-nf is tracked in git).`,
  );
  process.exit(1);
}
cpSync(bundledFontsSrc, bundledFontsDest, {
  recursive: true,
  dereference: true,
});
console.log('Copied Cascadia Mono NF fonts to bundle/fonts/');

// 7. Copy the native Windows sandbox helper (M31aSandbox.exe) and its C#
// source into the bundle root. The bundled WindowsSandboxManager resolves
// the helper next to the chunk file (bundle/M31aSandbox.exe) and can fall
// back to compiling the sibling .cs at runtime, so both must ship.
// Fail closed: a bundle without the helper has a broken windows-native
// sandbox that only fails on the user's first sandboxed command. The
// compile script cross-compiles via dotnet when csc.exe is unavailable
// (e.g. the Linux release job that builds the npm bundle) - issue #226.
const sandboxHelperSrc = join(
  root,
  'packages/core/dist/src/sandbox/windows/M31aSandbox.exe',
);
const sandboxHelperSourceSrc = join(
  root,
  'packages/core/src/sandbox/windows/M31aSandbox.cs',
);
if (!existsSync(sandboxHelperSrc)) {
  console.log(
    'Windows sandbox helper not found in core dist; compiling it now...',
  );
  try {
    execFileSync(
      process.execPath,
      [join(root, 'packages/core/scripts/compile-windows-sandbox.js')],
      { stdio: 'inherit', cwd: root },
    );
  } catch {
    // Fall through to the fail-closed check below with a clear message.
  }
}
const requireWindowsSandboxHelper =
  process.platform === 'win32' ||
  Boolean(process.env['CI']) ||
  process.env['M31A_REQUIRE_WINDOWS_SANDBOX_HELPER'] === '1';
if (!existsSync(sandboxHelperSrc) || !existsSync(sandboxHelperSourceSrc)) {
  if (requireWindowsSandboxHelper) {
    console.error(
      `Error: Windows sandbox helper not found (exe: ${sandboxHelperSrc}, source: ${sandboxHelperSourceSrc}).\n` +
        `Run "npm run build --workspace=@m31a/core" on Windows, or install the .NET SDK so the helper can be cross-compiled (issue #226).`,
    );
    process.exit(1);
  }
  console.warn(
    `Warning: Windows sandbox helper not found (exe: ${sandboxHelperSrc}). ` +
      `Skipping bundle copy on ${process.platform}; install the .NET SDK or set M31A_REQUIRE_WINDOWS_SANDBOX_HELPER=1 to require it (issue #226).`,
  );
  if (existsSync(sandboxHelperSourceSrc)) {
    copyFileSync(sandboxHelperSourceSrc, join(bundleDir, 'M31aSandbox.cs'));
    console.log(
      'Copied Windows sandbox helper source (M31aSandbox.cs) to bundle/',
    );
  }
} else {
  copyFileSync(sandboxHelperSrc, join(bundleDir, 'M31aSandbox.exe'));
  copyFileSync(sandboxHelperSourceSrc, join(bundleDir, 'M31aSandbox.cs'));
  console.log('Copied Windows sandbox helper (M31aSandbox.exe/.cs) to bundle/');
}

console.log('Assets copied to bundle/');
