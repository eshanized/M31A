/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as path from 'node:path';
import type {
  LspConfig,
  LspConfigInput,
  LspServerConfig,
  LspServerConfigInput,
} from './types.js';

export const DEFAULT_LSP_REQUEST_TIMEOUT_MS = 15_000;
export const MIN_LSP_REQUEST_TIMEOUT_MS = 1_000;
export const MAX_LSP_REQUEST_TIMEOUT_MS = 120_000;

export const DEFAULT_LSP_STARTUP_TIMEOUT_MS = 30_000;
export const MIN_LSP_STARTUP_TIMEOUT_MS = 1_000;
export const MAX_LSP_STARTUP_TIMEOUT_MS = 180_000;

export const DEFAULT_LSP_MAX_CONCURRENT_SERVERS = 4;
export const MIN_LSP_MAX_CONCURRENT_SERVERS = 1;
export const MAX_LSP_MAX_CONCURRENT_SERVERS = 16;

export const DEFAULT_LSP_MAX_CONCURRENT_REQUESTS_PER_SERVER = 8;
export const DEFAULT_LSP_MAX_RESTART_ATTEMPTS = 2;

export const EXTENSION_LANGUAGE_ID_MAP: Readonly<Record<string, string>> = {
  '.ts': 'typescript',
  '.mts': 'typescript',
  '.cts': 'typescript',
  '.tsx': 'typescriptreact',
  '.js': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.jsx': 'javascriptreact',
  '.rs': 'rust',
  '.py': 'python',
  '.pyi': 'python',
  '.go': 'go',
  '.c': 'c',
  '.h': 'c',
  '.cc': 'cpp',
  '.cpp': 'cpp',
  '.cxx': 'cpp',
  '.hh': 'cpp',
  '.hpp': 'cpp',
  '.hxx': 'cpp',
  '.java': 'java',
  '.kt': 'kotlin',
  '.kts': 'kotlin',
  '.rb': 'ruby',
  '.php': 'php',
  '.cs': 'csharp',
  '.swift': 'swift',
  '.lua': 'lua',
  '.sh': 'shellscript',
  '.bash': 'shellscript',
  '.zsh': 'shellscript',
  '.json': 'json',
  '.jsonc': 'jsonc',
  '.yaml': 'yaml',
  '.yml': 'yaml',
  '.toml': 'toml',
  '.md': 'markdown',
};

/**
 * Built-in launch presets for common language servers.
 * These are launch configurations only — M31A never bundles or auto-installs
 * language server binaries, and every preset can be overridden or disabled.
 */
export const DEFAULT_LSP_SERVER_PRESETS: Readonly<
  Record<string, LspServerConfigInput>
> = {
  typescript: {
    command: 'typescript-language-server',
    args: ['--stdio'],
    extensions: ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'],
    rootMarkers: ['tsconfig.json', 'jsconfig.json', 'package.json'],
    enabled: true,
    source: 'preset',
  },
  rust: {
    command: 'rust-analyzer',
    args: [],
    extensions: ['.rs'],
    rootMarkers: ['Cargo.toml', 'rust-project.json'],
    enabled: true,
    source: 'preset',
  },
  python: {
    command: 'pyright-langserver',
    args: ['--stdio'],
    extensions: ['.py', '.pyi'],
    rootMarkers: [
      'pyproject.toml',
      'setup.py',
      'setup.cfg',
      'pyrightconfig.json',
    ],
    enabled: true,
    source: 'preset',
  },
  go: {
    command: 'gopls',
    args: ['serve'],
    extensions: ['.go'],
    rootMarkers: ['go.mod', 'go.work'],
    enabled: true,
    source: 'preset',
  },
  cpp: {
    command: 'clangd',
    args: [],
    extensions: ['.c', '.cc', '.cpp', '.cxx', '.h', '.hh', '.hpp', '.hxx'],
    rootMarkers: ['compile_commands.json', 'CMakeLists.txt', 'meson.build'],
    enabled: true,
    source: 'preset',
  },
};

function clampInt(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, Math.round(value)));
}

export function normalizeExtension(ext: string): string {
  const trimmed = ext.trim().toLowerCase();
  if (!trimmed) {
    return '';
  }
  return trimmed.startsWith('.') ? trimmed : `.${trimmed}`;
}

