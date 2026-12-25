import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(import.meta.dirname, '../..');

function readRepoFile(...segments: string[]): string {
  return readFileSync(join(REPO_ROOT, ...segments), 'utf8');
}

/**
 * Issue #226: the Windows native sandbox helper (M31aSandbox.exe) must be
 * present at the exact path WindowsSandboxManager resolves in every
 * distribution - core dist, the npm bundle (bundle/M31aSandbox.exe), and
 * the SEA standalone binary (extracted to <runtimeDir>/M31aSandbox.exe).
 * These assertions pin the build/packaging wiring so a refactor cannot
 * silently drop the helper again; ci.yml's test_windows_sandbox job
 * additionally asserts the built artifacts exist and the bundled helper
 * launches.
 */
describe('Windows sandbox helper packaging (#226)', () => {
  it('ships the helper source and keeps build output untracked', () => {
    const source = join(
      REPO_ROOT,
      'packages/core/src/sandbox/windows/M31aSandbox.cs',
    );
    expect(existsSync(source)).toBe(true);
    expect(readRepoFile('.gitignore')).toContain(
      'packages/core/src/sandbox/windows/M31aSandbox.exe',
    );
    // Built-manager resolution contract the packaging must satisfy.
    const manager = readRepoFile(
      'packages/core/src/sandbox/windows/WindowsSandboxManager.ts',
    );
    expect(manager).toContain("HELPER_EXE = 'M31aSandbox.exe'");
    expect(manager).toContain('refusing to run unsandboxed');
  });

  it('has a canonical fail-hard compile script (csc on Windows, dotnet cross-compile)', () => {
    const compileScript = readRepoFile(
      'packages/core/scripts/compile-windows-sandbox.js',
    );
    expect(compileScript).toContain('compileWithCsc');
    expect(compileScript).toContain('compileWithDotnet');
    expect(compileScript).toContain("join(windowsDir, 'M31aSandbox.exe')");
    // Fail hard at package time instead of deferring to first sandboxed run.
    expect(compileScript).toContain('process.exit(1)');
  });

  it('compiles the helper during the Windows core build before copy_files', () => {
    const buildPackage = readRepoFile('scripts/build_package.js');
    expect(buildPackage).toContain('compile-windows-sandbox.js');
    expect(buildPackage).toContain("process.platform === 'win32'");
    expect(buildPackage.indexOf('compile-windows-sandbox.js')).toBeLessThan(
      buildPackage.indexOf("execSync('node ../../scripts/copy_files.js'"),
    );
  });

  it('copies helper exe and source into the bundle, failing closed if missing', () => {
    const copyAssets = readRepoFile('scripts/copy_bundle_assets.js');
    expect(copyAssets).toContain("join(bundleDir, 'M31aSandbox.exe')");
    expect(copyAssets).toContain("join(bundleDir, 'M31aSandbox.cs')");
    expect(copyAssets).toContain('compile-windows-sandbox.js');
    expect(copyAssets).toContain('process.exit(1)');
  });

  it('embeds the helper in the SEA binary at the runtime-resolved root path (win32 only)', () => {
    const buildBinary = readRepoFile('scripts/build_binary.js');
    expect(buildBinary).toContain("'sandbox-helper:M31aSandbox.exe'");
    expect(buildBinary).toContain("path: 'M31aSandbox.exe'");
    expect(buildBinary).toContain("process.platform === 'win32'");
  });

  it('asserts the packaged helper in the Windows CI job', () => {
    const ci = readRepoFile('.github/workflows/ci.yml');
    expect(ci).toContain(
      'Bundle CLI and verify Windows sandbox helper packaging',
    );
    expect(ci).toContain("Resolve-Path 'bundle\\M31aSandbox.exe'");
    expect(ci).toContain('Packaging assertion failed');
  });
});
