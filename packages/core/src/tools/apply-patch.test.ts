import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ApplyPatchTool,
  parsePatchText,
  deriveUpdatedContent,
} from './apply-patch.js';
import { createMockMessageBus } from '../test-utils/mock-message-bus.js';
import { createMockWorkspaceContext } from '../test-utils/mockWorkspaceContext.js';
import { StandardFileSystemService } from '../services/fileSystemService.js';
import { ApprovalMode } from '../policy/types.js';
import { resolveToRealPath } from '../utils/paths.js';
import type { Config } from '../config/config.js';
import { UTF8_BOM } from '../utils/bom.js';

describe('ApplyPatchTool', () => {
  let rootDir: string;
  let mockConfig: Config;
  let tool: ApplyPatchTool;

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

  it('executes add, update+move, and delete operations atomically across files', async () => {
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
});
