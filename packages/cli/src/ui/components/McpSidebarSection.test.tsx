import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import {
  MCPDiscoveryState,
  MCPServerStatus,
  DiscoveredMCPTool,
  MCPOAuthTokenStorage,
  mcpServerRequiresOAuth,
  type Config,
} from '@m31a/core';
import { renderWithProviders } from '../../test-utils/render.js';
import { waitFor } from '../../test-utils/async.js';
import { createMockSettings } from '../../test-utils/settings.js';
import { McpServerEnablementManager } from '../../config/mcp/mcpServerEnablement.js';
import { McpSidebarSection } from './McpSidebarSection.js';

const statusByServer = vi.hoisted(() => new Map<string, MCPServerStatus>());

vi.mock('@m31a/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@m31a/core')>();
  return {
    ...actual,
    getMCPServerStatus: vi.fn(
      (serverName: string) =>
        statusByServer.get(serverName) ?? MCPServerStatus.DISCONNECTED,
    ),
  };
});

function createFakeTool(serverName: string, name: string): DiscoveredMCPTool {
  const instance = Object.create(
    DiscoveredMCPTool.prototype,
  ) as DiscoveredMCPTool;
  Object.defineProperty(instance, 'serverName', { value: serverName });
  Object.defineProperty(instance, 'name', { value: name });
  return instance;
}

function createMockConfig({
  servers = {},
  blockedServers = [],
  tools = [],
  prompts = [],
  resources = [],
  invocations = {},
  errors = {},
}: {
  servers?: Record<
    string,
    { url?: string; command?: string; oauth?: { enabled: boolean } }
  >;
  blockedServers?: string[];
  tools?: DiscoveredMCPTool[];
  prompts?: Array<{ serverName: string; name: string }>;
  resources?: Array<{ serverName: string; name: string; uri: string }>;
  invocations?: Record<string, number>;
  errors?: Record<string, string>;
} = {}): Config {
  const manager = {
    getDiscoveryState: () => MCPDiscoveryState.COMPLETED,
    getMcpServerCount: () => Object.keys(servers).length,
    getMcpServers: () => servers,
    getBlockedMcpServers: () => blockedServers,
    getAllResources: () => resources,
    getToolInvocationCount: (name: string) => invocations[name] ?? 0,
    getLastError: (name: string) => errors[name],
  };

  return {
    getSessionId: () => '12345678-abcd-ef00',
    getMcpClientManager: () => manager,
    getMcpServers: () => servers,
    getPromptRegistry: () => ({ getAllPrompts: () => prompts }),
    toolRegistry: { getAllTools: () => tools },
  } as unknown as Config;
}

async function renderSettled(
  node: React.ReactElement,
  options: Parameters<typeof renderWithProviders>[1],
) {
  let result!: Awaited<ReturnType<typeof renderWithProviders>>;
  await act(async () => {
    result = await renderWithProviders(node, options);
    await new Promise<void>((resolve) => setImmediate(resolve));
  });
  return result;
}

