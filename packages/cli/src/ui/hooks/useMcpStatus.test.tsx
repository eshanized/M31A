import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { act } from 'react';
import { render } from '../../test-utils/render.js';
import { resolveMcpServerScope, useMcpStatus } from './useMcpStatus.js';
import type { SettingsState } from '../contexts/SettingsContext.js';
import {
  MCPDiscoveryState,
  type Config,
  CoreEvent,
  coreEvents,
} from '@m31a/core';

describe('useMcpStatus', () => {
  let mockConfig: Config;
  let mockMcpClientManager: {
    getDiscoveryState: Mock<() => MCPDiscoveryState>;
    getMcpServerCount: Mock<() => number>;
    getMcpServers: Mock<() => Record<string, never>>;
    getBlockedMcpServers: Mock<
      () => Array<{ name: string; extensionName: string }>
    >;
    getAllResources: Mock<() => never[]>;
    getToolInvocationCount: Mock<(name: string) => number>;
    getLastError: Mock<(name: string) => string | undefined>;
  };

  beforeEach(() => {
    mockMcpClientManager = {
      getDiscoveryState: vi.fn().mockReturnValue(
        MCPDiscoveryState.NOT_STARTED,
      ),
      getMcpServerCount: vi.fn().mockReturnValue(0),
      getMcpServers: vi.fn().mockReturnValue({}),
      getBlockedMcpServers: vi.fn().mockReturnValue([]),
      getAllResources: vi.fn().mockReturnValue([]),
      getToolInvocationCount: vi.fn().mockReturnValue(0),
      getLastError: vi.fn().mockReturnValue(undefined),
    };

    mockConfig = {
      getMcpClientManager: vi.fn().mockReturnValue(mockMcpClientManager),
      getMcpServers: vi.fn().mockReturnValue({}),
      getPromptRegistry: vi
        .fn()
        .mockReturnValue({ getAllPrompts: () => [] }),
      toolRegistry: { getAllTools: () => [] },
    } as unknown as Config;
  });

  const renderMcpStatusHook = async (config: Config) => {
    let hookResult: ReturnType<typeof useMcpStatus>;
    function TestComponent({ config }: { config: Config }) {
      hookResult = useMcpStatus(config);
      return null;
    }
    await render(<TestComponent config={config} />);
    return {
      result: {
        get current() {
          return hookResult;
        },
      },
    };
  };

  it(
    'resolves project configuration over user configuration and reports overrides',
    () => {
      const settings = {
        isTrusted: true,
        system: { settings: { mcpServers: {} } },
        systemDefaults: { settings: { mcpServers: {} } },
        user: { settings: { mcpServers: { github: {} } } },
        workspace: { settings: { mcpServers: { github: {} } } },
        merged: { admin: { mcp: {} } },
      } as unknown as SettingsState;

      const result = resolveMcpServerScope('github', {}, settings);
      expect(result.scope).toBe('Project');
      expect(result.overriddenScopes).toContain('User / Global');
    },
  );

  it('reports administrator allowlist overrides as System / Admin', () => {
    const settings = {
      isTrusted: true,
      system: { settings: { mcpServers: {} } },
      systemDefaults: { settings: { mcpServers: {} } },
      user: { settings: { mcpServers: { github: {} } } },
      workspace: { settings: { mcpServers: {} } },
      merged: { admin: { mcp: { config: { github: {} } } } },
    } as unknown as SettingsState;

    const result = resolveMcpServerScope('github', {}, settings);
    expect(result.scope).toBe('System / Admin');
    expect(result.overriddenScopes).toContain('User / Global');
  });

  it(
    'does not attribute untrusted workspace MCP settings to the project',
    () => {
      const settings = {
        isTrusted: false,
        system: { settings: { mcpServers: {} } },
        systemDefaults: { settings: { mcpServers: {} } },
        user: { settings: { mcpServers: { github: {} } } },
        // Simulate raw workspace values still being present in a
        // stale snapshot.
        workspace: { settings: { mcpServers: { github: {} } } },
        merged: { admin: { mcp: {} } },
      } as unknown as SettingsState;

      const result = resolveMcpServerScope('github', {}, settings);
      expect(result.scope).toBe('User / Global');
      expect(result.overriddenScopes).not.toContain('Project');
    },
  );

  it(
    'uses extension provenance when no settings scope defines the server',
    () => {
      const settings = {
        isTrusted: true,
        system: { settings: { mcpServers: {} } },
        systemDefaults: { settings: { mcpServers: {} } },
        user: { settings: { mcpServers: {} } },
        workspace: { settings: { mcpServers: {} } },
        merged: { admin: { mcp: {} } },
      } as unknown as SettingsState;

      const result = resolveMcpServerScope(
        'extension-server',
        { extension: { id: 'ext' } } as never,
        settings,
      );
      expect(result.scope).toBe('Extension-provided');
    },
  );

  it('should initialize with correct values (no servers)', async () => {
    const { result } = await renderMcpStatusHook(mockConfig);

    expect(result.current.discoveryState).toBe(MCPDiscoveryState.NOT_STARTED);
    expect(result.current.mcpServerCount).toBe(0);
    expect(result.current.isMcpReady).toBe(true);
  });

  it(
    'should initialize with correct values (with servers, not started)',
    async () => {
      mockMcpClientManager.getMcpServerCount.mockReturnValue(1);
      const { result } = await renderMcpStatusHook(mockConfig);

      expect(result.current.isMcpReady).toBe(false);
    },
  );

  it('should not be ready while in progress', async () => {
    mockMcpClientManager.getDiscoveryState.mockReturnValue(
      MCPDiscoveryState.IN_PROGRESS,
    );
    mockMcpClientManager.getMcpServerCount.mockReturnValue(1);
    const { result } = await renderMcpStatusHook(mockConfig);

    expect(result.current.isMcpReady).toBe(false);
  });

  it('should update state when McpClientUpdate is emitted', async () => {
    mockMcpClientManager.getMcpServerCount.mockReturnValue(1);
    mockMcpClientManager.getDiscoveryState.mockReturnValue(
      MCPDiscoveryState.IN_PROGRESS,
    );
    const { result } = await renderMcpStatusHook(mockConfig);

    expect(result.current.isMcpReady).toBe(false);

    mockMcpClientManager.getDiscoveryState.mockReturnValue(
      MCPDiscoveryState.COMPLETED,
    );

    act(() => {
      coreEvents.emit(CoreEvent.McpClientUpdate, new Map());
    });

    expect(result.current.discoveryState).toBe(MCPDiscoveryState.COMPLETED);
    expect(result.current.isMcpReady).toBe(true);
  });
});
