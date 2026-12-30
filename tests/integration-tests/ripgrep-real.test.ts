import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import {
  RipGrepTool,
  resolveRipgrepPath,
} from '../../packages/core/src/tools/ripGrep.js';
import { Config } from '../../packages/core/src/config/config.js';
import { WorkspaceContext } from '../../packages/core/src/utils/workspaceContext.js';
import { StandardFileSystemService } from '../../packages/core/src/services/fileSystemService.js';
import { createMockMessageBus } from '../../packages/core/src/test-utils/mock-message-bus.js';

// Mock Config to provide necessary context
class MockConfig {
  constructor(private targetDir: string) {}

  getTargetDir() {
    return this.targetDir;
  }

  getFileSystemService() {
    return new StandardFileSystemService();
  }

  getWorkspaceContext() {
    return new WorkspaceContext(this.targetDir, [this.targetDir]);
  }

  getDebugMode() {
    return true;
  }

  getFileFilteringRespectGitIgnore() {
    return true;
  }

  getFileFilteringRespectM31aIgnore() {
    return true;
  }

  getFileFilteringOptions() {
    return {
      respectGitIgnore: true,
      respectM31aIgnore: true,
      customIgnoreFilePaths: [],
    };
  }

  validatePathAccess() {
    return null;
  }

  async getRipgrepPath() {
    return resolveRipgrepPath();
  }
}

