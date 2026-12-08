/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { DiagnosticSeverity } from 'vscode-languageserver-protocol';
import { tmpdir } from '../utils/paths.js';
import { WorkspaceContext } from '../utils/workspaceContext.js';
import {
  DEFAULT_LSP_MAX_CONCURRENT_SERVERS,
  DEFAULT_LSP_REQUEST_TIMEOUT_MS,
  DEFAULT_LSP_STARTUP_TIMEOUT_MS,
  normalizeLspConfig,
  resolveLanguageId,
} from './config.js';
import { LspDiagnosticsManager } from './diagnosticsManager.js';
import { LspError } from './errors.js';
import {
  computeIncrementalTextChange,
  lspPositionToModelPosition,
  modelPositionToLspPosition,
  splitLinesWithEndings,
  utf16OffsetToLspCharacter,
  lspCharacterToUtf16Offset,
} from './positionUtils.js';
import { resolveServerExecutable } from './serverDiscovery.js';
import { buildSanitizedLspEnv } from './serverProcess.js';
import {
  buildServerInstanceKey,
  findCandidateServersForFile,
  findCandidateServersForWorkspace,
} from './serverRegistry.js';
import { fileUriToPath, pathToFileUri, sanitizeLspUri } from './uriUtils.js';
import { resolveWorkspaceRootForFile } from './workspaceManager.js';

