import type { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BUNDLED_FONT_FILES,
  FONT_INSTALL_OPTOUT_ENV,
  WINDOWS_TERMINAL_FONT_HINT,
  ensureBundledFontInstalled,
  resolveBundledFontDir,
  type BundledFontDeps,
} from './bundledFont.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** Creates a fake bundled-fonts source dir with dummy .ttf payloads. */
function makeSourceFontsDir(): string {
  const dir = makeTempDir('m31a-fonts-src-');
  for (const font of BUNDLED_FONT_FILES) {
    writeFileSync(join(dir, font.fileName), `fake ${font.fileName}`);
  }
  return dir;
}

function makeLocalAppData(): string {
  return makeTempDir('m31a-localappdata-');
}

type SpawnMock = ReturnType<typeof vi.fn>;

function okSpawn(): SpawnMock {
  return vi.fn(() => ({ status: 0, stdout: '', stderr: '' }));
}

function baseDeps(overrides: Partial<BundledFontDeps> = {}): BundledFontDeps {
  return {
    platform: 'win32',
    interactive: true,
    env: { LOCALAPPDATA: makeLocalAppData(), WINDIR: 'C:\\Windows' },
    moduleDir: makeSourceFontsDir(),
    // resolveBundledFontDir checks <moduleDir>/fonts first; point moduleDir
    // at a dir whose `fonts` subdir is the fake source dir.
    ...overrides,
  };
}

/** Deps where the source fonts live at <moduleDir>/fonts (bundle layout). */
function depsWithBundleLayout(
  overrides: Partial<BundledFontDeps> = {},
): BundledFontDeps {
  const moduleDir = makeTempDir('m31a-module-');
  const fontsDir = join(moduleDir, 'fonts');
  mkdirSync(fontsDir, { recursive: true });
  for (const font of BUNDLED_FONT_FILES) {
    writeFileSync(join(fontsDir, font.fileName), `fake ${font.fileName}`);
  }
  return baseDeps({ moduleDir, ...overrides });
}

