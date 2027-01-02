import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import picomatch from 'picomatch';
import type { Config } from '../config/config.js';
import {
  StandardFileSystemService,
  type FileSystemCapabilities,
  type FileSystemGlobEntry,
  type FileSystemGlobOptions,
  type FileSystemService,
  type FileSystemStats,
} from '../services/fileSystemService.js';
import * as formatterService from '../services/formatterService.js';
import { FileDiscoveryService } from '../services/fileDiscoveryService.js';
import { createMockMessageBus } from '../test-utils/mock-message-bus.js';
import { createMockWorkspaceContext } from '../test-utils/mockWorkspaceContext.js';
import { DEFAULT_FILE_FILTERING_OPTIONS } from '../config/constants.js';
import { isSubpath, resolveToRealPath } from '../utils/paths.js';
import { LSTool } from './ls.js';
import { GlobTool } from './glob.js';
import { ReadManyFilesTool } from './read-many-files.js';
import { GrepTool } from './grep.js';
import { RipGrepTool } from './ripGrep.js';
import { WriteFileTool } from './write-file.js';
import { EditTool } from './edit.js';
import { ApplyPatchTool } from './apply-patch.js';
import { DEFAULT_MAX_GREP_FILE_BYTES } from './constants.js';

vi.mock('./jit-context.js', () => ({
  discoverJitContext: vi.fn().mockResolvedValue(''),
  appendJitContext: vi.fn((content: string) => content),
  JIT_CONTEXT_PREFIX: '',
  JIT_CONTEXT_SUFFIX: '',
}));

class InMemoryFileSystemService implements FileSystemService {
  readonly files = new Map<string, string>();
  readonly dirs = new Set<string>();
  readonly deletedPaths: string[] = [];
  readonly createdDirs: string[] = [];

  constructor(private readonly root: string) {
    this.dirs.add(path.resolve(root));
  }

  getCapabilities(): FileSystemCapabilities {
    return {
      text: true,
      binary: true,
      stat: true,
      readdir: true,
      mkdir: true,
      glob: true,
      delete: true,
      realpath: true,
      write: true,
      execute: false,
    };
  }

  private enoent(p: string): NodeJS.ErrnoException {
    const err = new Error(
      `ENOENT: no such file or directory '${p}'`,
    ) as NodeJS.ErrnoException;
    err.code = 'ENOENT';
    return err;
  }

  async resolveRealPath(filePath: string): Promise<string> {
    return path.resolve(filePath);
  }

  async exists(filePath: string): Promise<boolean> {
    const resolved = path.resolve(filePath);
    return this.files.has(resolved) || this.dirs.has(resolved);
  }

  async stat(filePath: string): Promise<FileSystemStats> {
    const resolved = path.resolve(filePath);
    if (this.dirs.has(resolved)) {
      return {
        size: 0,
        isFile: false,
        isDirectory: true,
        mtime: new Date(1000),
        mtimeMs: 1000,
      };
    }
    const content = this.files.get(resolved);
    if (content !== undefined) {
      const size = Buffer.byteLength(content, 'utf8');
      return {
        size,
        isFile: true,
        isDirectory: false,
        mtime: new Date(2000),
        mtimeMs: 2000,
      };
    }
    throw this.enoent(resolved);
  }

  async lstat(filePath: string): Promise<FileSystemStats> {
    return this.stat(filePath);
  }

  async readDir(dirPath: string): Promise<string[]> {
    const resolved = path.resolve(dirPath);
    if (!this.dirs.has(resolved)) {
      throw this.enoent(resolved);
    }
    const names = new Set<string>();
    const prefix = resolved + path.sep;
    for (const p of [...this.files.keys(), ...this.dirs]) {
      if (p.startsWith(prefix)) {
        const rest = p.slice(prefix.length);
        names.add(rest.split(path.sep)[0]);
      }
    }
    return Array.from(names).sort();
  }

