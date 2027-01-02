import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, type ReactElement } from 'react';
import {
  ApprovalMode,
  AuthType,
  DiscoveredMCPTool,
  MCPDiscoveryState,
  MCPServerStatus,
  MCPOAuthTokenStorage,
  mcpServerRequiresOAuth,
  type Config,
} from '@m31a/core';
import { renderWithProviders } from '../../test-utils/render.js';
import { waitFor } from '../../test-utils/async.js';
import { createMockSettings } from '../../test-utils/settings.js';
import { McpServerEnablementManager } from '../../config/mcp/mcpServerEnablement.js';
import { Sidebar } from './Sidebar.js';

const mcpStatusMap = vi.hoisted(() => new Map<string, MCPServerStatus>());

vi.mock('@m31a/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@m31a/core')>();
  return {
    ...actual,
    getMCPServerStatus: vi.fn(
      (serverName: string) =>
        mcpStatusMap.get(serverName) ?? MCPServerStatus.DISCONNECTED,
    ),
  };
});

const FIXED_START_TIME = new Date('2026-12-16T10:00:00.000Z');

function createFakeTool(serverName: string, name: string): DiscoveredMCPTool {
  const instance = Object.create(
    DiscoveredMCPTool.prototype,
  ) as DiscoveredMCPTool;
  Object.defineProperty(instance, 'serverName', { value: serverName });
  Object.defineProperty(instance, 'name', { value: name });
  return instance;
}

function createSessionStats({
  promptCount = 2,
  lastPromptTokenCount = 4200,
  input = 3200,
  candidates = 1000,
  total = 4200,
  thoughts = 650,
  linesAdded = 24,
  linesRemoved = 8,
}: {
  promptCount?: number;
  lastPromptTokenCount?: number;
  input?: number;
  candidates?: number;
  total?: number;
  thoughts?: number;
  linesAdded?: number;
  linesRemoved?: number;
} = {}) {
  return {
    sessionId: '12345678-abcd-ef00',
    sessionStartTime: FIXED_START_TIME,
    promptCount,
    lastPromptTokenCount,
    metrics: {
      models: (total > 0
        ? {
            'nvidia/nemotron-3-ultra-550b-a55b': {
              api: {
                totalRequests: promptCount,
                totalErrors: 0,
                totalLatencyMs: 420,
              },
              tokens: {
                input,
                prompt: input,
                candidates,
                total,
                cached: 0,
                thoughts,
                tool: 0,
              },
              roles: {},
            },
          }
        : {}) as Record<
        string,
        {
          api: {
            totalRequests: number;
            totalErrors: number;
            totalLatencyMs: number;
          };
          tokens: {
            input: number;
            prompt: number;
            candidates: number;
            total: number;
            cached: number;
            thoughts: number;
            tool: number;
          };
          roles: Record<string, never>;
        }
      >,
      tools: {
        totalCalls: 0,
        totalSuccess: 0,
        totalFail: 0,
        totalDurationMs: 0,
        totalDecisions: { accept: 0, reject: 0, modify: 0, auto_accept: 0 },
        byName: {},
      },
      files: {
        totalLinesAdded: linesAdded,
        totalLinesRemoved: linesRemoved,
      },
    },
  };
}

function createMockConfig(overrides: Record<string, unknown> = {}): Config {
  return {
    getTargetDir: () => '/home/dev/workspace/M31A',
    getDebugMode: () => false,
    getModel: () => 'nvidia/nemotron-3-ultra-550b-a55b',
    isTrustedFolder: () => true,
    getMcpClientManager: () => undefined,
    getMcpServers: () => ({}),
    getPromptRegistry: () => ({ getAllPrompts: () => [] }),
    getExtensionRegistryURI: () => undefined,
    getContentGeneratorConfig: () => ({ authType: AuthType.USE_NVIDIA_NIM }),
    getSandboxEnabled: () => false,
    getSessionId: () => '12345678-abcd-ef00',
    getSkillManager: () => ({
      getSkills: () => [],
      getDisplayableSkills: () => [],
    }),
    toolRegistry: { getAllTools: () => [] },
    ...overrides,
  } as unknown as Config;
}

async function renderSettled(
  node: ReactElement,
  options: Parameters<typeof renderWithProviders>[1],
) {
  let result!: Awaited<ReturnType<typeof renderWithProviders>>;
  await act(async () => {
    result = await renderWithProviders(node, options);
    await new Promise<void>((resolve) => setImmediate(resolve));
  });
  return result;
}