function normalizeServerEntry(
  id: string,
  raw: LspServerConfigInput,
  preset?: LspServerConfigInput,
): LspServerConfig | null {
  const command = (raw.command ?? preset?.command ?? '').trim();
  if (!command) {
    return null;
  }

  const rawExtensions = raw.extensions ?? preset?.extensions ?? [];
  const extensions = Array.from(
    new Set(rawExtensions.map(normalizeExtension).filter((e) => e.length > 1)),
  );

  const rawRootMarkers = raw.rootMarkers ?? preset?.rootMarkers ?? [];
  const rootMarkers = Array.from(
    new Set(rawRootMarkers.map((m) => m.trim()).filter((m) => m.length > 0)),
  );

  const languageIds: Record<string, string> = {};
  for (const [ext, langId] of Object.entries({
    ...(preset?.languageIds ?? {}),
    ...(raw.languageIds ?? {}),
  })) {
    const normExt = normalizeExtension(ext);
    const trimmedLang = langId.trim();
    if (normExt && trimmedLang) {
      languageIds[normExt] = trimmedLang;
    }
  }

  const env: Record<string, string> = {};
  for (const [key, val] of Object.entries({
    ...(preset?.env ?? {}),
    ...(raw.env ?? {}),
  })) {
    if (typeof val === 'string') {
      env[key] = val;
    }
  }

  return {
    id,
    command,
    args: [...(raw.args ?? preset?.args ?? [])],
    extensions,
    rootMarkers,
    languageIds,
    env,
    cwd: raw.cwd?.trim() || preset?.cwd,
    initializationOptions:
      raw.initializationOptions ?? preset?.initializationOptions,
    settings: raw.settings ?? preset?.settings,
    enabled: raw.enabled ?? preset?.enabled ?? true,
    source: raw.source ?? (preset ? 'user' : 'user'),
  };
}

/**
 * Normalizes raw LSP settings, preserving user overrides without mutating inputs.
 */
export function normalizeLspConfig(raw?: LspConfigInput): LspConfig {
  const usePresets = raw?.usePresets ?? true;
  const servers: Record<string, LspServerConfig> = {};

  if (usePresets) {
    for (const [id, preset] of Object.entries(DEFAULT_LSP_SERVER_PRESETS)) {
      const normalized = normalizeServerEntry(id, preset, preset);
      if (normalized) {
        servers[id] = normalized;
      }
    }
  }

  for (const [id, serverInput] of Object.entries(raw?.servers ?? {})) {
    if (!serverInput || typeof serverInput !== 'object') {
      continue;
    }
    const preset = usePresets ? DEFAULT_LSP_SERVER_PRESETS[id] : undefined;
    const normalized = normalizeServerEntry(id, serverInput, preset);
    if (normalized) {
      servers[id] = normalized;
    }
  }

  return {
    enabled: raw?.enabled ?? true,
    requestTimeoutMs: clampInt(
      raw?.requestTimeoutMs,
      DEFAULT_LSP_REQUEST_TIMEOUT_MS,
      MIN_LSP_REQUEST_TIMEOUT_MS,
      MAX_LSP_REQUEST_TIMEOUT_MS,
    ),
    startupTimeoutMs: clampInt(
      raw?.startupTimeoutMs,
      DEFAULT_LSP_STARTUP_TIMEOUT_MS,
      MIN_LSP_STARTUP_TIMEOUT_MS,
      MAX_LSP_STARTUP_TIMEOUT_MS,
    ),
    maxConcurrentServers: clampInt(
      raw?.maxConcurrentServers,
      DEFAULT_LSP_MAX_CONCURRENT_SERVERS,
      MIN_LSP_MAX_CONCURRENT_SERVERS,
      MAX_LSP_MAX_CONCURRENT_SERVERS,
    ),
    maxConcurrentRequestsPerServer: clampInt(
      raw?.maxConcurrentRequestsPerServer,
      DEFAULT_LSP_MAX_CONCURRENT_REQUESTS_PER_SERVER,
      1,
      32,
    ),
    maxRestartAttempts: clampInt(
      raw?.maxRestartAttempts,
      DEFAULT_LSP_MAX_RESTART_ATTEMPTS,
      0,
      5,
    ),
    usePresets,
    servers,
  };
}

/**
 * Resolves the LSP languageId for a file path, respecting server-specific overrides.
 */
export function resolveLanguageId(
  filePath: string,
  serverConfig?: LspServerConfig,
): string {
  const ext = normalizeExtension(path.extname(filePath));
  if (ext && serverConfig?.languageIds[ext]) {
    return serverConfig.languageIds[ext];
  }
  if (ext && EXTENSION_LANGUAGE_ID_MAP[ext]) {
    return EXTENSION_LANGUAGE_ID_MAP[ext];
  }
  return ext.replace(/^\./, '') || 'plaintext';
}
