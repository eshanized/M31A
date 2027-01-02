/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execa } from 'execa';

export type SupportedPlatform = NodeJS.Platform;

export interface CommandRunnerResult {
  stdout: string;
  stderr: string;
}

export type CommandRunner = (
  command: string,
  args: string[],
  options?: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv },
) => Promise<CommandRunnerResult>;

export interface ExecutableLookupEnv {
  platform?: SupportedPlatform;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  pathExists?: (filePath: string) => boolean;
  isExecutable?: (filePath: string) => boolean;
  runCommand?: CommandRunner;
}

export interface OpenCodeExecutableDetection {
  available: boolean;
  executablePath?: string;
  version?: string;
  source: 'custom' | 'path' | 'standard_location' | 'unavailable';
  error?: string;
}

/**
 * Execute an argv vector without shell parsing. execa's Windows spawn layer
 * handles .cmd/.bat shims with escaped arguments; native executables continue
 * to be launched directly.
 */
export const defaultCommandRunner: CommandRunner = async (
  command,
  args,
  options,
) => {
  const { stdout, stderr } = await execa(command, args, {
    cwd: options?.cwd,
    timeout: options?.timeoutMs ?? 10000,
    maxBuffer: 16 * 1024 * 1024,
    env: options?.env ?? process.env,
    windowsHide: true,
  });
  return { stdout, stderr };
};

function defaultIsExecutable(
  filePath: string,
  platform: SupportedPlatform,
): boolean {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) {
      return false;
    }
    if (platform === 'win32') {
      return true;
    }
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function getWindowsExecutableNames(env: NodeJS.ProcessEnv): string[] {
  const pathExt = env['PATHEXT'] || '.EXE;.CMD;.BAT;.COM';
  const exts = pathExt
    .split(';')
    .map((ext) => ext.trim().toLowerCase())
    .filter((ext) => ext.length > 0);
  const names = new Set<string>();
  for (const ext of exts) {
    names.add(`opencode${ext}`);
  }
  names.add('opencode.exe');
  names.add('opencode.cmd');
  names.add('opencode');
  return Array.from(names);
}

function getStandardCandidatePaths(
  platform: SupportedPlatform,
  homeDir: string,
  env: NodeJS.ProcessEnv,
): string[] {
  if (platform === 'win32') {
    const localAppData =
      env['LOCALAPPDATA'] ||
      (homeDir ? path.win32.join(homeDir, 'AppData', 'Local') : '');
    const appData =
      env['APPDATA'] ||
      (homeDir ? path.win32.join(homeDir, 'AppData', 'Roaming') : '');
    const programFiles = env['ProgramFiles'] || 'C:\\Program Files';
    const userProfile = env['USERPROFILE'] || homeDir;

    return [
      localAppData
        ? path.win32.join(localAppData, 'OpenCode', 'opencode.exe')
        : '',
      localAppData
        ? path.win32.join(localAppData, 'Programs', 'OpenCode', 'opencode.exe')
        : '',
      path.win32.join(programFiles, 'OpenCode', 'opencode.exe'),
      userProfile
        ? path.win32.join(userProfile, '.opencode', 'bin', 'opencode.exe')
        : '',
      appData ? path.win32.join(appData, 'npm', 'opencode.cmd') : '',
    ].filter(Boolean);
  }

  if (platform === 'darwin') {
    return [
      '/opt/homebrew/bin/opencode',
      '/usr/local/bin/opencode',
      homeDir ? path.posix.join(homeDir, '.opencode', 'bin', 'opencode') : '',
      homeDir ? path.posix.join(homeDir, '.local', 'bin', 'opencode') : '',
      '/Applications/OpenCode.app/Contents/MacOS/opencode',
      homeDir ? path.posix.join(homeDir, '.bun', 'bin', 'opencode') : '',
    ].filter(Boolean);
  }

  // Linux & other POSIX platforms
  return [
    '/usr/local/bin/opencode',
    '/usr/bin/opencode',
    homeDir ? path.posix.join(homeDir, '.opencode', 'bin', 'opencode') : '',
    homeDir ? path.posix.join(homeDir, '.local', 'bin', 'opencode') : '',
    homeDir ? path.posix.join(homeDir, '.npm-global', 'bin', 'opencode') : '',
    homeDir ? path.posix.join(homeDir, '.bun', 'bin', 'opencode') : '',
    '/home/linuxbrew/.linuxbrew/bin/opencode',
  ].filter(Boolean);
}

/**
 * Resolves the OpenCode executable path across Linux, macOS, and Windows.
 * Supports an explicit custom executable path, PATH lookup, and standard
 * installation directories without modifying or installing OpenCode.
 */