describe('LSP unit tests', () => {
  let tempRoot: string;
  let workspaceDir: string;
  let outsideDir: string;

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(tmpdir(), 'm31a-lsp-unit-'));
    tempRoot = await fs.realpath(tempRoot);
    workspaceDir = path.join(tempRoot, 'workspace');
    outsideDir = path.join(tempRoot, 'outside');
    await fs.mkdir(path.join(workspaceDir, 'packages', 'app', 'src'), {
      recursive: true,
    });
    await fs.mkdir(outsideDir, { recursive: true });
    await fs.writeFile(
      path.join(workspaceDir, 'package.json'),
      '{"name":"root"}\n',
    );
    await fs.writeFile(
      path.join(workspaceDir, 'packages', 'app', 'tsconfig.json'),
      '{}\n',
    );
    await fs.writeFile(
      path.join(workspaceDir, 'packages', 'app', 'src', 'index.ts'),
      'export const x = 1;\n',
    );
    await fs.writeFile(
      path.join(outsideDir, 'Cargo.toml'),
      '[package]\nname = "outside"\n',
    );
  });

  afterEach(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  describe('config & presets', () => {
    it('normalizes defaults, clamps bounds, and preserves user overrides', () => {
      const cfg = normalizeLspConfig({
        requestTimeoutMs: 10,
        startupTimeoutMs: 999_999,
        maxConcurrentServers: 99,
        servers: {
          rust: { command: 'rust-analyzer', enabled: false },
          custom: {
            command: '/usr/local/bin/custom-ls',
            args: ['--stdio'],
            extensions: ['TS', '.cts'],
            rootMarkers: ['custom.toml'],
          },
        },
      });

      expect(cfg.enabled).toBe(true);
      expect(cfg.requestTimeoutMs).toBe(1_000);
      expect(cfg.startupTimeoutMs).toBe(180_000);
      expect(cfg.maxConcurrentServers).toBe(16);
      expect(cfg.servers['rust'].enabled).toBe(false);
      expect(cfg.servers['typescript'].command).toBe(
        'typescript-language-server',
      );
      expect(cfg.servers['custom'].extensions).toEqual(['.ts', '.cts']);

      const defaults = normalizeLspConfig();
      expect(defaults.requestTimeoutMs).toBe(DEFAULT_LSP_REQUEST_TIMEOUT_MS);
      expect(defaults.startupTimeoutMs).toBe(DEFAULT_LSP_STARTUP_TIMEOUT_MS);
      expect(defaults.maxConcurrentServers).toBe(
        DEFAULT_LSP_MAX_CONCURRENT_SERVERS,
      );
    });

    it('supports disabling presets and resolving language IDs', () => {
      const cfg = normalizeLspConfig({
        usePresets: false,
        servers: {
          myTs: {
            command: 'my-ts-ls',
            extensions: ['.ts'],
            languageIds: { '.ts': 'custom-ts' },
          },
        },
      });
      expect(Object.keys(cfg.servers)).toEqual(['myTs']);
      expect(resolveLanguageId('/a/b.ts', cfg.servers['myTs'])).toBe(
        'custom-ts',
      );
      expect(resolveLanguageId('/a/b.tsx')).toBe('typescriptreact');
    });
  });

  describe('server selection & root-marker detection', () => {
    it('prioritizes user/workspace servers over presets for matching extensions', () => {
      const cfg = normalizeLspConfig({
        servers: {
          customTs: {
            command: 'custom-ts-ls',
            extensions: ['.ts'],
            source: 'user',
          },
        },
      });
      const candidates = findCandidateServersForFile('src/main.ts', cfg);
      expect(candidates[0].id).toBe('customTs');
      expect(candidates.some((s) => s.id === 'typescript')).toBe(true);
    });

    it('resolves nearest root marker strictly bounded by authorized workspace root', async () => {
      const ws = new WorkspaceContext(
        path.join(workspaceDir, 'packages', 'app'),
      );
      const file = path.join(
        workspaceDir,
        'packages',
        'app',
        'src',
        'index.ts',
      );
      // Even though package.json is in workspaceDir (parent), authorized root is packages/app
      const root = resolveWorkspaceRootForFile(
        file,
        ['package.json', 'tsconfig.json'],
        ws,
      );
      expect(root).toBe(path.join(workspaceDir, 'packages', 'app'));

      const wsFull = new WorkspaceContext(workspaceDir);
      const nestedRoot = resolveWorkspaceRootForFile(
        file,
        ['tsconfig.json', 'package.json'],
        wsFull,
      );
      expect(nestedRoot).toBe(path.join(workspaceDir, 'packages', 'app'));
    });

    it('detects workspace servers by root markers and builds workspace-isolated keys', () => {
      const ws = new WorkspaceContext(workspaceDir);
      const cfg = normalizeLspConfig();
      const wsServers = findCandidateServersForWorkspace(cfg, ws);
      expect(wsServers.map((s) => s.id)).toContain('typescript');
      expect(buildServerInstanceKey('ts', '/repoA')).not.toBe(
        buildServerInstanceKey('ts', '/repoB'),
      );
    });
  });

  describe('URI conversion & location sanitization', () => {
    it('rejects non-file URI schemes and external paths', () => {
      expect(fileUriToPath('https://example.com/a.ts')).toBeNull();
      expect(fileUriToPath('untitled:Untitled-1')).toBeNull();
      const filePath = path.join(
        workspaceDir,
        'packages',
        'app',
        'src',
        'index.ts',
      );
      const uri = pathToFileUri(filePath);
      expect(fileUriToPath(uri)).toBe(filePath);

      const ws = new WorkspaceContext(workspaceDir);
      expect(sanitizeLspUri(uri, ws)).not.toBeNull();
      expect(
        sanitizeLspUri(pathToFileUri(path.join(outsideDir, 'Cargo.toml')), ws),
      ).toBeNull();
      expect(sanitizeLspUri('vscode://secret/file', ws)).toBeNull();
    });
  });

  describe('position & encoding conversion', () => {
    const sample = 'const s = "😀a";\r\nconst y = 2;\n';

    it('splits CRLF and LF lines accurately', () => {
      const lines = splitLinesWithEndings(sample);
      expect(lines).toHaveLength(3);
      expect(lines[0]).toEqual({
        text: 'const s = "😀a";',
        lineEnding: '\r\n',
      });
      expect(lines[1]).toEqual({ text: 'const y = 2;', lineEnding: '\n' });
    });

    it('handles UTF-16, UTF-8, and UTF-32 offsets for surrogate-pair emojis', () => {
      // "😀" is 2 UTF-16 code units, 4 UTF-8 bytes, 1 UTF-32 code point
      const line = '😀a';
      const afterEmojiUtf16 = 2;
      expect(utf16OffsetToLspCharacter(line, afterEmojiUtf16, 'utf-16')).toBe(
        2,
      );
      expect(utf16OffsetToLspCharacter(line, afterEmojiUtf16, 'utf-8')).toBe(4);
      expect(utf16OffsetToLspCharacter(line, afterEmojiUtf16, 'utf-32')).toBe(
        1,
      );

      expect(lspCharacterToUtf16Offset(line, 4, 'utf-8')).toBe(2);
      expect(lspCharacterToUtf16Offset(line, 1, 'utf-32')).toBe(2);

      // 1-based model position line=1, char=4 ('a' after emoji in UTF-16) -> char=5 in UTF-8
      const lspUtf8 = modelPositionToLspPosition(sample, 1, 14, 'utf-8');
      expect(lspUtf8).toEqual({ line: 0, character: 15 });
      expect(lspPositionToModelPosition(lspUtf8, 'utf-8', sample)).toEqual({
        line: 1,
        character: 14,
      });
    });

    it('computes minimal incremental changes respecting CRLF', () => {
      const prev = 'line1\r\nhello world\r\nline3';
      const next = 'line1\r\nhello m31a!\r\nline3';
      const change = computeIncrementalTextChange(prev, next, 'utf-16');
      expect(change).not.toBeNull();
      expect(change && 'range' in change ? change.range : undefined).toEqual({
        start: { line: 1, character: 6 },
        end: { line: 1, character: 11 },
      });
      expect(change?.text).toBe('m31a!');
    });
  });

  describe('executable discovery, env sanitization & diagnostics', () => {
    it('rejects workspace-scoped executables in untrusted workspaces and missing binaries', () => {
      expect(() =>
        resolveServerExecutable(
          {
            id: 'ws-server',
            command: process.execPath,
            args: [],
            extensions: ['.ts'],
            rootMarkers: [],
            languageIds: {},
            env: {},
            enabled: true,
            source: 'workspace',
          },
          { workspaceRoot: workspaceDir, isTrustedWorkspace: false },
        ),
      ).toThrowError(LspError);

      expect(() =>
        resolveServerExecutable(
          {
            id: 'missing',
            command: 'definitely-nonexistent-lsp-binary-xyz',
            args: [],
            extensions: ['.ts'],
            rootMarkers: [],
            languageIds: {},
            env: {},
            enabled: true,
            source: 'user',
          },
          { workspaceRoot: workspaceDir, isTrustedWorkspace: true },
        ),
      ).toThrowError(/M31A does not automatically install language servers/);
    });

    it('strips API keys, secrets, and dangerous loader variables from child env', () => {
      const env = buildSanitizedLspEnv(
        {
          PATH: '/usr/bin',
          NVIDIA_API_KEY: 'nvapi-secret',
          PROVIDER_API_KEY: 'provider-secret',
          M31A_API_KEY: 'secret-token',
          NODE_OPTIONS: '--require=/tmp/evil.js',
          SAFE_VAR: 'hello',
        },
        {
          CUSTOM_LSP_FLAG: '1',
          LD_PRELOAD: '/tmp/bad.so',
          MY_SECRET_TOKEN: 'leaked',
        },
      );
      expect(env['PATH']).toBe('/usr/bin');
      expect(env['SAFE_VAR']).toBe('hello');
      expect(env['CUSTOM_LSP_FLAG']).toBe('1');
      expect(env['NVIDIA_API_KEY']).toBeUndefined();
      expect(env['PROVIDER_API_KEY']).toBeUndefined();
      expect(env['M31A_API_KEY']).toBeUndefined();
      expect(env['NODE_OPTIONS']).toBeUndefined();
      expect(env['LD_PRELOAD']).toBeUndefined();
      expect(env['MY_SECRET_TOKEN']).toBeUndefined();
    });

    it('filters stale diagnostics versions and sanitizes diagnostic URIs', () => {
      const manager = new LspDiagnosticsManager();
      const ws = new WorkspaceContext(workspaceDir);
      const filePath = path.join(
        workspaceDir,
        'packages',
        'app',
        'src',
        'index.ts',
      );
      const uri = pathToFileUri(filePath);

      manager.markDocumentUpdated(uri, 2);
      // Version 1 arrives late -> must be dropped
      manager.handlePublishDiagnostics({
        uri,
        version: 1,
        diagnostics: [
          {
            range: {
              start: { line: 0, character: 0 },
              end: { line: 0, character: 3 },
            },
            severity: DiagnosticSeverity.Error,
            message: 'Stale error',
          },
        ],
      });
      expect(manager.getPublishedForFile(filePath)).toBeUndefined();

      // Version 2 arrives -> accepted
      manager.handlePublishDiagnostics({
        uri,
        version: 2,
        diagnostics: [
          {
            range: {
              start: { line: 0, character: 0 },
              end: { line: 0, character: 3 },
            },
            severity: DiagnosticSeverity.Warning,
            message: 'Current warning',
          },
        ],
      });

      const current = manager.getPublishedForFile(filePath);
      expect(current?.diagnostics).toHaveLength(1);
      const normalized = manager.normalizeDiagnosticsForUri(
        uri,
        current!.diagnostics,
        current!.version,
        ws,
        'utf-16',
        () => 'export const x = 1;\n',
      );
      expect(normalized.items[0].severity).toBe('warning');
      expect(normalized.items[0].range.start).toEqual({
        line: 1,
        character: 1,
      });
    });
  });
});
