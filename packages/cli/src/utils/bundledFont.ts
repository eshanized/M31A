/**
 * Bundled terminal font handling.
 *
 * M31A ships Cascadia Mono NF (OFL, see assets/fonts/cascadia-mono-nf) so the
 * Unicode/Nerd Font glyphs used by the terminal UI render on Windows
 * Terminal. Shipping the files is not enough on Windows: the font must be
 * installed for the user before DirectWrite can select it, and the terminal
 * profile must name it. On the first interactive run on Windows this module
 * installs the bundled faces per-user (no administrator rights) and reports
 * `installed`, from which the caller shows the one-time hint printed in
 * WINDOWS_TERMINAL_FONT_HINT. It never edits Windows Terminal settings.
 */

import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BUNDLED_FONT_FAMILY = 'Cascadia Mono NF';

export const FONT_INSTALL_OPTOUT_ENV = 'M31A_NO_FONT_INSTALL';

export interface BundledFontFile {
  fileName: string;
  /** HKCU\...\CurrentVersion\Fonts value name written by reg.exe. */
  registryName: string;
}

export const BUNDLED_FONT_FILES: readonly BundledFontFile[] = [
  {
    fileName: 'CascadiaMonoNF-Regular.ttf',
    registryName: 'Cascadia Mono NF (TrueType)',
  },
  {
    fileName: 'CascadiaMonoNF-Bold.ttf',
    registryName: 'Cascadia Mono NF Bold (TrueType)',
  },
  {
    fileName: 'CascadiaMonoNF-Italic.ttf',
    registryName: 'Cascadia Mono NF Italic (TrueType)',
  },
  {
    fileName: 'CascadiaMonoNF-BoldItalic.ttf',
    registryName: 'Cascadia Mono NF Bold Italic (TrueType)',
  },
];

export const WINDOWS_TERMINAL_FONT_HINT =
  'M31A installed the bundled Cascadia Mono NF font for your account so ' +
  'Unicode symbols and Nerd Font icons render properly in Windows ' +
  'Terminal. Set your profile font face to "Cascadia Mono NF" (add ' +
  '"font": { "face": "Cascadia Mono NF" } to "defaults" in settings.json, ' +
  'or use Settings > Profiles > Appearance > Font face), then restart ' +
  'Windows Terminal. Set M31A_NO_FONT_INSTALL=1 to disable automatic ' +
  'font installation.';

export type BundledFontSkipReason =
  | 'not-interactive'
  | 'not-windows'
  | 'opt-out'
  | 'ci-environment'
  | 'bundled-fonts-not-found'
  | 'localappdata-unavailable';

export type EnsureBundledFontResult =
  | {
      status: 'installed';
      /** Directory the faces were installed into (per-user Fonts folder). */
      fontDir: string;
      /** Directory the bundled faces were copied from. */
      sourceDir: string;
    }
  | { status: 'already-installed'; fontDir: string }
  | { status: 'skipped'; reason: BundledFontSkipReason }
  | { status: 'failed'; error: string };

export interface BundledFontDeps {
  platform?: string;
  env?: NodeJS.ProcessEnv;
  /** Whether an interactive TUI will be rendered. Defaults to TTY checks. */
  interactive?: boolean;
  moduleDir?: string;
  execPath?: string;
  existsSync?: typeof existsSync;
  copyFileSync?: typeof copyFileSync;
  mkdirSync?: typeof mkdirSync;
  statSync?: typeof statSync;
  realpathSync?: typeof realpathSync;
  spawnSync?: typeof spawnSync;
}

const REGISTRY_KEY =
  'HKCU\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Fonts';

function defaultModuleDir(): string {
  return dirname(fileURLToPath(import.meta.url));
}

function defaultInteractive(): boolean {
  return !!process.stdin.isTTY && !!process.stdout.isTTY;
}

function isOptedOut(env: NodeJS.ProcessEnv): boolean {
  const value = env[FONT_INSTALL_OPTOUT_ENV];
  return value !== undefined && value !== '' && value !== '0';
}

function isCI(env: NodeJS.ProcessEnv): boolean {
  const value = env['CI'];
  return value !== undefined && value !== '' && value !== 'false';
}

/**
 * Locates the bundled font directory, or null when no candidate contains
 * the Regular face. Candidates cover the three shipping shapes:
 * bundle/fonts (npm/esbuild bundle), <runtime>/fonts (SEA extraction uses
 * the module dir) and <execDir>/fonts (standalone binary payload), plus
 * the in-repo assets directory for source runs.
 */
