import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../config/config.js';
import { DEFAULT_FILE_FILTERING_OPTIONS } from '../config/constants.js';
import { DEFAULT_M31A_MODEL } from '../config/models.js';
import { TopicState } from '../config/topicState.js';
import { ApprovalMode } from '../policy/types.js';
import { PromptProvider } from '../prompts/promptProvider.js';
import { FileDiscoveryService } from '../services/fileDiscoveryService.js';
import {
  StandardFileSystemService,
  type FileSystemService,
} from '../services/fileSystemService.js';
import { NoopSandboxManager } from '../services/sandboxManager.js';
import { SandboxedFileSystemService } from '../services/sandboxedFileSystemService.js';
import { createMockMessageBus } from '../test-utils/mock-message-bus.js';
import { createMockWorkspaceContext } from '../test-utils/mockWorkspaceContext.js';
import { isSubpath } from '../utils/paths.js';
import { DEFAULT_MAX_GLOB_RESULTS } from '../sandbox/utils/sandboxGlob.js';
import { GlobTool } from './glob.js';
import { GrepTool } from './grep.js';
import { LSTool } from './ls.js';
import { ReadManyFilesTool } from './read-many-files.js';
import { RipGrepTool } from './ripGrep.js';
import { ToolErrorType } from './tool-error.js';
import { GLOB_TOOL_NAME, GREP_TOOL_NAME, LS_TOOL_NAME } from './tool-names.js';
import { ToolRegistry } from './tool-registry.js';
import { canExecuteCliSearchOnBackend } from './tool-capabilities.js';

function createTextOnlyBackend(): FileSystemService {
  return {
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
    readTextFile: vi.fn(async () => 'hello'),
    writeTextFile: vi.fn(async () => {}),
  };
}

function createGlobOnlyBackend(
  globImpl: FileSystemService['glob'],
): FileSystemService {
  return {
    getCapabilities: () => ({
      text: true,
      binary: false,
      stat: false,
      readdir: false,
      mkdir: false,
      glob: true,
      delete: false,
      realpath: false,
      write: false,
      execute: false,
    }),
    readTextFile: vi.fn(async () => 'match-token'),
    writeTextFile: vi.fn(async () => {}),
    glob: globImpl,
  };
}

function createTestConfig(
  rootDirs: string[],
  fsService: FileSystemService,
  options?: { sandboxManager?: Config['sandboxManager'] },
): Config {
  const primary = rootDirs[0];
  const workspaceContext = createMockWorkspaceContext(
    primary,
    rootDirs.slice(1),
  );
  const fileDiscovery = new FileDiscoveryService(primary);
  return {
    sandboxManager: options?.sandboxManager ?? new NoopSandboxManager(),
    getTargetDir: () => primary,
    getProjectRoot: () => primary,
    getWorkspaceContext: () => workspaceContext,
    getFileService: () => fileDiscovery,
    getFileSystemService: () => fsService,
    getFileFilteringOptions: () => DEFAULT_FILE_FILTERING_OPTIONS,
    getFileExclusions: () => ({
      getGlobExcludes: () => [],
      getReadManyFilesExcludes: () => [],
    }),
    getApprovalMode: () => ApprovalMode.DEFAULT,
    getExcludeTools: () => new Set<string>(),
    getMainAgentTools: () => undefined,
    getMcpClientManager: () => undefined,
    isTopicUpdateNarrationEnabled: () => false,
    isInteractive: () => true,
    isInteractiveShellEnabled: () => true,
    getEnableShellOutputEfficiency: () => true,
    getSandboxEnabled: () => false,
    getSkillManager: () => ({ getSkills: () => [] }),
    getProjectProfile: () => undefined,
    getActiveModel: () => DEFAULT_M31A_MODEL,
    getAgentRegistry: () => ({
      getAllDefinitions: () => [],
      getDefinition: () => undefined,
    }),
    getApprovedPlanPath: () => undefined,
    isTrackerEnabled: () => false,
    getDebugMode: () => false,
    topicState: new TopicState(),
    storage: {
      getProjectTempDir: () => path.join(primary, '.tmp'),
      getPlansDir: () => path.join(primary, '.plans'),
      getProjectMemoryDir: () => path.join(primary, '.memory'),
      getProjectTempTrackerDir: () => path.join(primary, '.tracker'),
    },
    validatePathAccess: (candidate: string) =>
      rootDirs.some(
        (root) =>
          isSubpath(root, candidate) ||
          path.resolve(candidate) === path.resolve(root),
      )
        ? null
        : `Path not in workspace: ${candidate}`,
  } as unknown as Config;
}

