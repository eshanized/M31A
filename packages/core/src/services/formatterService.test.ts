import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { formatEditedFile, BUILTIN_FORMATTERS } from './formatterService.js';
import type { FileSystemService } from './fileSystemService.js';
import type { SandboxManager } from './sandboxManager.js';

describe('formatterService', () => {
  it('defines formatters for standard web, systems, and script extensions', () => {
    const names = BUILTIN_FORMATTERS.map((f) => f.name);
    expect(names).toContain('biome');
    expect(names).toContain('prettier');
    expect(names).toContain('gofmt');
    expect(names).toContain('rustfmt');
    expect(names).toContain('ruff');
  });

  it('invokes a local node_modules/.bin formatter matching the edited file extension', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fmt-service-test-'));
    try {
      const binDir = path.join(tmpDir, 'node_modules', '.bin');
      fs.mkdirSync(binDir, { recursive: true });
      const prettierBin = path.join(
        binDir,
        process.platform === 'win32' ? 'prettier.cmd' : 'prettier',
      );
      fs.writeFileSync(prettierBin, '');
      const targetFile = path.join(tmpDir, 'index.ts');
      fs.writeFileSync(targetFile, 'const x=1\n');

      const mockExec = vi.fn().mockResolvedValue({ exitCode: 0 });
      const used = await formatEditedFile(targetFile, tmpDir, {
        force: true,
        exec: mockExec,
      });

      expect(used).toBe('prettier');
      expect(mockExec).toHaveBeenCalledWith(
        prettierBin,
        ['--write', targetFile],
        tmpDir,
        5000,
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('returns null gracefully when formatter execution fails or no extension exists', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fmt-service-fail-'));
    try {
      const binDir = path.join(tmpDir, 'node_modules', '.bin');
      fs.mkdirSync(binDir, { recursive: true });
      const prettierBin = path.join(
        binDir,
        process.platform === 'win32' ? 'prettier.cmd' : 'prettier',
      );
      fs.writeFileSync(prettierBin, '');
      const targetFile = path.join(tmpDir, 'app.ts');
      fs.writeFileSync(targetFile, 'export {}\n');

      const failingExec = vi.fn().mockRejectedValue(new Error('spawn failed'));
      const used = await formatEditedFile(targetFile, tmpDir, {
        force: true,
        exec: failingExec,
      });

      expect(used).toBeNull();
      expect(
        await formatEditedFile(path.join(tmpDir, 'README'), tmpDir, {
          force: true,
          exec: failingExec,
        }),
      ).toBeNull();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('skips formatting explicitly when the filesystem backend does not support execution', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fmt-service-acp-'));
    try {
      const binDir = path.join(tmpDir, 'node_modules', '.bin');
      fs.mkdirSync(binDir, { recursive: true });
      const prettierBin = path.join(
        binDir,
        process.platform === 'win32' ? 'prettier.cmd' : 'prettier',
      );
      fs.writeFileSync(prettierBin, '');
      const targetFile = path.join(tmpDir, 'app.ts');
      fs.writeFileSync(targetFile, 'const a=1\n');

      const acpLikeFs: FileSystemService = {
        readTextFile: vi.fn(),
        writeTextFile: vi.fn(),
        getCapabilities: () => ({
          text: true,
          binary: false,
          stat: false,
          execute: false,
        }),
      };
      const onSkipped = vi.fn();

      const used = await formatEditedFile(targetFile, tmpDir, {
        force: true,
        fileSystemService: acpLikeFs,
        onSkipped,
      });

      expect(used).toBeNull();
      expect(onSkipped).toHaveBeenCalledWith(
        expect.stringContaining('does not support formatter execution'),
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('routes formatter execution through sandboxManager when configured', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fmt-service-sbx-'));
    try {
      const binDir = path.join(tmpDir, 'node_modules', '.bin');
      fs.mkdirSync(binDir, { recursive: true });
      const prettierBin = path.join(
        binDir,
        process.platform === 'win32' ? 'prettier.cmd' : 'prettier',
      );
      fs.writeFileSync(prettierBin, '');
      const targetFile = path.join(tmpDir, 'app.ts');
      fs.writeFileSync(targetFile, 'const a=1\n');

      const cleanup = vi.fn();
      const prepareCommand = vi.fn(async () => ({
        program: process.execPath,
        args: ['-e', 'process.exit(0)'],
        env: process.env,
        cleanup,
      }));
      const sandboxManager = {
        prepareCommand,
      } as unknown as SandboxManager;

      const used = await formatEditedFile(targetFile, tmpDir, {
        force: true,
        sandboxManager,
        filePath: targetFile,
      });

      expect(used).toBe('prettier');
      expect(prepareCommand).toHaveBeenCalledWith(
        expect.objectContaining({
          command: prettierBin,
          args: ['--write', targetFile],
          cwd: tmpDir,
          policy: {
            allowedPaths: [targetFile],
            additionalPermissions: {
              fileSystem: { write: [targetFile] },
            },
          },
        }),
      );
      expect(cleanup).toHaveBeenCalledOnce();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