export function resolveOpenCodeExecutable(
  customExecutablePath?: string,
  lookupEnv: ExecutableLookupEnv = {},
): {
  executablePath?: string;
  source: 'custom' | 'path' | 'standard_location' | 'unavailable';
  error?: string;
} {
  const platform = lookupEnv.platform ?? process.platform;
  const env = lookupEnv.env ?? process.env;
  const homeDir = lookupEnv.homeDir ?? os.homedir();
  const pathImpl = platform === 'win32' ? path.win32 : path.posix;
  const exists = lookupEnv.pathExists ?? ((p: string) => fs.existsSync(p));
  const checkExec =
    lookupEnv.isExecutable ?? ((p: string) => defaultIsExecutable(p, platform));

  const trimmedCustom = customExecutablePath?.trim();
  if (trimmedCustom) {
    if (!exists(trimmedCustom)) {
      return {
        source: 'unavailable',
        error: `Configured OpenCode executable path does not exist: ${trimmedCustom}`,
      };
    }
    if (!checkExec(trimmedCustom)) {
      return {
        source: 'unavailable',
        error: `Configured OpenCode executable path is not executable: ${trimmedCustom}`,
      };
    }
    return {
      executablePath: trimmedCustom,
      source: 'custom',
    };
  }

  const rawPath = env['PATH'] ?? env['Path'] ?? '';
  const pathDelimiter = platform === 'win32' ? ';' : ':';
  const pathEntries = rawPath
    .split(pathDelimiter)
    .map((entry) => entry.trim().replace(/^"|"$/g, ''))
    .filter((entry) => entry.length > 0);
  const candidateNames =
    platform === 'win32' ? getWindowsExecutableNames(env) : ['opencode'];

  for (const dir of pathEntries) {
    for (const name of candidateNames) {
      const candidate = pathImpl.join(dir, name);
      if (exists(candidate) && checkExec(candidate)) {
        return {
          executablePath: candidate,
          source: 'path',
        };
      }
    }
  }

  for (const candidate of getStandardCandidatePaths(platform, homeDir, env)) {
    if (exists(candidate) && checkExec(candidate)) {
      return {
        executablePath: candidate,
        source: 'standard_location',
      };
    }
  }

  return {
    source: 'unavailable',
    error:
      'OpenCode CLI executable was not found in PATH or standard installation locations.',
  };
}

function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === '/') {
    end--;
  }
  return end === value.length ? value : value.slice(0, end);
}

export function parseOpenCodeVersionOutput(output: string): string | undefined {
  const trimmed = output.trim();
  if (!trimmed) {
    return undefined;
  }
  const match = trimmed.match(
    /(?<![0-9A-Za-z])v?(\d{1,12}\.\d{1,12}\.\d{1,12}(?:[-+][0-9A-Za-z.-]{1,64})?)(?![0-9A-Za-z.-])/,
  );
  if (match) {
    return match[1];
  }
  const firstLine = trimmed.split(/\r?\n/)[0]?.trim();
  return firstLine || undefined;
}

/**
 * Detects whether OpenCode is installed and retrieves its version via `--version`.
 */
export async function detectOpenCodeInstallation(
  customExecutablePath?: string,
  lookupEnv: ExecutableLookupEnv = {},
): Promise<OpenCodeExecutableDetection> {
  const resolved = resolveOpenCodeExecutable(customExecutablePath, lookupEnv);
  if (!resolved.executablePath) {
    return {
      available: false,
      source: 'unavailable',
      error: resolved.error,
    };
  }

  const runner = lookupEnv.runCommand ?? defaultCommandRunner;
  try {
    const result = await runner(resolved.executablePath, ['--version'], {
      timeoutMs: 5000,
      env: lookupEnv.env,
    });
    const combined = `${result.stdout}\n${result.stderr}`.trim();
    const version = parseOpenCodeVersionOutput(combined);
    return {
      available: true,
      executablePath: resolved.executablePath,
      version,
      source: resolved.source,
    };
  } catch (error) {
    return {
      available: false,
      executablePath: resolved.executablePath,
      source: resolved.source,
      error:
        error instanceof Error
          ? `OpenCode executable at ${resolved.executablePath} could not be executed: ${error.message}`
          : `OpenCode executable at ${resolved.executablePath} could not be executed.`,
    };
  }
}

/**
 * Probes `opencode service status` for an active local server URL.
 * Returns undefined if no service is running or the subcommand is unsupported.
 */
export async function probeOpenCodeServiceUrl(
  executablePath: string,
  runCommand: CommandRunner = defaultCommandRunner,
  env?: NodeJS.ProcessEnv,
): Promise<string | undefined> {
  const envUrl = (env ?? process.env)['OPENCODE_SERVER_URL']?.trim();
  if (envUrl && /^https?:\/\//i.test(envUrl)) {
    return stripTrailingSlashes(envUrl);
  }

  try {
    const result = await runCommand(executablePath, ['service', 'status'], {
      timeoutMs: 4000,
      env,
    });
    const combined = `${result.stdout}\n${result.stderr}`;
    const urlMatch = combined.match(/https?:\/\/[^\s"'<>]+/i);
    return urlMatch ? stripTrailingSlashes(urlMatch[0]) : undefined;
  } catch {
    return undefined;
  }
}