describe('ripgrep-real-direct', () => {
  let tempDir: string;
  let tool: RipGrepTool;

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ripgrep-real-test-'));

    // Create test files
    await fs.writeFile(path.join(tempDir, 'file1.txt'), 'hello world\n');
    await fs.mkdir(path.join(tempDir, 'subdir'));
    await fs.writeFile(
      path.join(tempDir, 'subdir', 'file2.txt'),
      'hello universe\n',
    );
    await fs.writeFile(path.join(tempDir, 'file3.txt'), 'goodbye moon\n');

    const config = new MockConfig(tempDir) as unknown as Config;
    tool = new RipGrepTool(config, createMockMessageBus());
  });

  afterAll(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('should find matches using the real ripgrep binary', async () => {
    const invocation = tool.build({ pattern: 'hello' });
    const result = await invocation.execute({
      abortSignal: new AbortController().signal,
    });

    expect(result.llmContent).toContain('Found 2 matches');
    expect(result.llmContent).toContain('file1.txt');
    expect(result.llmContent).toContain('L1: hello world');
    expect(result.llmContent).toContain('subdir'); // Should show path
    expect(result.llmContent).toContain('file2.txt');
    expect(result.llmContent).toContain('L1: hello universe');

    expect(result.llmContent).not.toContain('goodbye moon');
  });

  it('should handle no matches correctly', async () => {
    const invocation = tool.build({ pattern: 'nonexistent_pattern_123' });
    const result = await invocation.execute({
      abortSignal: new AbortController().signal,
    });

    expect(result.llmContent).toContain('No matches found');
  });

  it('should respect include filters', async () => {
    // Create a .js file
    await fs.writeFile(
      path.join(tempDir, 'script.js'),
      'console.log("hello");\n',
    );

    const invocation = tool.build({
      pattern: 'hello',
      include_pattern: '*.js',
    });
    const result = await invocation.execute({
      abortSignal: new AbortController().signal,
    });

    expect(result.llmContent).toContain('Found 1 match');
    expect(result.llmContent).toContain('script.js');
    expect(result.llmContent).not.toContain('file1.txt');
  });

  it('should support context parameters', async () => {
    // Create a file with multiple lines
    await fs.writeFile(
      path.join(tempDir, 'context.txt'),
      'line1\nline2\nline3 match\nline4\nline5\n',
    );

    const invocation = tool.build({
      pattern: 'match',
      context: 1,
    });
    const result = await invocation.execute({
      abortSignal: new AbortController().signal,
    });

    expect(result.llmContent).toContain('Found 1 match');
    expect(result.llmContent).toContain('context.txt');
    expect(result.llmContent).toContain('L2- line2');
    expect(result.llmContent).toContain('L3: line3 match');
    expect(result.llmContent).toContain('L4- line4');
  });

  it('preserves matches from non-UTF-8 content lines (bytes JSON field)', async () => {
    // ripgrep emits base64 `bytes` instead of `text` for lines that are not
    // valid UTF-8; those confirmed matches must not be silently dropped.
    await fs.writeFile(
      path.join(tempDir, 'binary-line.txt'),
      Buffer.from([
        0x62, 0x61, 0x64, 0x20, 0xff, 0xfe, 0x20, 0x6e, 0x65, 0x65, 0x64, 0x6c,
        0x65, 0x0a,
      ]),
    );
    const invocation = tool.build({ pattern: 'needle' });
    const result = await invocation.execute({
      abortSignal: new AbortController().signal,
    });
    expect(result.llmContent).toContain('Found 1 match');
    expect(result.llmContent).toContain('needle');
    expect(result.llmContent).toContain('binary-line.txt');
  });

  it.skipIf(process.platform === 'win32')(
    'finds matches in files with invalid UTF-8 filenames (path.bytes)',
    async () => {
      // Filename byte 0xFF is not valid UTF-8 on POSIX; ripgrep reports such
      // paths as base64 `path.bytes` instead of `path.text`. Build the path
      // from raw bytes (never via a JS string) so the on-disk name is
      // genuinely non-UTF-8 rather than a replacement-char substitute.
      const badNameBytes = Buffer.from([
        0x62, 0x61, 0x64, 0x2d, 0xff, 0x2d, 0x6e, 0x61, 0x6d, 0x65, 0x2e, 0x74,
        0x78, 0x74,
      ]); // "bad-<0xFF>-name.txt"
      const badPath = Buffer.concat([
        Buffer.from(tempDir, 'utf8'),
        Buffer.from(path.sep, 'utf8'),
        badNameBytes,
      ]);
      try {
        await fs.writeFile(badPath, 'needle in bad name file\n');

        const invocation = tool.build({ pattern: 'needle in bad name file' });
        const result = await invocation.execute({
          abortSignal: new AbortController().signal,
        });

        expect(result.llmContent).toContain('Found 1 match');
        expect(result.llmContent).toContain('needle in bad name file');
        expect(result.llmContent).not.toContain('No matches found');
        const display = result.returnDisplay as {
          summary?: string;
          outcome?: string;
          matches?: unknown[];
          diagnostics?: { finalMatchCount?: number };
        };
        expect(display.matches).toHaveLength(1);
        expect(display.diagnostics?.finalMatchCount).toBe(1);
        expect(display.summary).toContain('Found 1 match');
        // The displayed (lossy-decoded) path cannot round-trip to the raw
        // 0xFF filename, so the enrichment pass over that path fails and is
        // reported incomplete -- while the confirmed first-pass match is
        // preserved (never a false "No matches found").
        expect(display.outcome).toBe('enrichment_incomplete');
      } finally {
        await fs.rm(badPath, { force: true });
      }
    },
  );

  it('finds matches in unicode paths and paths with spaces', async () => {
    const spacedDir = path.join(tempDir, 'dir with spaces');
    await fs.mkdir(spacedDir, { recursive: true });
    await fs.writeFile(
      path.join(spacedDir, 'café-日本.txt'),
      'unicode needle content\n',
    );
    const invocation = tool.build({ pattern: 'unicode needle' });
    const result = await invocation.execute({
      abortSignal: new AbortController().signal,
    });
    expect(result.llmContent).toContain('Found 1 match');
    expect(result.llmContent).toContain('unicode needle content');
  });

  it('adds automatic context for a single match without losing it', async () => {
    await fs.writeFile(
      path.join(tempDir, 'autoctx.txt'),
      'ctx1\nctx2\nthe needle here\nctx4\nctx5\n',
    );
    const invocation = tool.build({ pattern: 'needle here' });
    const result = await invocation.execute({
      abortSignal: new AbortController().signal,
    });
    expect(result.llmContent).toContain('Found 1 match');
    expect(result.llmContent).toContain('L3: the needle here');
    expect(result.llmContent).toContain('L2- ctx2');
    expect(result.llmContent).toContain('L4- ctx4');
  });

  it('reports structured outcomes for found and missing patterns', async () => {
    const found = await tool
      .build({ pattern: 'hello' })
      .execute({ abortSignal: new AbortController().signal });
    const foundDisplay = found.returnDisplay as {
      outcome?: string;
      diagnostics?: { finalMatchCount?: number };
    };
    expect(foundDisplay.outcome).toBe('matches_found');
    expect(foundDisplay.diagnostics?.finalMatchCount).toBeGreaterThan(0);

    const missing = await tool
      .build({ pattern: 'definitely_absent_pattern_xyz' })
      .execute({ abortSignal: new AbortController().signal });
    const missingDisplay = missing.returnDisplay as { outcome?: string };
    expect(missingDisplay.outcome).toBe('no_matches');
    expect(missingDisplay.outcome).not.toBe('matches_filtered');
  });
});