describe('discovery tool capability gating and error classification', () => {
  const tempDirs: string[] = [];
  const abortSignal = new AbortController().signal;

  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(
      tempDirs
        .splice(0)
        .map((dir) => fs.rm(dir, { recursive: true, force: true })),
    );
  });

  async function makeTempDir(prefix: string): Promise<string> {
    const raw = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
    const real = await fs.realpath(raw);
    tempDirs.push(real);
    return real;
  }

  it('hides glob, list_directory, and grep_search from ToolRegistry and PromptProvider on text-only backends', async () => {
    const root = await makeTempDir('m31a-cap-textonly-');
    const backend = createTextOnlyBackend();
    const config = createTestConfig([root], backend);
    const bus = createMockMessageBus();
    const registry = new ToolRegistry(config, bus, true);

    registry.registerTool(new GlobTool(config, bus));
    registry.registerTool(new LSTool(config, bus));
    registry.registerTool(new GrepTool(config, bus));
    registry.registerTool(new RipGrepTool(config, bus));

    expect(registry.getAllToolNames()).not.toContain(GLOB_TOOL_NAME);
    expect(registry.getAllToolNames()).not.toContain(LS_TOOL_NAME);
    expect(registry.getAllToolNames()).not.toContain(GREP_TOOL_NAME);
    expect(registry.getFunctionDeclarations().map((d) => d.name)).not.toContain(
      GLOB_TOOL_NAME,
    );
    expect(registry.getFunctionDeclarations().map((d) => d.name)).not.toContain(
      LS_TOOL_NAME,
    );
    expect(registry.getFunctionDeclarations().map((d) => d.name)).not.toContain(
      GREP_TOOL_NAME,
    );
    expect(registry.getTool(GLOB_TOOL_NAME)).toBeUndefined();
    expect(registry.getTool(LS_TOOL_NAME)).toBeUndefined();
    expect(registry.getTool(GREP_TOOL_NAME)).toBeUndefined();

    const prompt = new PromptProvider().getCoreSystemPrompt({
      config,
      toolRegistry: registry,
    } as unknown as Parameters<PromptProvider['getCoreSystemPrompt']>[0]);

    expect(prompt).not.toContain(
      'utilize search tools like grep_search and glob',
    );
    expect(prompt).toContain(
      'use only the available read and discovery tools for this workspace backend.',
    );
  });

  it('dynamically updates tool availability when the filesystem backend changes', async () => {
    const root = await makeTempDir('m31a-cap-switch-');
    let currentBackend: FileSystemService = new StandardFileSystemService();
    const config = createTestConfig([root], currentBackend);
    Object.defineProperty(config, 'getFileSystemService', {
      value: () => currentBackend,
    });
    const bus = createMockMessageBus();
    const registry = new ToolRegistry(config, bus, true);

    registry.registerTool(new GlobTool(config, bus));
    registry.registerTool(new LSTool(config, bus));
    registry.registerTool(new GrepTool(config, bus));

    // Standard host FS exposes all three
    expect(registry.getAllToolNames()).toEqual(
      expect.arrayContaining([GLOB_TOOL_NAME, LS_TOOL_NAME, GREP_TOOL_NAME]),
    );

    // Switch to sandbox manager without __glob support
    const noGlobSandbox = new NoopSandboxManager({ workspace: root });
    currentBackend = new SandboxedFileSystemService(noGlobSandbox, root);
    expect(registry.getAllToolNames()).not.toContain(GLOB_TOOL_NAME);
    expect(registry.getAllToolNames()).not.toContain(LS_TOOL_NAME);

    // Switch to custom backend supporting glob only (no stat/readdir/execute)
    currentBackend = createGlobOnlyBackend(async () => []);
    expect(registry.getAllToolNames()).toContain(GLOB_TOOL_NAME);
    expect(registry.getAllToolNames()).not.toContain(LS_TOOL_NAME);
    expect(registry.getAllToolNames()).toContain(GREP_TOOL_NAME);
  });

  it('does not treat NoopSandboxManager as CLI search execution capability', async () => {
    const root = await makeTempDir('m31a-noop-sandbox-');
    const textOnly = createTextOnlyBackend();
    const config = createTestConfig([root], textOnly, {
      sandboxManager: new NoopSandboxManager({ workspace: root }),
    });

    expect(canExecuteCliSearchOnBackend(config, textOnly, root)).toBe(false);

    const bus = createMockMessageBus();
    const ripGrepRes = await new RipGrepTool(config, bus)
      .build({ pattern: 'secret' })
      .execute({ abortSignal });
    expect(ripGrepRes.error?.type).toBe(
      ToolErrorType.UNSUPPORTED_BACKEND_CAPABILITY,
    );

    const grepRes = await new GrepTool(config, bus)
      .build({ pattern: 'secret' })
      .execute({ abortSignal });
    expect(grepRes.error?.type).toBe(
      ToolErrorType.UNSUPPORTED_BACKEND_CAPABILITY,
    );
  });

  it('classifies unsupported backend errors distinctly across glob, ls, and read_many_files', async () => {
    const root = await makeTempDir('m31a-err-type-');
    const textOnly = createTextOnlyBackend();
    const config = createTestConfig([root], textOnly);
    const bus = createMockMessageBus();

    const globRes = await new GlobTool(config, bus)
      .build({ pattern: '**/*' })
      .execute({ abortSignal });
    expect(globRes.error?.type).toBe(
      ToolErrorType.UNSUPPORTED_BACKEND_CAPABILITY,
    );

    const lsRes = await new LSTool(config, bus)
      .build({ dir_path: root })
      .execute({ abortSignal });
    expect(lsRes.error?.type).toBe(
      ToolErrorType.UNSUPPORTED_BACKEND_CAPABILITY,
    );

    const readManyRes = await new ReadManyFilesTool(config, bus)
      .build({ include: ['**/*.ts'] })
      .execute({ abortSignal });
    expect(readManyRes.error?.type).toBe(
      ToolErrorType.UNSUPPORTED_BACKEND_CAPABILITY,
    );
  });

  it('withholds glob in multi-workspace setups when any workspace root lacks glob capability', async () => {
    const ws1 = await makeTempDir('m31a-multi-ws1-');
    const ws2 = await makeTempDir('m31a-multi-ws2-');
    const base = new StandardFileSystemService();
    const mixedBackend: FileSystemService = {
      getCapabilities: (filePath) => ({
        ...base.getCapabilities(),
        glob: !isSubpath(ws2, filePath) && path.resolve(filePath) !== ws2,
      }),
      readTextFile: (p) => base.readTextFile(p),
      writeTextFile: (p, c) => base.writeTextFile(p, c),
      glob: (patterns, opts) => base.glob(patterns, opts),
      stat: (p) => base.stat(p),
      readDir: (p) => base.readDir(p),
      resolveRealPath: (p) => base.resolveRealPath(p),
      exists: (p) => base.exists(p),
    };

    const config = createTestConfig([ws1, ws2], mixedBackend);
    const bus = createMockMessageBus();
    const registry = new ToolRegistry(config, bus, true);
    registry.registerTool(new GlobTool(config, bus));

    expect(registry.getAllToolNames()).not.toContain(GLOB_TOOL_NAME);
  });

  it('searches across multiple workspace roots on standard filesystem', async () => {
    const ws1 = await makeTempDir('m31a-glob-multi1-');
    const ws2 = await makeTempDir('m31a-glob-multi2-');
    const f1 = path.join(ws1, 'alpha.spec.ts');
    const f2 = path.join(ws2, 'beta.spec.ts');
    await fs.writeFile(f1, 'export const a = 1;\n');
    await fs.writeFile(f2, 'export const b = 2;\n');

    const config = createTestConfig(
      [ws1, ws2],
      new StandardFileSystemService(),
    );
    const result = await new GlobTool(config, createMockMessageBus())
      .build({ pattern: '*.spec.ts' })
      .execute({ abortSignal });

    expect(result.error).toBeUndefined();
    expect(result.llmContent).toContain(f1);
    expect(result.llmContent).toContain(f2);
    expect(result.llmContent).toContain('across 2 workspace directories');
  });

  it('caps GlobTool output to DEFAULT_MAX_GLOB_RESULTS for large result sets', async () => {
    const root = await makeTempDir('m31a-glob-cap-');
    const total = DEFAULT_MAX_GLOB_RESULTS + 25;
    const now = Date.now();
    const fakeEntries = Array.from({ length: total }, (_, i) => ({
      fullPath: path.join(root, `file-${String(i).padStart(4, '0')}.ts`),
      mtimeMs: now - i,
    }));
    const backend = createGlobOnlyBackend(async () => fakeEntries);
    const config = createTestConfig([root], backend);

    const result = await new GlobTool(config, createMockMessageBus())
      .build({ pattern: '*.ts' })
      .execute({ abortSignal });

    expect(result.error).toBeUndefined();
    expect(result.llmContent).toContain(`Found ${total} file(s)`);
    expect(result.llmContent).toContain(
      `showing first ${DEFAULT_MAX_GLOB_RESULTS} of ${total}`,
    );
    expect(result.llmContent).toContain('file-0000.ts');
    expect(result.llmContent).not.toContain(`file-${total - 1}.ts`);
  });

  it('surfaces backend truncation metadata in GlobTool output', async () => {
    const root = await makeTempDir('m31a-glob-backend-trunc-');
    const keptFile = path.join(root, 'kept.ts');
    const backend = createGlobOnlyBackend(async (_patterns, opts) => {
      opts.onResultMetadata?.({ truncated: true });
      return [{ fullPath: keptFile, mtimeMs: Date.now() }];
    });
    const config = createTestConfig([root], backend);

    const result = await new GlobTool(config, createMockMessageBus())
      .build({ pattern: '*.ts' })
      .execute({ abortSignal });

    expect(result.error).toBeUndefined();
    expect(result.llmContent).toContain(keptFile);
    expect(result.llmContent).toContain('backend discovery limit was reached');
    expect(result.returnDisplay).toContain('backend truncated');
  });
});