describe('<McpSidebarSection />', () => {
  beforeEach(() => {
    statusByServer.clear();
    mcpServerRequiresOAuth.clear();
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
    vi.restoreAllMocks();
  });

  it('renders nothing when no MCP servers are configured', async () => {
    const { lastFrame, unmount } = await renderWithProviders(
      <McpSidebarSection />,
      {
        config: createMockConfig(),
        settings: createMockSettings(),
        width: 34,
      },
    );

    expect(lastFrame({ allowEmpty: true })).toBe('');
    unmount();
  });

  it('renders connected server with capabilities and session usage', async () => {
    statusByServer.set('github', MCPServerStatus.CONNECTED);
    const config = createMockConfig({
      servers: { github: { url: 'https://mcp.example.invalid/github' } },
      tools: [
        createFakeTool('github', 'search_issues'),
        createFakeTool('github', 'get_pr'),
      ],
      prompts: [{ serverName: 'github', name: 'review_pr' }],
      resources: [
        { serverName: 'github', name: 'repo', uri: 'github://org/repo' },
      ],
      invocations: { github: 3 },
    });
    const settings = createMockSettings({
      mcpServers: { github: { url: 'https://mcp.example.invalid/github' } },
    });

    const renderResult = await renderSettled(<McpSidebarSection />, {
      config,
      settings,
      width: 76,
    });

    await waitFor(() => {
      const frame = renderResult.lastFrame();
      expect(frame).toContain('1/1 connected');
      expect(frame).toContain('Used this session (3)');
    });
    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('renders connecting, disconnected with error, and blocked servers', async () => {
    statusByServer.set('docs', MCPServerStatus.CONNECTING);
    statusByServer.set('jira', MCPServerStatus.DISCONNECTED);
    statusByServer.set('legacy', MCPServerStatus.BLOCKED);

    const config = createMockConfig({
      servers: {
        docs: { url: 'https://mcp.example.invalid/docs' },
        jira: { url: 'https://mcp.example.invalid/jira' },
        legacy: { url: 'https://mcp.example.invalid/legacy' },
      },
      blockedServers: ['legacy'],
      tools: [createFakeTool('jira', 'find_ticket')],
      errors: { jira: 'Connection timed out' },
    });
    const settings = createMockSettings({
      mcpServers: {
        docs: { url: 'https://mcp.example.invalid/docs' },
        jira: { url: 'https://mcp.example.invalid/jira' },
        legacy: { url: 'https://mcp.example.invalid/legacy' },
      },
    });

    const renderResult = await renderSettled(<McpSidebarSection />, {
      config,
      settings,
      width: 44,
    });

    await waitFor(() => {
      const frame = renderResult.lastFrame();
      expect(frame).toContain('0/3 connected · 2 issues');
      expect(frame).toContain('Connecting');
      expect(frame).toContain('Error: Connection timed out');
      expect(frame).toContain('Blocked by policy');
    });
    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('renders OAuth authenticated, expired, and unauthenticated states', async () => {
    statusByServer.set('oauth-ok', MCPServerStatus.CONNECTED);
    statusByServer.set('oauth-expired', MCPServerStatus.DISCONNECTED);
    statusByServer.set('oauth-missing', MCPServerStatus.DISCONNECTED);
    mcpServerRequiresOAuth.set('oauth-ok', true);
    mcpServerRequiresOAuth.set('oauth-expired', true);
    mcpServerRequiresOAuth.set('oauth-missing', true);

    vi.spyOn(
      MCPOAuthTokenStorage.prototype,
      'getCredentials',
    ).mockImplementation(async (serverName: string) => {
      if (serverName === 'oauth-ok') {
        return {
          serverName,
          token: {
            accessToken: 'fake-access-token',
            tokenType: 'Bearer',
            expiresAt: Date.now() + 3600_000,
          },
          updatedAt: Date.now(),
        };
      }
      if (serverName === 'oauth-expired') {
        return {
          serverName,
          token: {
            accessToken: 'fake-expired-token',
            tokenType: 'Bearer',
            expiresAt: Date.now() - 1000,
          },
          updatedAt: Date.now() - 7200_000,
        };
      }
      return null;
    });

    const config = createMockConfig({
      servers: {
        'oauth-ok': {
          url: 'https://mcp.example.invalid/ok',
          oauth: { enabled: true },
        },
        'oauth-expired': {
          url: 'https://mcp.example.invalid/expired',
          oauth: { enabled: true },
        },
        'oauth-missing': {
          url: 'https://mcp.example.invalid/missing',
          oauth: { enabled: true },
        },
      },
    });
    const settings = createMockSettings();

    const renderResult = await renderSettled(<McpSidebarSection />, {
      config,
      settings,
      width: 44,
    });

    await waitFor(() => {
      const frame = renderResult.lastFrame();
      expect(frame).toContain('OAuth: authenticated');
      expect(frame).toContain('OAuth: expired');
      expect(frame).toContain('OAuth: unauthenticated');
    });
    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('renders session-disabled server state', async () => {
    statusByServer.set('analytics', MCPServerStatus.DISABLED);
    vi.spyOn(McpServerEnablementManager, 'getInstance').mockReturnValue({
      getDisplayState: vi.fn().mockResolvedValue({
        enabled: false,
        isSessionDisabled: true,
        isPersistentDisabled: false,
      }),
    } as unknown as McpServerEnablementManager);

    const config = createMockConfig({
      servers: {
        analytics: { url: 'https://mcp.example.invalid/analytics' },
      },
    });
    const renderResult = await renderSettled(<McpSidebarSection />, {
      config,
      settings: createMockSettings(),
      width: 42,
    });

    await waitFor(() => {
      expect(renderResult.lastFrame()).toContain('Disabled for this session');
    });
    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('renders compact summary line only', async () => {
    statusByServer.set('github', MCPServerStatus.CONNECTED);
    statusByServer.set('jira', MCPServerStatus.DISCONNECTED);
    const config = createMockConfig({
      servers: {
        github: { url: 'https://mcp.example.invalid/github' },
        jira: { url: 'https://mcp.example.invalid/jira' },
      },
    });

    const renderResult = await renderSettled(<McpSidebarSection compact />, {
      config,
      settings: createMockSettings(),
      width: 30,
    });

    await waitFor(() => {
      expect(renderResult.lastFrame()).toContain('1/2 connected · 1 issues');
    });
    expect(renderResult.lastFrame()).not.toContain('Capabilities:');
    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });
});