describe('bundledFont', () => {
  it('exports the Windows Terminal hint with font face and opt-out', () => {
    expect(WINDOWS_TERMINAL_FONT_HINT).toContain('Cascadia Mono NF');
    expect(WINDOWS_TERMINAL_FONT_HINT).toContain(FONT_INSTALL_OPTOUT_ENV);
    expect(WINDOWS_TERMINAL_FONT_HINT).toContain('settings.json');
  });

  it('resolves the bundled font dir from the module fonts/ layout', () => {
    const deps = depsWithBundleLayout();
    expect(resolveBundledFontDir(deps)).toBe(
      join(deps.moduleDir as string, 'fonts'),
    );
  });

  it('skips when not interactive', async () => {
    const spawn = okSpawn();
    const result = await ensureBundledFontInstalled(
      depsWithBundleLayout({
        interactive: false,
        spawnSync: spawn as unknown as typeof spawnSync,
      }),
    );
    expect(result).toEqual({ status: 'skipped', reason: 'not-interactive' });
    expect(spawn).not.toHaveBeenCalled();
  });

  it('skips on non-Windows platforms', async () => {
    const result = await ensureBundledFontInstalled(
      depsWithBundleLayout({ platform: 'linux' }),
    );
    expect(result).toEqual({ status: 'skipped', reason: 'not-windows' });
  });

  it('skips when the opt-out env var is set', async () => {
    const localAppData = makeLocalAppData();
    const result = await ensureBundledFontInstalled(
      depsWithBundleLayout({
        env: {
          LOCALAPPDATA: localAppData,
          [FONT_INSTALL_OPTOUT_ENV]: '1',
        },
      }),
    );
    expect(result).toEqual({ status: 'skipped', reason: 'opt-out' });
  });

  it('skips in CI environments', async () => {
    const result = await ensureBundledFontInstalled(
      depsWithBundleLayout({
        env: { LOCALAPPDATA: makeLocalAppData(), CI: 'true' },
      }),
    );
    expect(result).toEqual({ status: 'skipped', reason: 'ci-environment' });
  });

  it('skips when bundled fonts cannot be found', async () => {
    const emptyModuleDir = makeTempDir('m31a-no-fonts-');
    const result = await ensureBundledFontInstalled(
      baseDeps({
        moduleDir: emptyModuleDir,
        execPath: '/nonexistent/m31a.exe',
      }),
    );
    expect(result).toEqual({
      status: 'skipped',
      reason: 'bundled-fonts-not-found',
    });
  });

  it('installs faces per-user and registers them with reg.exe', async () => {
    const localAppData = makeLocalAppData();
    const spawn = okSpawn();
    const deps = depsWithBundleLayout({
      env: { LOCALAPPDATA: localAppData, WINDIR: 'C:\\Windows' },
      spawnSync: spawn as unknown as typeof spawnSync,
    });

    const result = await ensureBundledFontInstalled(deps);

    const userFontsDir = join(localAppData, 'Microsoft', 'Windows', 'Fonts');
    expect(result).toEqual({
      status: 'installed',
      fontDir: userFontsDir,
      sourceDir: join(deps.moduleDir as string, 'fonts'),
    });
    for (const font of BUNDLED_FONT_FILES) {
      expect(readFileSync(join(userFontsDir, font.fileName), 'utf8')).toBe(
        `fake ${font.fileName}`,
      );
    }
    expect(spawn).toHaveBeenCalledTimes(BUNDLED_FONT_FILES.length);
    const regCalls = spawn.mock.calls.map((call) => call[1] as string[]);
    for (const [index, font] of BUNDLED_FONT_FILES.entries()) {
      expect(regCalls[index]).toContain(
        'HKCU\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Fonts',
      );
      expect(regCalls[index]).toContain(font.registryName);
      expect(regCalls[index]).toContain(font.fileName);
    }
  });

  it('reports already-installed when per-user faces exist', async () => {
    const localAppData = makeLocalAppData();
    const userFontsDir = join(localAppData, 'Microsoft', 'Windows', 'Fonts');
    mkdirSync(userFontsDir, { recursive: true });
    for (const font of BUNDLED_FONT_FILES) {
      writeFileSync(join(userFontsDir, font.fileName), 'installed');
    }
    const spawn = okSpawn();

    const result = await ensureBundledFontInstalled(
      depsWithBundleLayout({
        env: { LOCALAPPDATA: localAppData },
        spawnSync: spawn as unknown as typeof spawnSync,
      }),
    );

    expect(result).toEqual({
      status: 'already-installed',
      fontDir: userFontsDir,
    });
    expect(spawn).not.toHaveBeenCalled();
  });

  it('returns failed (without throwing) when reg.exe fails', async () => {
    const failingSpawn = vi.fn(() => ({
      status: 1,
      stdout: '',
      stderr: 'Access is denied',
    }));

    const result = await ensureBundledFontInstalled(
      depsWithBundleLayout({
        spawnSync: failingSpawn as unknown as typeof spawnSync,
      }),
    );

    expect(result.status).toBe('failed');
    if (result.status === 'failed') {
      expect(result.error).toContain('Access is denied');
    }
  });

  it('treats the in-repo assets layout as a font source', async () => {
    // moduleDir is packages/cli/src/utils in a real checkout; simulate by
    // pointing moduleDir four levels below a fake repo root.
    const repoRoot = makeTempDir('m31a-repo-');
    const utilsDir = join(repoRoot, 'packages', 'cli', 'src', 'utils');
    mkdirSync(utilsDir, { recursive: true });
    const assetsDir = join(repoRoot, 'assets', 'fonts', 'cascadia-mono-nf');
    mkdirSync(assetsDir, { recursive: true });
    for (const font of BUNDLED_FONT_FILES) {
      writeFileSync(join(assetsDir, font.fileName), 'fake');
    }

    expect(
      resolveBundledFontDir({
        moduleDir: utilsDir,
        execPath: '/nonexistent/m31a.exe',
        existsSync,
        statSync,
      }),
    ).toBe(assetsDir);
  });
});