  async mkdir(
    dirPath: string,
    _options?: { recursive?: boolean },
  ): Promise<void> {
    let current = path.resolve(dirPath);
    this.createdDirs.push(current);
    while (true) {
      this.dirs.add(current);
      const parent = path.dirname(current);
      if (parent === current || current === path.resolve(this.root)) {
        break;
      }
      current = parent;
    }
  }

  async glob(
    patterns: string | string[],
    options: FileSystemGlobOptions,
  ): Promise<FileSystemGlobEntry[]> {
    const list = Array.isArray(patterns) ? patterns : [patterns];
    const matchers = list.map((p) =>
      picomatch(p.replace(/\\/g, '/'), {
        nocase: options.nocase,
        dot: options.dot,
      }),
    );
    const cwd = path.resolve(options.cwd);
    const prefix = cwd + path.sep;
    const entries: FileSystemGlobEntry[] = [];
    for (const [fullPath] of this.files) {
      if (!fullPath.startsWith(prefix)) continue;
      const rel = fullPath.slice(prefix.length).replace(/\\/g, '/');
      if (matchers.some((m) => m(rel))) {
        entries.push({ fullPath, mtimeMs: 2000 });
      }
    }
    return entries;
  }

  async readTextFile(filePath: string): Promise<string> {
    const resolved = path.resolve(filePath);
    const content = this.files.get(resolved);
    if (content === undefined) {
      throw this.enoent(resolved);
    }
    return content;
  }

  async readBinaryFile(filePath: string, maxBytes?: number): Promise<Buffer> {
    const content = await this.readTextFile(filePath);
    const buf = Buffer.from(content, 'utf8');
    if (maxBytes !== undefined && buf.length > maxBytes) {
      const err = new Error('FILE_TOO_LARGE') as NodeJS.ErrnoException;
      err.code = 'FILE_TOO_LARGE';
      throw err;
    }
    return buf;
  }

  async readBinaryHead(filePath: string, maxBytes: number): Promise<Buffer> {
    const buf = Buffer.from(await this.readTextFile(filePath), 'utf8');
    return buf.subarray(0, maxBytes);
  }

  async writeTextFile(filePath: string, content: string): Promise<void> {
    const resolved = path.resolve(filePath);
    this.files.set(resolved, content);
  }

  async deleteFile(filePath: string): Promise<void> {
    const resolved = path.resolve(filePath);
    if (!this.files.has(resolved)) {
      throw this.enoent(resolved);
    }
    this.files.delete(resolved);
    this.deletedPaths.push(resolved);
  }
}

function createConfig(rootDir: string, fsService: FileSystemService): Config {
  const workspaceContext = createMockWorkspaceContext(rootDir);
  const fileDiscovery = new FileDiscoveryService(rootDir);
  return {
    getTargetDir: () => rootDir,
    getProjectRoot: () => rootDir,
    getWorkspaceContext: () => workspaceContext,
    getFileService: () => fileDiscovery,
    getFileSystemService: () => fsService,
    getFileFilteringOptions: () => ({
      ...DEFAULT_FILE_FILTERING_OPTIONS,
      searchTimeout: 30000,
    }),
    getFileFilteringRespectGitIgnore: () => true,
    getFileFilteringRespectM31aIgnore: () => true,
    getFileExclusions: () => ({
      getGlobExcludes: () => [],
      getReadManyFilesExcludes: () => [],
    }),
    getApprovalMode: () => 'yolo',
    getDisableLLMCorrection: () => true,
    getDebugMode: () => false,
    isPlanMode: () => false,
    getBaseLlmClient: () => undefined,
    storage: {
      getProjectTempDir: () => path.join(rootDir, '.tmp'),
      getPlansDir: () => path.join(rootDir, '.plans'),
    },
    validatePathAccess: (candidate: string) =>
      isSubpath(rootDir, candidate) ||
      path.resolve(candidate) === path.resolve(rootDir)
        ? null
        : `Path not in workspace: ${candidate}`,
  } as unknown as Config;
}