export function resolveBundledFontDir(
  deps: BundledFontDeps = {},
): string | null {
  const exists = deps.existsSync ?? existsSync;
  const moduleDir = deps.moduleDir ?? defaultModuleDir();
  const execPath = deps.execPath ?? process.execPath;
  const realpath = deps.realpathSync ?? realpathSync;

  const candidates: string[] = [
    join(moduleDir, 'fonts'),
    join(moduleDir, 'fonts', 'cascadia-mono-nf'),
    resolve(moduleDir, '../../../../assets/fonts/cascadia-mono-nf'),
  ];
  try {
    candidates.push(join(dirname(realpath(execPath)), 'fonts'));
  } catch {
    // execPath may not exist (mocked tests); fall through to unresolved.
  }
  candidates.push(join(dirname(execPath), 'fonts'));

  const regularFile = BUNDLED_FONT_FILES[0].fileName;
  for (const candidate of candidates) {
    if (exists(join(candidate, regularFile))) {
      return candidate;
    }
  }
  return null;
}

function allFacesPresent(
  dir: string,
  exists: typeof existsSync,
  stat: typeof statSync,
): boolean {
  return BUNDLED_FONT_FILES.every((font) => {
    const filePath = join(dir, font.fileName);
    return exists(filePath) && stat(filePath).size > 0;
  });
}

/**
 * Installs the bundled Cascadia Mono NF faces per-user on Windows when
 * they are not already installed. Never throws: failures are returned so
 * startup can continue (the UI must not fail because of a font).
 */
export async function ensureBundledFontInstalled(
  deps: BundledFontDeps = {},
): Promise<EnsureBundledFontResult> {
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const interactive = deps.interactive ?? defaultInteractive();
  const exists = deps.existsSync ?? existsSync;
  const stat = deps.statSync ?? statSync;
  const copy = deps.copyFileSync ?? copyFileSync;
  const mkdir = deps.mkdirSync ?? mkdirSync;
  const run = deps.spawnSync ?? spawnSync;

  try {
    if (!interactive) {
      return { status: 'skipped', reason: 'not-interactive' };
    }
    if (platform !== 'win32') {
      return { status: 'skipped', reason: 'not-windows' };
    }
    if (isOptedOut(env)) {
      return { status: 'skipped', reason: 'opt-out' };
    }
    if (isCI(env)) {
      return { status: 'skipped', reason: 'ci-environment' };
    }

    const sourceDir = resolveBundledFontDir(deps);
    if (!sourceDir) {
      return { status: 'skipped', reason: 'bundled-fonts-not-found' };
    }

    const localAppData = env['LOCALAPPDATA'];
    if (!localAppData) {
      return { status: 'skipped', reason: 'localappdata-unavailable' };
    }
    const userFontsDir = join(localAppData, 'Microsoft', 'Windows', 'Fonts');
    if (allFacesPresent(userFontsDir, exists, stat)) {
      return { status: 'already-installed', fontDir: userFontsDir };
    }

    const windowsDir = env['WINDIR'] || env['SystemRoot'];
    if (windowsDir) {
      const systemFontsDir = join(windowsDir, 'Fonts');
      if (allFacesPresent(systemFontsDir, exists, stat)) {
        return { status: 'already-installed', fontDir: systemFontsDir };
      }
    }

    mkdir(userFontsDir, { recursive: true });
    for (const font of BUNDLED_FONT_FILES) {
      copy(join(sourceDir, font.fileName), join(userFontsDir, font.fileName));
    }
    for (const font of BUNDLED_FONT_FILES) {
      const result = run(
        'reg.exe',
        [
          'add',
          REGISTRY_KEY,
          '/v',
          font.registryName,
          '/t',
          'REG_SZ',
          '/d',
          font.fileName,
          '/f',
        ],
        { windowsHide: true },
      );
      if (result.status !== 0) {
        const detail =
          result.stderr?.toString().trim() ||
          result.stdout?.toString().trim() ||
          `exit code ${result.status}`;
        throw new Error(
          `Failed to register ${font.fileName} with reg.exe: ${detail}`,
        );
      }
    }

    return { status: 'installed', fontDir: userFontsDir, sourceDir };
  } catch (error) {
    return {
      status: 'failed',
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