describe('<Sidebar /> visual snapshots', () => {
  beforeEach(() => {
    mcpStatusMap.clear();
    mcpServerRequiresOAuth.clear();
    vi.stubEnv('NVIDIA_API_KEY', '');
    vi.stubEnv('GROQ_API_KEY', '');
    vi.stubEnv('OPENROUTER_API_KEY', '');
    vi.stubEnv('TOKENROUTER_API_KEY', '');
    vi.stubEnv('ORCAROUTER_API_KEY', '');
    vi.stubEnv('RAPIDROUTER_API_KEY', '');
    vi.stubEnv('FREEAI_API_KEY', '');
    vi.stubEnv('CLOUDFLARE_API_TOKEN', '');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', '');
    vi.stubEnv('M31A_REDUCED_MOTION', '');
    vi.stubEnv('M31A_SYSTEM_MD', '');
    vi.spyOn(McpServerEnablementManager, 'getInstance').mockReturnValue({
      getDisplayState: vi.fn().mockResolvedValue({
        enabled: true,
        isSessionDisabled: false,
        isPersistentDisabled: false,
      }),
    } as unknown as McpServerEnablementManager);
    vi.spyOn(
      MCPOAuthTokenStorage.prototype,
      'getCredentials',
    ).mockResolvedValue(null);
  });

  afterEach(() => {
    mcpServerRequiresOAuth.clear();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('matches full sidebar snapshot with active session telemetry and MCP', async () => {
    vi.stubEnv('NVIDIA_API_KEY', 'test-placeholder-nim-key');
    mcpStatusMap.set('github', MCPServerStatus.CONNECTED);

    const servers = { github: { url: 'https://mcp.example.invalid/github' } };
    const manager = {
      getDiscoveryState: () => MCPDiscoveryState.COMPLETED,
      getMcpServerCount: () => 1,
      getMcpServers: () => servers,
      getBlockedMcpServers: () => [],
      getAllResources: () => [],
      getToolInvocationCount: () => 2,
      getLastError: () => undefined,
    };
    const tools = [createFakeTool('github', 'search')];
    const config = createMockConfig({
      getMcpServers: () => servers,
      getMcpClientManager: () => manager,
      toolRegistry: { getAllTools: () => tools },
    });

    const renderResult = await renderSettled(<Sidebar width={36} />, {
      config,
      settings: createMockSettings({
        mcpServers: servers,
        ui: {
          sidebar: {
            items: [
              'workspace',
              'git-branch',
              'model-name',
              'context-used',
              'token-count',
              'session-id',
              'mcp-status',
            ],
          },
        },
      }),
      uiState: {
        currentModel: 'nvidia/nemotron-3-ultra-550b-a55b',
        branchName: 'feat/ui-snapshot-coverage',
        terminalHeight: 40,
        m31aMdFileCount: 1,
        contextFileNames: ['M31A.md'],
        history: [
          { id: 1, type: 'user', text: 'Audit UI snapshots' },
          { id: 2, type: 'm31a', text: 'Starting audit.' },
        ],
        sessionStats: createSessionStats(),
        showApprovalModeIndicator: ApprovalMode.AUTO_EDIT,
      },
    });

    await act(async () => {
      await new Promise<void>((resolve) => setImmediate(resolve));
    });
    await waitFor(() => {
      expect(renderResult.lastFrame()).toContain('1/1 connected');
    });
    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches compact sidebar snapshot with provider summary and tokens', async () => {
    vi.stubEnv('NVIDIA_API_KEY', 'test-placeholder-nim-key');
    vi.stubEnv('OPENROUTER_API_KEY', 'test-placeholder-or-key');

    const renderResult = await renderWithProviders(
      <Sidebar width={32} compact />,
      {
        config: createMockConfig(),
        settings: createMockSettings({
          ui: {
            sidebar: {
              items: [
                'workspace',
                'model-name',
                'context-used',
                'token-count',
                'session-id',
              ],
            },
          },
        }),
        uiState: {
          currentModel: 'nvidia/nemotron-3-ultra-550b-a55b',
          branchName: 'master',
          terminalHeight: 24,
          history: [{ id: 1, type: 'user', text: 'hi' }],
          sessionStats: createSessionStats(),
        },
      },
    );

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches narrow terminal sidebar snapshot with long paths and model ids', async () => {
    vi.stubEnv('NVIDIA_API_KEY', 'test-placeholder-nim-key');

    const renderResult = await renderWithProviders(<Sidebar width={24} />, {
      config: createMockConfig({
        getTargetDir: () =>
          '/home/developer/very-long-workspace-directory-name/projects/M31A-cli',
      }),
      settings: createMockSettings({
        ui: {
          sidebar: {
            items: ['workspace', 'git-branch', 'model-name', 'context-used'],
          },
        },
      }),
      uiState: {
        currentModel: 'openrouter/anthropic/claude-sonnet-4.5-extended-context',
        branchName: 'feature/very-long-branch-name-for-truncation',
        terminalHeight: 28,
        history: [{ id: 1, type: 'user', text: 'hi' }],
        sessionStats: createSessionStats({ lastPromptTokenCount: 128000 }),
      },
    });

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches short terminal sidebar snapshot (height 16)', async () => {
    vi.stubEnv('NVIDIA_API_KEY', 'test-placeholder-nim-key');

    const renderResult = await renderWithProviders(
      <Sidebar width={30} compact />,
      {
        config: createMockConfig(),
        settings: createMockSettings({
          ui: {
            sidebar: {
              items: [
                'workspace',
                'git-branch',
                'model-name',
                'context-used',
                'token-count',
              ],
            },
          },
        }),
        uiState: {
          currentModel: 'nvidia/nemotron-3-ultra-550b-a55b',
          branchName: 'master',
          terminalHeight: 16,
          history: [],
          sessionStats: createSessionStats({
            total: 0,
            thoughts: 0,
            lastPromptTokenCount: 0,
          }),
        },
      },
    );

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches provider configurations snapshot: unconfigured setup state', async () => {
    const renderResult = await renderWithProviders(<Sidebar width={34} />, {
      config: createMockConfig({
        getContentGeneratorConfig: () => undefined,
      }),
      settings: createMockSettings({
        ui: { sidebar: { items: ['workspace', 'model-name'] } },
      }),
      uiState: {
        currentModel: 'nvidia/nemotron-3-ultra-550b-a55b',
        terminalHeight: 28,
        history: [],
      },
    });

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches provider configurations snapshot: multiple and custom providers', async () => {
    vi.stubEnv('NVIDIA_API_KEY', 'test-placeholder-nim-key');
    vi.stubEnv('GROQ_API_KEY', 'test-placeholder-groq-key');
    vi.stubEnv('CLOUDFLARE_API_TOKEN', 'test-placeholder-cf-token');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', '0123456789abcdef0123456789abcdef');

    const renderResult = await renderSettled(<Sidebar width={36} />, {
      config: createMockConfig({
        getActiveProvider: () => 'local-vllm',
        getContentGeneratorConfig: () => ({
          authType: AuthType.USE_NVIDIA_NIM,
          provider: 'local-vllm',
        }),
        getProviders: () => ({
          'local-vllm': {
            id: 'local-vllm',
            displayName: 'Local vLLM',
            baseUrl: 'http://localhost:8000/v1',
            apiKey: 'test-placeholder-local-key',
          },
        }),
      }),
      settings: createMockSettings({
        ui: { sidebar: { items: ['workspace', 'model-name'] } },
      }),
      uiState: {
        currentModel: 'qwen/qwen2.5-coder-32b-instruct',
        terminalHeight: 32,
        history: [],
      },
    });

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches provider configurations snapshot: missing active API key warning', async () => {
    const renderResult = await renderWithProviders(<Sidebar width={34} />, {
      config: createMockConfig({
        getActiveProvider: () => 'groq',
        getContentGeneratorConfig: () => ({
          authType: AuthType.USE_NVIDIA_NIM,
          provider: 'groq',
        }),
      }),
      settings: createMockSettings({
        ui: { sidebar: { items: ['workspace', 'model-name'] } },
      }),
      uiState: {
        currentModel: 'llama-3.3-70b-versatile',
        terminalHeight: 28,
        history: [],
      },
    });

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches MCP issue states inside full sidebar', async () => {
    vi.stubEnv('NVIDIA_API_KEY', 'test-placeholder-nim-key');
    mcpStatusMap.set('docs', MCPServerStatus.CONNECTING);
    mcpStatusMap.set('jira', MCPServerStatus.DISCONNECTED);
    mcpStatusMap.set('legacy', MCPServerStatus.BLOCKED);
    mcpServerRequiresOAuth.set('jira', true);

    const servers = {
      docs: { url: 'https://mcp.example.invalid/docs' },
      jira: {
        url: 'https://mcp.example.invalid/jira',
        oauth: { enabled: true },
      },
      legacy: { url: 'https://mcp.example.invalid/legacy' },
    };
    const manager = {
      getDiscoveryState: () => MCPDiscoveryState.COMPLETED,
      getMcpServerCount: () => 3,
      getMcpServers: () => servers,
      getBlockedMcpServers: () => ['legacy'],
      getAllResources: () => [],
      getToolInvocationCount: () => 0,
      getLastError: (name: string) =>
        name === 'jira' ? 'Auth expired' : undefined,
    };
    const config = createMockConfig({
      getMcpServers: () => servers,
      getMcpClientManager: () => manager,
    });

    const renderResult = await renderSettled(<Sidebar width={40} />, {
      config,
      settings: createMockSettings({
        mcpServers: servers,
        ui: {
          showUserIdentity: false,
          sidebar: { items: ['workspace', 'mcp-status'] },
        },
      }),
      uiState: {
        terminalHeight: 36,
        history: [],
      },
    });

    await act(async () => {
      await new Promise<void>((resolve) => setImmediate(resolve));
    });
    await waitFor(() => {
      expect(renderResult.lastFrame()).toContain('0/3 connected · 2 issues');
      expect(renderResult.lastFrame()).toContain('OAuth: unauthenticated');
    });
    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches runtime modes, approval mode, and skill activity snapshot', async () => {
    vi.stubEnv('NVIDIA_API_KEY', 'test-placeholder-nim-key');
    vi.stubEnv('M31A_REDUCED_MOTION', '1');

    const config = createMockConfig({
      getM31aClient: () => ({
        getChatRecordingService: () => ({
          getConversation: () => ({
            historyEvents: [
              {
                version: 2 as const,
                id: 'skill-evt-1',
                type: 'skill.activity' as const,
                conversationId: 'session-1',
                branchId: 'session-1',
                timestamp: '2026-12-16T10:00:00.000Z',
                skillActivity: {
                  skillName: 'react-patterns',
                  source: 'agent-activation' as const,
                  status: 'loaded' as const,
                  promptId: 'turn-1',
                  agentId: 'main',
                },
              },
              {
                version: 2 as const,
                id: 'skill-evt-2',
                type: 'skill.activity' as const,
                conversationId: 'session-1',
                branchId: 'session-1',
                timestamp: '2026-12-16T10:01:00.000Z',
                skillActivity: {
                  skillName: 'docs-writer',
                  source: 'user-attachment' as const,
                  status: 'attached' as const,
                  promptId: 'turn-2',
                  agentId: 'main',
                },
              },
            ],
          }),
        }),
      }),
    });

    const renderResult = await renderSettled(<Sidebar width={40} />, {
      config,
      settings: createMockSettings({
        ui: {
          showUserIdentity: false,
          sidebar: { items: ['workspace', 'token-count', 'skill-activity'] },
        },
      }),
      inputState: {
        shellModeActive: true,
        copyModeEnabled: true,
      },
      uiState: {
        showApprovalModeIndicator: ApprovalMode.PLAN,
        terminalHeight: 30,
        history: [{ id: 1, type: 'user', text: 'plan changes' }],
        sessionStats: createSessionStats(),
      },
    });

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches customized sidebar with hidden labels and reordered items', async () => {
    vi.stubEnv('NVIDIA_API_KEY', 'test-placeholder-nim-key');

    const renderResult = await renderWithProviders(<Sidebar width={32} />, {
      config: createMockConfig(),
      settings: createMockSettings({
        ui: {
          showUserIdentity: false,
          sidebar: {
            items: ['code-changes', 'session-id', 'workspace'],
            hideLabels: true,
          },
        },
      }),
      uiState: {
        terminalHeight: 24,
        history: [{ id: 1, type: 'user', text: 'edit' }],
        sessionStats: createSessionStats({ linesAdded: 42, linesRemoved: 7 }),
      },
    });

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });
});