describe('filesystem backend routing (#202)', () => {
  const abortSignal = new AbortController().signal;

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('routes ls, glob, read_many_files, grep, write_file, edit, and apply_patch through a backend-only workspace absent from host', async () => {
    const virtualRoot = path.join(
      resolveToRealPath(os.tmpdir()),
      `m31a-virtual-only-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    );
    expect(fs.existsSync(virtualRoot)).toBe(false);

    const backend = new InMemoryFileSystemService(virtualRoot);
    const virtualFile = path.join(virtualRoot, 'src', 'hello.ts');
    backend.dirs.add(path.join(virtualRoot, 'src'));
    backend.files.set(virtualFile, 'export const greeting = "backend-only";\n');

    const config = createConfig(virtualRoot, backend);
    const bus = createMockMessageBus();

    // ls
    const lsResult = await new LSTool(config, bus)
      .build({ dir_path: path.join(virtualRoot, 'src') })
      .execute({ abortSignal });
    expect(lsResult.error).toBeUndefined();
    expect(lsResult.llmContent).toContain('hello.ts');

    // glob
    const globResult = await new GlobTool(config, bus)
      .build({ pattern: '**/*.ts' })
      .execute({ abortSignal });
    expect(globResult.error).toBeUndefined();
    expect(globResult.llmContent).toContain(virtualFile);

    // read_many_files
    const readManyResult = await new ReadManyFilesTool(config, bus)
      .build({ include: ['**/*.ts'] })
      .execute({ abortSignal });
    expect(readManyResult.error).toBeUndefined();
    expect(JSON.stringify(readManyResult.llmContent)).toContain('backend-only');

    // grep (JS fallback via backend)
    const grepResult = await new GrepTool(config, bus)
      .build({ pattern: 'backend-only' })
      .execute({ abortSignal });
    expect(grepResult.error).toBeUndefined();
    expect(grepResult.llmContent).toContain('backend-only');

    // write_file creates parent dirs and writes via backend
    const nestedFile = path.join(virtualRoot, 'nested', 'dir', 'new.ts');
    const writeResult = await new WriteFileTool(config, bus)
      .build({ file_path: nestedFile, content: 'export const n = 1;\n' })
      .execute({ abortSignal });
    expect(writeResult.error).toBeUndefined();
    // New files use the host line ending; edits and patches preserve it.
    const eol = os.EOL;
    expect(backend.files.get(nestedFile)).toBe(`export const n = 1;${eol}`);
    expect(backend.createdDirs).toContain(path.dirname(nestedFile));
    expect(fs.existsSync(virtualRoot)).toBe(false);

    // edit
    const editResult = await new EditTool(config, bus)
      .build({
        instruction: 'Update n from 1 to 2',
        file_path: nestedFile,
        old_string: 'n = 1',
        new_string: 'n = 2',
      })
      .execute({ abortSignal });
    expect(editResult.error).toBeUndefined();
    expect(backend.files.get(nestedFile)).toBe(`export const n = 2;${eol}`);

    // apply_patch add + update + move + delete
    const movedFile = path.join(virtualRoot, 'moved', 'renamed.ts');
    const addedFile = path.join(virtualRoot, 'added', 'item.ts');
    const patchText = [
      '*** Begin Patch',
      `*** Add File: ${addedFile}`,
      '+export const added = true;',
      `*** Update File: ${nestedFile}`,
      `*** Move to: ${movedFile}`,
      '@@',
      '-export const n = 2;',
      '+export const n = 3;',
      `*** Delete File: ${virtualFile}`,
      '*** End Patch',
    ].join('\n');
    const patchResult = await new ApplyPatchTool(config, bus)
      .build({ patch_text: patchText })
      .execute({ abortSignal });
    expect(patchResult.error).toBeUndefined();
    expect(backend.files.get(addedFile)).toBe('export const added = true;\n');
    expect(backend.files.get(movedFile)).toBe(`export const n = 3;${eol}`);
    expect(backend.files.has(nestedFile)).toBe(false);
    expect(backend.files.has(virtualFile)).toBe(false);
    expect(backend.deletedPaths).toContain(nestedFile);
    expect(backend.deletedPaths).toContain(virtualFile);
    expect(fs.existsSync(virtualRoot)).toBe(false);
  });

  it('returns explicit unsupported-capability errors and never falls back to host unlink()', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm31a-acp-no-host-'));
    try {
      const hostFile = path.join(tmpDir, 'victim.txt');
      fs.writeFileSync(hostFile, 'do not delete on host\n', 'utf8');

      const textOnlyBackend: FileSystemService = {
        getCapabilities: () => ({
          text: true,
          binary: false,
          stat: false,
          readdir: false,
          mkdir: false,
          glob: false,
          delete: false,
          realpath: false,
          write: true,
          execute: false,
        }),
        readTextFile: vi.fn(async (p: string) =>
          p === hostFile ? 'do not delete on host\n' : '',
        ),
        writeTextFile: vi.fn(async () => {}),
      };
      const config = createConfig(tmpDir, textOnlyBackend);
      const bus = createMockMessageBus();

      const lsRes = await new LSTool(config, bus)
        .build({ dir_path: tmpDir })
        .execute({ abortSignal });
      expect(lsRes.error?.message).toContain('does not support');

      const globRes = await new GlobTool(config, bus)
        .build({ pattern: '**/*' })
        .execute({ abortSignal });
      expect(globRes.error?.message).toContain('does not support');

      const readManyRes = await new ReadManyFilesTool(config, bus)
        .build({ include: ['**/*'] })
        .execute({ abortSignal });
      expect(readManyRes.error?.message).toContain('does not support');

      const grepRes = await new GrepTool(config, bus)
        .build({ pattern: 'delete' })
        .execute({ abortSignal });
      expect(grepRes.error?.message).toContain('does not support');

      const rgRes = await new RipGrepTool(config, bus)
        .build({ pattern: 'delete' })
        .execute({ abortSignal });
      expect(rgRes.error?.message).toContain('does not support');

      // Delete hunk must NOT silently unlink hostFile
      const delPatch = [
        '*** Begin Patch',
        `*** Delete File: ${hostFile}`,
        '*** End Patch',
      ].join('\n');
      const delRes = await new ApplyPatchTool(config, bus)
        .build({ patch_text: delPatch })
        .execute({ abortSignal });
      expect(delRes.error?.message).toContain("does not support 'delete'");
      expect(fs.existsSync(hostFile)).toBe(true);

      // Move hunk must NOT silently unlink source on host
      const moveTarget = path.join(tmpDir, 'moved.txt');
      const movePatch = [
        '*** Begin Patch',
        `*** Update File: ${hostFile}`,
        `*** Move to: ${moveTarget}`,
        '@@',
        '-do not delete on host',
        '+moved content',
        '*** End Patch',
      ].join('\n');
      const moveRes = await new ApplyPatchTool(config, bus)
        .build({ patch_text: movePatch })
        .execute({ abortSignal });
      expect(moveRes.error?.message).toContain("does not support 'delete'");
      expect(fs.existsSync(hostFile)).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('blocks symlink escapes and skips oversized files in grep JS fallback', async () => {
    const tmpDir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'm31a-grep-sec-')),
    );
    const outsideDir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'm31a-grep-ext-')),
    );
    try {
      const secretFile = path.join(outsideDir, 'secret.txt');
      fs.writeFileSync(secretFile, 'TOP_SECRET_TOKEN\n', 'utf8');
      const linkPath = path.join(tmpDir, 'escape-link.txt');
      fs.symlinkSync(secretFile, linkPath);

      const safeFile = path.join(tmpDir, 'safe.txt');
      fs.writeFileSync(safeFile, 'TOP_SECRET_TOKEN in safe file\n', 'utf8');

      // Force JS fallback by wrapping StandardFileSystemService with execute: false
      const baseFs = new StandardFileSystemService();
      const readBinarySpy = vi.spyOn(baseFs, 'readBinaryFile');
      const nonExecFs: FileSystemService = {
        getCapabilities: () => ({
          ...baseFs.getCapabilities(),
          execute: false,
        }),
        stat: (p) => baseFs.stat(p),
        lstat: (p) => baseFs.lstat(p),
        exists: (p) => baseFs.exists(p),
        readDir: (p) => baseFs.readDir(p),
        mkdir: (p, opts) => baseFs.mkdir(p, opts),
        glob: async (patterns, opts) => [
          { fullPath: linkPath, mtimeMs: Date.now() },
          { fullPath: safeFile, mtimeMs: Date.now() },
          ...(await baseFs.glob(patterns, opts)).filter(
            (e) => e.fullPath !== linkPath && e.fullPath !== safeFile,
          ),
        ],
        resolveRealPath: (p) => baseFs.resolveRealPath(p),
        readTextFile: (p) => baseFs.readTextFile(p),
        readBinaryFile: (p, max) => baseFs.readBinaryFile(p, max),
        readBinaryHead: (p, max) => baseFs.readBinaryHead(p, max),
        writeTextFile: (p, c) => baseFs.writeTextFile(p, c),
        deleteFile: (p) => baseFs.deleteFile(p),
      };
      // Also create a huge file exceeding DEFAULT_MAX_GREP_FILE_BYTES with no match
      const hugeFile = path.join(tmpDir, 'huge.txt');
      fs.writeFileSync(
        hugeFile,
        Buffer.alloc(DEFAULT_MAX_GREP_FILE_BYTES + 1024, 'a'),
      );

      const config = createConfig(tmpDir, nonExecFs);
      const res = await new GrepTool(config, createMockMessageBus())
        .build({ pattern: 'TOP_SECRET_TOKEN' })
        .execute({ abortSignal });

      expect(res.error).toBeUndefined();
      expect(res.llmContent).toContain('safe.txt');
      expect(res.llmContent).not.toContain('escape-link.txt');
      expect(res.llmContent).not.toContain('secret.txt');
      expect(readBinarySpy).not.toHaveBeenCalledWith(
        secretFile,
        expect.anything(),
      );
      expect(readBinarySpy).not.toHaveBeenCalledWith(
        hugeFile,
        expect.anything(),
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it('reports actual post-format file contents in write_file, edit, and apply_patch results', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm31a-fmt-reread-'));
    try {
      const target = path.join(tmpDir, 'sample.ts');
      const backend = new InMemoryFileSystemService(tmpDir);
      const config = createConfig(tmpDir, backend);
      const bus = createMockMessageBus();

      vi.spyOn(formatterService, 'formatEditedFile').mockImplementation(
        async (filePath) => {
          const current = await backend.readTextFile(filePath);
          await backend.writeTextFile(
            filePath,
            `${current.trimEnd()} // formatted\n`,
          );
          return 'prettier';
        },
      );

      const writeRes = await new WriteFileTool(config, bus)
        .build({ file_path: target, content: 'const a = 1;\n' })
        .execute({ abortSignal });
      expect(writeRes.error).toBeUndefined();
      expect(writeRes.returnDisplay).toMatchObject({
        newContent: 'const a = 1; // formatted\n',
      });

      const editRes = await new EditTool(config, bus)
        .build({
          instruction: 'Update a from 1 to 2',
          file_path: target,
          old_string: 'const a = 1; // formatted',
          new_string: 'const a = 2;',
        })
        .execute({ abortSignal });
      expect(editRes.error).toBeUndefined();
      expect(editRes.returnDisplay).toMatchObject({
        newContent: 'const a = 2; // formatted\n',
      });

      const patchRes = await new ApplyPatchTool(config, bus)
        .build({
          patch_text: [
            '*** Begin Patch',
            `*** Update File: ${target}`,
            '@@',
            '-const a = 2; // formatted',
            '+const a = 3;',
            '*** End Patch',
          ].join('\n'),
        })
        .execute({ abortSignal });
      expect(patchRes.error).toBeUndefined();
      expect(patchRes.returnDisplay).toMatchObject({
        newContent: 'const a = 3; // formatted\n',
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
