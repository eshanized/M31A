import { describe, it, expect } from 'vitest';
import { MCPServerStatus } from '@m31a/core';
import { renderWithProviders } from '../../../test-utils/render.js';
import { McpStatus } from './McpStatus.js';

describe('<McpStatus /> visual snapshots', () => {
  it('matches empty MCP status view snapshot', async () => {
    const renderResult = await renderWithProviders(
      <McpStatus
        servers={{}}
        tools={[]}
        prompts={[]}
        resources={[]}
        blockedServers={[]}
        serverStatus={() => MCPServerStatus.DISCONNECTED}
        authStatus={{}}
        enablementState={{}}
        errors={{}}
        discoveryInProgress={false}
        connectingServers={[]}
        showDescriptions
        showSchema={false}
      />,
      { width: 84 },
    );

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches mixed connected, connecting, disconnected error, OAuth, and blocked servers snapshot', async () => {
    const statusMap: Record<string, MCPServerStatus> = {
      github: MCPServerStatus.CONNECTED,
      docs: MCPServerStatus.CONNECTING,
      jira: MCPServerStatus.DISCONNECTED,
      legacy: MCPServerStatus.BLOCKED,
    };

    const renderResult = await renderWithProviders(
      <McpStatus
        servers={{
          github: {
            url: 'https://mcp.example.invalid/github',
            description: 'GitHub repositories and pull requests',
          },
          docs: {
            url: 'https://mcp.example.invalid/docs',
            description: 'Documentation search',
          },
          jira: {
            url: 'https://mcp.example.invalid/jira',
            description: 'Issue tracker integration',
          },
          legacy: {
            url: 'https://mcp.example.invalid/legacy',
            description: 'Legacy blocked server',
          },
        }}
        tools={[
          {
            serverName: 'github',
            name: 'search_issues',
            description: 'Search GitHub issues',
            schema: { parameters: { type: 'object', properties: {} } },
          },
          {
            serverName: 'jira',
            name: 'find_ticket',
            description: 'Lookup ticket by ID',
            schema: { parameters: { type: 'object', properties: {} } },
          },
        ]}
        prompts={[
          {
            serverName: 'github',
            name: 'review_pr',
            description: 'Generate structured PR review',
          },
        ]}
        resources={[
          {
            serverName: 'github',
            name: 'readme',
            uri: 'github://org/M31A/README.md',
            description: 'Repository README',
          },
        ]}
        blockedServers={['legacy']}
        serverStatus={(name) => statusMap[name] ?? MCPServerStatus.DISCONNECTED}
        authStatus={{
          github: 'authenticated',
          jira: 'expired',
        }}
        enablementState={{
          github: {
            enabled: true,
            isSessionDisabled: false,
            isPersistentDisabled: false,
          },
          docs: {
            enabled: true,
            isSessionDisabled: false,
            isPersistentDisabled: false,
          },
          jira: {
            enabled: true,
            isSessionDisabled: false,
            isPersistentDisabled: false,
          },
          legacy: {
            enabled: true,
            isSessionDisabled: false,
            isPersistentDisabled: false,
          },
        }}
        errors={{ jira: 'HTTP 401: Token expired' }}
        discoveryInProgress
        connectingServers={['docs']}
        showDescriptions
        showSchema={false}
      />,
      { width: 90 },
    );

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });
});
