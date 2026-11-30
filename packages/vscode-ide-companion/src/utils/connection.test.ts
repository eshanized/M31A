import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  detectHostIdeInfo,
  isExcludedContextFile,
  removeCompanionConnectionFile,
  sanitizeOpenFiles,
  writeCompanionConnectionFile,
  IDE_MAX_OPEN_FILES,
  IDE_MAX_SELECTED_TEXT_LENGTH,
} from './connection.js';

describe('connection utils', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('detects host IDE metadata from vscode.env.appName', () => {
    expect(detectHostIdeInfo('Visual Studio Code')).toEqual({
      name: 'vscode',
      displayName: 'VS Code',
    });
    expect(detectHostIdeInfo('Cursor')).toEqual({
      name: 'cursor',
      displayName: 'Cursor',
    });
    expect(detectHostIdeInfo('Antigravity')).toEqual({
      name: 'antigravity',
      displayName: 'Antigravity',
    });
    expect(detectHostIdeInfo('Positron')).toEqual({
      name: 'positron',
      displayName: 'Positron',
    });
    expect(detectHostIdeInfo('Trae')).toEqual({
      name: 'trae',
      displayName: 'Trae',
    });
    expect(detectHostIdeInfo('CustomEditor')).toEqual({
      name: 'vscodefork',
      displayName: 'CustomEditor',
    });
  });

  it('excludes sensitive IDE/M31A settings and instruction files from context', () => {
    expect(isExcludedContextFile('/repo/.vscode/settings.json')).toBe(true);
    expect(isExcludedContextFile('/repo/.m31a/settings.json')).toBe(true);
    expect(isExcludedContextFile('/repo/M31A.md')).toBe(true);
    expect(isExcludedContextFile('/repo/GEMINI.md')).toBe(true);
    expect(isExcludedContextFile('/repo/src/index.ts')).toBe(false);
  });

  it('writes and removes companion discovery files with strict permissions', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'm31a-conn-test-'));
    tempDirs.push(tmpRoot);
    const connDir = path.join(tmpRoot, 'ide-conn');

    const filePath = writeCompanionConnectionFile(connDir, 4242, {
      port: 51234,
      authToken: 'secret-token',
      workspacePath: '/repo',
      ideInfo: { name: 'vscode', displayName: 'VS Code' },
    });

    expect(path.basename(filePath)).toBe('m31a-ide-server-4242-51234.json');
    expect(JSON.parse(fs.readFileSync(filePath, 'utf8'))).toEqual({
      port: 51234,
      authToken: 'secret-token',
      workspacePath: '/repo',
      ideInfo: { name: 'vscode', displayName: 'VS Code' },
    });

    if (process.platform !== 'win32') {
      const dirMode = fs.statSync(connDir).mode & 0o777;
      const fileMode = fs.statSync(filePath).mode & 0o777;
      expect(dirMode).toBe(0o700);
      expect(fileMode).toBe(0o600);
    }

    removeCompanionConnectionFile(filePath);
    expect(fs.existsSync(filePath)).toBe(false);
  });

  it('sanitizes open files by sorting newest-first, capping count, and truncating selection', () => {
    const files = Array.from({ length: IDE_MAX_OPEN_FILES + 3 }, (_, i) => ({
      path: `/repo/file-${i}.ts`,
      timestamp: 1000 + i,
      isActive: i === IDE_MAX_OPEN_FILES + 2,
      selectedText:
        i === IDE_MAX_OPEN_FILES + 2
          ? 'x'.repeat(IDE_MAX_SELECTED_TEXT_LENGTH + 50)
          : undefined,
      cursor:
        i === IDE_MAX_OPEN_FILES + 2 ? { line: 4, character: 2 } : undefined,
    }));
    files.push({
      path: '/repo/M31A.md',
      timestamp: 999999,
      isActive: false,
      selectedText: undefined,
      cursor: undefined,
    });

    const sanitized = sanitizeOpenFiles(files);
    expect(sanitized).toHaveLength(IDE_MAX_OPEN_FILES);
    expect(sanitized.some((f) => f.path.endsWith('M31A.md'))).toBe(false);
    expect(sanitized[0].path).toBe(`/repo/file-${IDE_MAX_OPEN_FILES + 2}.ts`);
    expect(sanitized[0].isActive).toBe(true);
    expect(sanitized[0].selectedText).toHaveLength(
      IDE_MAX_SELECTED_TEXT_LENGTH + '... [TRUNCATED]'.length,
    );
    expect(sanitized[1].isActive).toBe(false);
    expect(sanitized[1].cursor).toBeUndefined();
  });
});
