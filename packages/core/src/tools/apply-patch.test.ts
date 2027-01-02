import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ApplyPatchTool,
  parsePatchText,
  deriveUpdatedContent,
  type ApplyPatchFailureData,
} from './apply-patch.js';
import { createMockMessageBus } from '../test-utils/mock-message-bus.js';
import { createMockWorkspaceContext } from '../test-utils/mockWorkspaceContext.js';
import {
  StandardFileSystemService,
  type FileSystemService,
} from '../services/fileSystemService.js';
import { ApprovalMode } from '../policy/types.js';
import { resolveToRealPath } from '../utils/paths.js';
import { pendingPathLockCount, withPathLock } from '../utils/pathMutex.js';
import type { Config } from '../config/config.js';
import { UTF8_BOM } from '../utils/bom.js';

function listFilesRecursively(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesRecursively(full));
    } else {
      results.push(full);
    }
  }
  return results;
}

describe('ApplyPatchTool', () => {
  let rootDir: string;
  let mockConfig: Config;
  let tool: ApplyPatchTool;

  const createConfigWithFs = (
    fsService: FileSystemService,
    notifyLspFileChanged?: (filePath: string) => void,
  ): Config =>
    ({
      getTargetDir: () => rootDir,
      getProjectRoot: () => rootDir,
      getApprovalMode: () => ApprovalMode.YOLO,
      getFileSystemService: () => fsService,
      getWorkspaceContext: () => createMockWorkspaceContext(rootDir),
      getMemoryContextManager: () => null,
      validatePathAccess: () => null,
      isPlanMode: () => false,
      ...(notifyLspFileChanged ? { notifyLspFileChanged } : {}),
    }) as unknown as Config;

  beforeEach(() => {
    vi.restoreAllMocks();
    rootDir = resolveToRealPath(
      fs.mkdtempSync(path.join(os.tmpdir(), 'apply-patch-test-')),
    );
    const fsService = new StandardFileSystemService();
    mockConfig = {
      getTargetDir: () => rootDir,
      getProjectRoot: () => rootDir,
      getApprovalMode: () => ApprovalMode.YOLO,
      getFileSystemService: () => fsService,
      getWorkspaceContext: () => createMockWorkspaceContext(rootDir),
      getMemoryContextManager: () => null,
      validatePathAccess: () => null,
      isPlanMode: () => false,
    } as unknown as Config;

    tool = new ApplyPatchTool(mockConfig, createMockMessageBus());
  });

  afterEach(() => {
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  it('parses heredoc-wrapped patches and validates Add/Update/Move/Delete hunks', () => {
    const hunks = parsePatchText(`<<'EOF'
*** Begin Patch
*** Add File: created.txt
+hello
*** Update File: old.txt
*** Move to: moved.txt
@@
-a
+b
*** Delete File: dead.txt
*** End Patch
EOF`);
    expect(hunks).toHaveLength(3);
    expect(hunks[0]?.type).toBe('add');
    expect(hunks[1]).toMatchObject({
      type: 'update',
      path: 'old.txt',
      movePath: 'moved.txt',
    });
    expect(hunks[2]?.type).toBe('delete');
  });

  it('preserves UTF-8 BOM and matches smart typography in deriveUpdatedContent', () => {
    const original = `${UTF8_BOM}const msg = “hello”;\nconst keep = 1;\n`;
    const derived = deriveUpdatedContent(
      'sample.ts',
      [
        {
          oldLines: ['const msg = "hello";'],
          newLines: ['const msg = "world";'],
        },
      ],
      original,
    );
    expect(derived.bom).toBe(true);
    expect(derived.content).toBe('const msg = "world";\nconst keep = 1;\n');
  });

  it('applies add, update+move, and delete operations together across files', async () => {
    const updateSrc = path.join(rootDir, 'src.txt');
    const deleteFile = path.join(rootDir, 'remove.txt');
    fs.writeFileSync(updateSrc, `${UTF8_BOM}line 1\nline 2\n`);
    fs.writeFileSync(deleteFile, 'obsolete\n');

    const patch = `*** Begin Patch
*** Add File: sub/added.txt
+fresh line
*** Update File: src.txt
*** Move to: sub/renamed.txt
@@
 line 1
-line 2
+line two
*** Delete File: remove.txt
*** End Patch`;

    const invocation = tool.build({ patch_text: patch });
    const result = await invocation.execute({
      abortSignal: new AbortController().signal,
    });

    expect(result.error).toBeUndefined();
    expect(fs.readFileSync(path.join(rootDir, 'sub/added.txt'), 'utf8')).toBe(
      'fresh line\n',
    );
    expect(fs.readFileSync(path.join(rootDir, 'sub/renamed.txt'), 'utf8')).toBe(
      `${UTF8_BOM}line 1\nline two\n`,
    );
    expect(fs.existsSync(updateSrc)).toBe(false);
    expect(fs.existsSync(deleteFile)).toBe(false);
  });

  it('matches near-identical context fuzzily and reports the fuzz score', () => {
    const original = 'const total = calculateTotal(items);\nconst next = 1;\n';
    const derived = deriveUpdatedContent(
      'fuzzy.ts',
      [
        {
          oldLines: ['const total = calculateTotal(item);'],
          newLines: ['const total = calculateTotal(orders);'],
        },
      ],
      original,
    );
    expect(derived.content).toBe(
      'const total = calculateTotal(orders);\nconst next = 1;\n',
    );
    expect(derived.fuzz).toContain(1000);
  });

  it('reports closest similarity when a hunk cannot be matched', () => {
    expect(() =>
      deriveUpdatedContent(
        'fuzzy.ts',
        [{ oldLines: ['completely different line'], newLines: ['x'] }],
        'const total = calculateTotal(items);\n',
      ),
    ).toThrow(/closest similarity:/);
  });

  it('keeps exact matches fuzz-free', () => {
    const derived = deriveUpdatedContent(
      'exact.ts',
      [{ oldLines: ['alpha'], newLines: ['beta'] }],
      'alpha\ngamma\n',
    );
    expect(derived.content).toBe('beta\ngamma\n');
    expect(derived.fuzz).toEqual([0]);
  });

  it('inserts new lines immediately after changeContext when oldLines is empty', () => {
    const original =
      'function first() {}\nfunction second() {}\nconst tail = true;\n';
    const derived = deriveUpdatedContent(
      'insert.ts',
      [
        {
          changeContext: 'function first() {}',
          oldLines: [],
          newLines: ['const inserted = 1;'],
        },
      ],
      original,
    );
    expect(derived.content).toBe(
      'function first() {}\nconst inserted = 1;\nfunction second() {}\nconst tail = true;\n',
    );
  });

  it('rejects duplicate update hunks for the same file without modifying disk', () => {
    const samplePath = path.join(rootDir, 'sample.txt');
    const unrelatedPath = path.join(rootDir, 'added.txt');
    fs.writeFileSync(samplePath, 'alpha\nbeta\ngamma\n');

    const patch = `*** Begin Patch
*** Add File: added.txt
+should not be created
*** Update File: sample.txt
@@
-alpha
+ALPHA
*** Update File: sample.txt
@@
-gamma
+GAMMA
*** End Patch`;

    const validationError = tool.validateToolParams({ patch_text: patch });
    expect(validationError).toMatch(/Conflicting patch operations/);
    expect(() => tool.build({ patch_text: patch })).toThrow(
      /Conflicting patch operations/,
    );
    expect(fs.readFileSync(samplePath, 'utf8')).toBe('alpha\nbeta\ngamma\n');
    expect(fs.existsSync(unrelatedPath)).toBe(false);
  });

  it('rejects duplicate paths expressed via normalized, absolute, and symlink aliases', () => {
    fs.mkdirSync(path.join(rootDir, 'a'));
    const samplePath = path.join(rootDir, 'sample.txt');
    const symlinkPath = path.join(rootDir, 'link.txt');
    fs.writeFileSync(samplePath, 'alpha\nbeta\ngamma\n');
    fs.symlinkSync(samplePath, symlinkPath);

    const aliasPatches = [
      `*** Begin Patch
*** Update File: sample.txt
@@
-alpha
+ALPHA
*** Update File: a/../sample.txt
@@
-gamma
+GAMMA
*** End Patch`,
      `*** Begin Patch
*** Update File: sample.txt
@@
-alpha
+ALPHA
*** Update File: ${samplePath}
@@
-gamma
+GAMMA
*** End Patch`,
      `*** Begin Patch
*** Update File: sample.txt
@@
-alpha
+ALPHA
*** Update File: link.txt
@@
-gamma
+GAMMA
*** End Patch`,
    ];

    for (const patch of aliasPatches) {
      expect(tool.validateToolParams({ patch_text: patch })).toMatch(
        /Conflicting patch operations/,
      );
      expect(() => tool.build({ patch_text: patch })).toThrow(
        /Conflicting patch operations/,
      );
    }
    expect(fs.readFileSync(samplePath, 'utf8')).toBe('alpha\nbeta\ngamma\n');
  });

  it('rejects conflicting operation combinations before any file mutation', () => {
    fs.writeFileSync(path.join(rootDir, 'f.txt'), 'old\n');
    fs.writeFileSync(path.join(rootDir, 's1.txt'), 'one\n');
    fs.writeFileSync(path.join(rootDir, 's2.txt'), 'two\n');
    fs.writeFileSync(path.join(rootDir, 'a.txt'), 'a\n');
    fs.writeFileSync(path.join(rootDir, 'b.txt'), 'b\n');

    const cases: Array<{ name: string; patch: string }> = [
      {
        name: 'update + delete',
        patch: `*** Begin Patch
*** Add File: guard.txt
+nope
*** Update File: f.txt
@@
-old
+new
*** Delete File: f.txt
*** End Patch`,
      },
      {
        name: 'delete + update',
        patch: `*** Begin Patch
*** Delete File: f.txt
*** Update File: f.txt
@@
-old
+new
*** End Patch`,
      },
      {
        name: 'add + update',
        patch: `*** Begin Patch
*** Add File: new.txt
+one
*** Update File: new.txt
@@
-one
+two
*** End Patch`,
      },
      {
        name: 'add + delete',
        patch: `*** Begin Patch
*** Add File: new.txt
+one
*** Delete File: new.txt
*** End Patch`,
      },
      {
        name: 'add + add',
        patch: `*** Begin Patch
*** Add File: dup.txt
+one
*** Add File: dup.txt
+two
*** End Patch`,
      },
      {
        name: 'delete + delete',
        patch: `*** Begin Patch
*** Delete File: f.txt
*** Delete File: f.txt
*** End Patch`,
      },
      {
        name: 'two moves to same destination',
        patch: `*** Begin Patch
*** Update File: s1.txt
*** Move to: dest.txt
@@
-one
+ONE
*** Update File: s2.txt
*** Move to: dest.txt
@@
-two
+TWO
*** End Patch`,
      },
      {
        name: 'move colliding with update target',
        patch: `*** Begin Patch
*** Update File: s1.txt
*** Move to: b.txt
@@
-one
+ONE
*** Update File: b.txt
@@
-b
+B
*** End Patch`,
      },
      {
        name: 'swap moves (a->b and b->a)',
        patch: `*** Begin Patch
*** Update File: a.txt
*** Move to: b.txt
@@
-a
+A
*** Update File: b.txt
*** Move to: a.txt
@@
-b
+B
*** End Patch`,
      },
    ];

    for (const { name, patch } of cases) {
      const error = tool.validateToolParams({ patch_text: patch });
      expect(error ?? `${name}: expected rejection`).toMatch(
        /Conflicting patch operations/,
      );
    }

    expect(fs.existsSync(path.join(rootDir, 'guard.txt'))).toBe(false);
    expect(fs.existsSync(path.join(rootDir, 'dest.txt'))).toBe(false);
    expect(fs.existsSync(path.join(rootDir, 'new.txt'))).toBe(false);
    expect(fs.existsSync(path.join(rootDir, 'dup.txt'))).toBe(false);
    expect(fs.readFileSync(path.join(rootDir, 'f.txt'), 'utf8')).toBe('old\n');
    expect(fs.readFileSync(path.join(rootDir, 's1.txt'), 'utf8')).toBe('one\n');
    expect(fs.readFileSync(path.join(rootDir, 's2.txt'), 'utf8')).toBe('two\n');
    expect(fs.readFileSync(path.join(rootDir, 'a.txt'), 'utf8')).toBe('a\n');
    expect(fs.readFileSync(path.join(rootDir, 'b.txt'), 'utf8')).toBe('b\n');
  });

  it('rejects duplicate paths in both confirmation preview and execute when invoked directly', async () => {
    const samplePath = path.join(rootDir, 'sample.txt');
    const guardPath = path.join(rootDir, 'guard.txt');
    fs.writeFileSync(samplePath, 'alpha\nbeta\ngamma\n');

    const patch = `*** Begin Patch
*** Add File: guard.txt
+should not exist
*** Update File: sample.txt
@@
-alpha
+ALPHA
*** Update File: sample.txt
@@
-gamma
+GAMMA
*** End Patch`;

    const invocation = (
      tool as unknown as {
        createInvocation: (
          params: { patch_text: string },
          bus: ReturnType<typeof createMockMessageBus>,
        ) => {
          getConfirmationDetails: (signal: AbortSignal) => Promise<unknown>;
          execute: (opts: {
            abortSignal: AbortSignal;
          }) => Promise<{ error?: { message: string; type: string } }>;
        };
      }
    ).createInvocation({ patch_text: patch }, createMockMessageBus());

    const signal = new AbortController().signal;
    expect(await invocation.getConfirmationDetails(signal)).toBe(false);
    const result = await invocation.execute({ abortSignal: signal });
    expect(result.error?.type).toBe('edit_preparation_failure');
    expect(result.error?.message).toMatch(/Conflicting patch operations/);
    expect(fs.readFileSync(samplePath, 'utf8')).toBe('alpha\nbeta\ngamma\n');
    expect(fs.existsSync(guardPath)).toBe(false);
  });

  it('normalizes absolute path aliases on non-standard filesystem backends', () => {
    const customFs = {
      readTextFile: vi.fn(),
      writeTextFile: vi.fn(),
      deleteFile: vi.fn(),
      mkdir: vi.fn(),
      stat: vi.fn(),
      exists: vi.fn(),
      getCapabilities: () => ({
        read: true,
        write: true,
        delete: true,
        mkdir: true,
        stat: true,
      }),
    };
    const customConfig = {
      getTargetDir: () => rootDir,
      getProjectRoot: () => rootDir,
      getApprovalMode: () => ApprovalMode.YOLO,
      getFileSystemService: () => customFs,
      getWorkspaceContext: () => createMockWorkspaceContext(rootDir),
      getMemoryContextManager: () => null,
      validatePathAccess: () => null,
      isPlanMode: () => false,
    } as unknown as Config;
    const customTool = new ApplyPatchTool(customConfig, createMockMessageBus());

    const patch = `*** Begin Patch
*** Update File: /virtual/sample.txt
@@
-alpha
+ALPHA
*** Update File: /virtual/a/../sample.txt
@@
-gamma
+GAMMA
*** End Patch`;

    expect(customTool.validateToolParams({ patch_text: patch })).toMatch(
      /Conflicting patch operations/,
    );
  });

  it('allows a single update hunk whose move destination is an alias of its own source', async () => {
    fs.mkdirSync(path.join(rootDir, 'a'));
    const samplePath = path.join(rootDir, 'sample.txt');
    fs.writeFileSync(samplePath, 'alpha\nbeta\n');

    const patch = `*** Begin Patch
*** Update File: sample.txt
*** Move to: a/../sample.txt
@@
-alpha
+ALPHA
*** End Patch`;

    const invocation = tool.build({ patch_text: patch });
    const result = await invocation.execute({
      abortSignal: new AbortController().signal,
    });

    expect(result.error).toBeUndefined();
    expect(fs.existsSync(samplePath)).toBe(true);
    expect(fs.readFileSync(samplePath, 'utf8')).toBe('ALPHA\nbeta\n');
  });

  it('rolls back add, update, delete, and move operations when a later delete fails', async () => {
    const addedPath = path.join(rootDir, 'sub/added.txt');
    const updatedPath = path.join(rootDir, 'updated.txt');
    const deletedPath = path.join(rootDir, 'deleted.txt');
    const moveSrcPath = path.join(rootDir, 'src.txt');
    const moveDestPath = path.join(rootDir, 'sub/moved.txt');
    const failingDeletePath = path.join(rootDir, 'protected.txt');

    const updatedOriginal = `${UTF8_BOM}line 1\r\nline 2\r\n`;
    const deletedOriginal = `${UTF8_BOM}keep me without trailing newline`;
    const moveSrcOriginal = `${UTF8_BOM}move 1\nmove 2\n`;
    const failingOriginal = 'cannot delete\n';

    fs.writeFileSync(updatedPath, updatedOriginal);
    fs.writeFileSync(deletedPath, deletedOriginal);
    fs.writeFileSync(moveSrcPath, moveSrcOriginal);
    fs.writeFileSync(failingDeletePath, failingOriginal);

    const baseFs = new StandardFileSystemService();
    const failingFs: FileSystemService = {
      getCapabilities: () => baseFs.getCapabilities(),
      stat: (p) => baseFs.stat(p),
      exists: (p) => baseFs.exists(p),
      mkdir: (p, opts) => baseFs.mkdir(p, opts),
      readTextFile: (p) => baseFs.readTextFile(p),
      writeTextFile: (p, c) => baseFs.writeTextFile(p, c),
      deleteFile: async (p) => {
        if (p === failingDeletePath) {
          throw Object.assign(new Error('EACCES: permission denied'), {
            code: 'EACCES',
          });
        }
        return baseFs.deleteFile(p);
      },
    };
    const notifyLspFileChanged = vi.fn();
    const config = createConfigWithFs(failingFs, notifyLspFileChanged);

    const patch = `*** Begin Patch
*** Add File: sub/added.txt
+new content
*** Update File: updated.txt
@@
 line 1
-line 2
+line two
*** Delete File: deleted.txt
*** Update File: src.txt
*** Move to: sub/moved.txt
@@
 move 1
-move 2
+move two
*** Delete File: protected.txt
*** End Patch`;

    const result = await new ApplyPatchTool(config, createMockMessageBus())
      .build({ patch_text: patch })
      .execute({ abortSignal: new AbortController().signal });

    expect(result.error?.type).toBe('file_write_failure');
    expect(result.error?.message).toContain('EACCES: permission denied');
    const data = result.data as ApplyPatchFailureData;
    expect(data.rolledBack).toBe(true);
    expect(data.rollbackFailures).toEqual([]);
    expect(data.failedOperation).toMatchObject({
      operation: 'delete',
      path: failingDeletePath,
    });
    expect(data.partialCommits).toHaveLength(6);
    expect(data.partialCommits.every((c) => c.status === 'rolled_back')).toBe(
      true,
    );
    expect(result.llmContent).toContain('Rolled back 6 earlier mutation(s)');

    // Exact pre-patch existence and raw contents restored (BOM, CRLF, EOF).
    expect(fs.existsSync(addedPath)).toBe(false);
    expect(fs.existsSync(moveDestPath)).toBe(false);
    expect(fs.readFileSync(updatedPath, 'utf8')).toBe(updatedOriginal);
    expect(fs.readFileSync(deletedPath, 'utf8')).toBe(deletedOriginal);
    expect(fs.readFileSync(moveSrcPath, 'utf8')).toBe(moveSrcOriginal);
    expect(fs.readFileSync(failingDeletePath, 'utf8')).toBe(failingOriginal);

    // No post-commit notifications or leftover temp files.
    expect(notifyLspFileChanged).not.toHaveBeenCalled();
    expect(
      listFilesRecursively(rootDir).filter((p) => p.endsWith('.tmp')),
    ).toEqual([]);
  });

  it('restores a pre-existing move destination when move source deletion fails', async () => {
    const moveSrcPath = path.join(rootDir, 'src.txt');
    const moveDestPath = path.join(rootDir, 'dest.txt');
    const srcOriginal = 'source content\n';
    const destOriginal = `${UTF8_BOM}existing destination\r\n`;

    fs.writeFileSync(moveSrcPath, srcOriginal);
    fs.writeFileSync(moveDestPath, destOriginal);

    const baseFs = new StandardFileSystemService();
    const failingFs: FileSystemService = {
      getCapabilities: () => baseFs.getCapabilities(),
      stat: (p) => baseFs.stat(p),
      exists: (p) => baseFs.exists(p),
      mkdir: (p, opts) => baseFs.mkdir(p, opts),
      readTextFile: (p) => baseFs.readTextFile(p),
      writeTextFile: (p, c) => baseFs.writeTextFile(p, c),
      deleteFile: async (p) => {
        if (p === moveSrcPath) {
          throw Object.assign(new Error('EACCES: cannot unlink source'), {
            code: 'EACCES',
          });
        }
        return baseFs.deleteFile(p);
      },
    };
    const config = createConfigWithFs(failingFs);

    const patch = `*** Begin Patch
*** Update File: src.txt
*** Move to: dest.txt
@@
-source content
+moved content
*** End Patch`;

    const result = await new ApplyPatchTool(config, createMockMessageBus())
      .build({ patch_text: patch })
      .execute({ abortSignal: new AbortController().signal });

    expect(result.error?.type).toBe('file_write_failure');
    const data = result.data as ApplyPatchFailureData;
    expect(data.rolledBack).toBe(true);
    expect(data.failedOperation).toMatchObject({
      operation: 'move',
      path: moveDestPath,
      sourcePath: moveSrcPath,
    });
    expect(data.partialCommits).toEqual([
      {
        operation: 'move',
        path: moveSrcPath,
        sourcePath: moveSrcPath,
        rollbackAction: 'restore',
        status: 'rolled_back',
      },
      {
        operation: 'move',
        path: moveDestPath,
        sourcePath: moveSrcPath,
        rollbackAction: 'restore',
        status: 'rolled_back',
      },
    ]);
    expect(fs.readFileSync(moveSrcPath, 'utf8')).toBe(srcOriginal);
    expect(fs.readFileSync(moveDestPath, 'utf8')).toBe(destOriginal);
  });

  it('reports rollback failures in structured data while still restoring remaining paths', async () => {
    const addedPath = path.join(rootDir, 'added.txt');
    const updatedPath = path.join(rootDir, 'updated.txt');
    const deletedPath = path.join(rootDir, 'deleted.txt');
    const triggerPath = path.join(rootDir, 'trigger.txt');

    fs.writeFileSync(updatedPath, 'old value\n');
    fs.writeFileSync(deletedPath, 'keep me\n');
    fs.writeFileSync(triggerPath, 'boom\n');

    const baseFs = new StandardFileSystemService();
    const failingFs: FileSystemService = {
      getCapabilities: () => baseFs.getCapabilities(),
      stat: (p) => baseFs.stat(p),
      exists: (p) => baseFs.exists(p),
      mkdir: (p, opts) => baseFs.mkdir(p, opts),
      readTextFile: (p) => baseFs.readTextFile(p),
      writeTextFile: (p, c) => baseFs.writeTextFile(p, c),
      deleteFile: async (p) => {
        if (p === triggerPath) {
          throw Object.assign(new Error('EACCES: trigger failed'), {
            code: 'EACCES',
          });
        }
        if (p === addedPath) {
          throw Object.assign(new Error('EPERM: rollback unlink denied'), {
            code: 'EPERM',
          });
        }
        return baseFs.deleteFile(p);
      },
    };
    const config = createConfigWithFs(failingFs);

    const patch = `*** Begin Patch
*** Add File: added.txt
+stuck file
*** Update File: updated.txt
@@
-old value
+new value
*** Delete File: deleted.txt
*** Delete File: trigger.txt
*** End Patch`;

    const result = await new ApplyPatchTool(config, createMockMessageBus())
      .build({ patch_text: patch })
      .execute({ abortSignal: new AbortController().signal });

    expect(result.error?.type).toBe('file_write_failure');
    const data = result.data as ApplyPatchFailureData;
    expect(data.rolledBack).toBe(false);
    expect(data.rollbackFailures).toHaveLength(1);
    expect(data.rollbackFailures[0]).toMatchObject({
      operation: 'add',
      path: addedPath,
      rollbackAction: 'delete',
      status: 'rollback_failed',
      rollbackError: 'EPERM: rollback unlink denied',
    });
    expect(
      data.partialCommits.filter((c) => c.status === 'rolled_back'),
    ).toHaveLength(3);
    expect(result.llmContent).toContain('Rollback incomplete (1 failure(s))');
    expect(result.llmContent).toContain('Rollback failed:');
    expect(result.llmContent).toContain(addedPath);

    // Non-failing rollback steps still executed.
    expect(fs.readFileSync(updatedPath, 'utf8')).toBe('old value\n');
    expect(fs.readFileSync(deletedPath, 'utf8')).toBe('keep me\n');
    expect(fs.readFileSync(triggerPath, 'utf8')).toBe('boom\n');
    expect(fs.readFileSync(addedPath, 'utf8')).toBe('stuck file\n');
  });

  it('keeps path locks held throughout rollback so concurrent readers observe pre-patch state', async () => {
    const targetPath = path.join(rootDir, 'target.txt');
    const triggerPath = path.join(rootDir, 'trigger.txt');
    fs.writeFileSync(targetPath, 'original\n');
    fs.writeFileSync(triggerPath, 'trigger\n');

    let locksDuringRollback = 0;
    let rolledBackWriteCount = 0;
    const baseFs = new StandardFileSystemService();
    const failingFs: FileSystemService = {
      getCapabilities: () => baseFs.getCapabilities(),
      stat: (p) => baseFs.stat(p),
      exists: (p) => baseFs.exists(p),
      mkdir: (p, opts) => baseFs.mkdir(p, opts),
      readTextFile: (p) => baseFs.readTextFile(p),
      writeTextFile: async (p, c) => {
        if (p === targetPath && c === 'original\n') {
          rolledBackWriteCount++;
          locksDuringRollback = pendingPathLockCount();
        }
        return baseFs.writeTextFile(p, c);
      },
      deleteFile: async (p) => {
        if (p === triggerPath) {
          throw new Error('EIO: injected failure');
        }
        return baseFs.deleteFile(p);
      },
    };
    const config = createConfigWithFs(failingFs);

    const patch = `*** Begin Patch
*** Update File: target.txt
@@
-original
+modified
*** Delete File: trigger.txt
*** End Patch`;

    const patchPromise = new ApplyPatchTool(config, createMockMessageBus())
      .build({ patch_text: patch })
      .execute({ abortSignal: new AbortController().signal });
    const concurrentRead = withPathLock(targetPath, async () =>
      fs.readFileSync(targetPath, 'utf8'),
    );

    const [result, observedContent] = await Promise.all([
      patchPromise,
      concurrentRead,
    ]);

    expect(result.error?.type).toBe('file_write_failure');
    expect(rolledBackWriteCount).toBe(1);
    expect(locksDuringRollback).toBeGreaterThanOrEqual(2);
    expect(pendingPathLockCount()).toBe(0);
    expect(observedContent).toBe('original\n');
  });

  it('rejects unsupported delete capability before performing earlier add writes', async () => {
    const addedPath = path.join(rootDir, 'added.txt');
    const removePath = path.join(rootDir, 'remove.txt');
    fs.writeFileSync(removePath, 'stay here\n');

    const writeSpy = vi.fn(async () => {});
    const noDeleteFs: FileSystemService = {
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
      readTextFile: async (p) => fs.readFileSync(p, 'utf8'),
      writeTextFile: writeSpy,
    };
    const config = createConfigWithFs(noDeleteFs);

    const patch = `*** Begin Patch
*** Add File: added.txt
+must not write
*** Delete File: remove.txt
*** End Patch`;

    const result = await new ApplyPatchTool(config, createMockMessageBus())
      .build({ patch_text: patch })
      .execute({ abortSignal: new AbortController().signal });

    expect(result.error?.type).toBe('edit_preparation_failure');
    expect(result.error?.message).toContain("does not support 'delete'");
    expect(writeSpy).not.toHaveBeenCalled();
    expect(fs.existsSync(addedPath)).toBe(false);
    expect(fs.readFileSync(removePath, 'utf8')).toBe('stay here\n');
  });

  it('leaves no temp files after a successful multi-file patch and rolls back on mid-commit abort', async () => {
    const okAdd = path.join(rootDir, 'ok-add.txt');
    const okUpdate = path.join(rootDir, 'ok-update.txt');
    fs.writeFileSync(okUpdate, 'before\n');

    const okPatch = `*** Begin Patch
*** Add File: ok-add.txt
+hello
*** Update File: ok-update.txt
@@
-before
+after
*** End Patch`;

    const okResult = await tool
      .build({ patch_text: okPatch })
      .execute({ abortSignal: new AbortController().signal });
    expect(okResult.error).toBeUndefined();
    expect(fs.readFileSync(okAdd, 'utf8')).toBe('hello\n');
    expect(fs.readFileSync(okUpdate, 'utf8')).toBe('after\n');
    expect(
      listFilesRecursively(rootDir).filter((p) => p.endsWith('.tmp')),
    ).toEqual([]);

    const controller = new AbortController();
    const abortAdd = path.join(rootDir, 'abort-add.txt');
    const abortSecond = path.join(rootDir, 'abort-second.txt');
    fs.writeFileSync(abortSecond, 'unchanged\n');

    const baseFs = new StandardFileSystemService();
    const abortingFs: FileSystemService = {
      getCapabilities: () => baseFs.getCapabilities(),
      stat: (p) => baseFs.stat(p),
      exists: (p) => baseFs.exists(p),
      mkdir: (p, opts) => baseFs.mkdir(p, opts),
      readTextFile: (p) => baseFs.readTextFile(p),
      deleteFile: (p) => baseFs.deleteFile(p),
      writeTextFile: async (p, c) => {
        await baseFs.writeTextFile(p, c);
        if (p === abortAdd) {
          controller.abort();
        }
      },
    };
    const abortConfig = createConfigWithFs(abortingFs);

    const abortPatch = `*** Begin Patch
*** Add File: abort-add.txt
+temporary
*** Update File: abort-second.txt
@@
-unchanged
+should never happen
*** End Patch`;

    const abortResult = await new ApplyPatchTool(
      abortConfig,
      createMockMessageBus(),
    )
      .build({ patch_text: abortPatch })
      .execute({ abortSignal: controller.signal });

    expect(abortResult.error?.message).toBe('Patch aborted');
    expect((abortResult.data as ApplyPatchFailureData).rolledBack).toBe(true);
    expect(fs.existsSync(abortAdd)).toBe(false);
    expect(fs.readFileSync(abortSecond, 'utf8')).toBe('unchanged\n');
    expect(
      listFilesRecursively(rootDir).filter((p) => p.endsWith('.tmp')),
    ).toEqual([]);
  });

  it('rolls back a mutation when the backend mutates and then rejects', async () => {
    const targetPath = path.join(rootDir, 'indeterminate.txt');
    fs.writeFileSync(targetPath, 'original\n');

    const baseFs = new StandardFileSystemService();
    let failedOnce = false;
    const flakyFs: FileSystemService = {
      getCapabilities: () => baseFs.getCapabilities(),
      stat: (p) => baseFs.stat(p),
      exists: (p) => baseFs.exists(p),
      mkdir: (p, opts) => baseFs.mkdir(p, opts),
      readTextFile: (p) => baseFs.readTextFile(p),
      deleteFile: (p) => baseFs.deleteFile(p),
      writeTextFile: async (p, c) => {
        await baseFs.writeTextFile(p, c);
        if (!failedOnce && p === targetPath) {
          failedOnce = true;
          throw new Error('simulated post-write failure');
        }
      },
    };
    const flakyConfig = createConfigWithFs(flakyFs);

    const patch = `*** Begin Patch
*** Update File: indeterminate.txt
@@
-original
+corrupted
*** End Patch`;

    const result = await new ApplyPatchTool(flakyConfig, createMockMessageBus())
      .build({ patch_text: patch })
      .execute({ abortSignal: new AbortController().signal });

    expect(result.error?.message).toContain('simulated post-write failure');
    expect((result.data as ApplyPatchFailureData).rolledBack).toBe(true);
    expect(fs.readFileSync(targetPath, 'utf8')).toBe('original\n');
  });

  it('rolls back when abort fires during the final commit mutation', async () => {
    const targetPath = path.join(rootDir, 'last-abort.txt');
    fs.writeFileSync(targetPath, 'original\n');
    const controller = new AbortController();

    const baseFs = new StandardFileSystemService();
    const abortLastFs: FileSystemService = {
      getCapabilities: () => baseFs.getCapabilities(),
      stat: (p) => baseFs.stat(p),
      exists: (p) => baseFs.exists(p),
      mkdir: (p, opts) => baseFs.mkdir(p, opts),
      readTextFile: (p) => baseFs.readTextFile(p),
      deleteFile: (p) => baseFs.deleteFile(p),
      writeTextFile: async (p, c) => {
        await baseFs.writeTextFile(p, c);
        if (p === targetPath) {
          controller.abort();
        }
      },
    };
    const abortConfig = createConfigWithFs(abortLastFs);

    const patch = `*** Begin Patch
*** Update File: last-abort.txt
@@
-original
+updated
*** End Patch`;

    const result = await new ApplyPatchTool(abortConfig, createMockMessageBus())
      .build({ patch_text: patch })
      .execute({ abortSignal: controller.signal });

    expect(result.error?.message).toBe('Patch aborted');
    expect((result.data as ApplyPatchFailureData).rolledBack).toBe(true);
    expect(fs.readFileSync(targetPath, 'utf8')).toBe('original\n');
  });

  it('restores move source when deleteFile reports ENOENT and a later operation fails', async () => {
    const srcPath = path.join(rootDir, 'src-move.txt');
    const dstPath = path.join(rootDir, 'dst-move.txt');
    const failPath = path.join(rootDir, 'fail-later.txt');
    fs.writeFileSync(srcPath, 'move me\n');
    fs.writeFileSync(failPath, 'keep me\n');

    const baseFs = new StandardFileSystemService();
    let deleteCount = 0;
    const enoentMoveFs: FileSystemService = {
      getCapabilities: () => baseFs.getCapabilities(),
      stat: (p) => baseFs.stat(p),
      exists: (p) => baseFs.exists(p),
      mkdir: (p, opts) => baseFs.mkdir(p, opts),
      readTextFile: (p) => baseFs.readTextFile(p),
      deleteFile: async (p) => {
        if (p === srcPath && deleteCount++ === 0) {
          await baseFs.deleteFile(p);
          const err = new Error('ENOENT') as NodeJS.ErrnoException;
          err.code = 'ENOENT';
          throw err;
        }
        return baseFs.deleteFile(p);
      },
      writeTextFile: async (p, c) => {
        if (p === failPath && !c.includes('keep me')) {
          throw new Error('later write failed');
        }
        return baseFs.writeTextFile(p, c);
      },
    };
    const moveConfig = createConfigWithFs(enoentMoveFs);

    const patch = `*** Begin Patch
*** Update File: src-move.txt
*** Move to: dst-move.txt
@@
-move me
+moved
*** Update File: fail-later.txt
@@
-keep me
+changed
*** End Patch`;

    const result = await new ApplyPatchTool(moveConfig, createMockMessageBus())
      .build({ patch_text: patch })
      .execute({ abortSignal: new AbortController().signal });

    expect(result.error?.message).toContain('later write failed');
    expect((result.data as ApplyPatchFailureData).rolledBack).toBe(true);
    expect(fs.existsSync(dstPath)).toBe(false);
    expect(fs.readFileSync(srcPath, 'utf8')).toBe('move me\n');
    expect(fs.readFileSync(failPath, 'utf8')).toBe('keep me\n');
  });
});
