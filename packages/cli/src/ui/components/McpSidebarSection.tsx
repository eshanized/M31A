import type React from 'react';
import { Box, Text } from 'ink';
import { MCPServerStatus } from '@m31a/core';
import { useConfig } from '../contexts/ConfigContext.js';
import {
  useMcpStatus,
  type McpServerSidebarStatus,
} from '../hooks/useMcpStatus.js';
import { HorizontalLine } from './shared/HorizontalLine.js';
import { theme } from '../semantic-colors.js';

interface McpSidebarSectionProps {
  compact?: boolean;
}

function connectionLabel(status: MCPServerStatus): string {
  switch (status) {
    case MCPServerStatus.CONNECTED:
      return 'Connected';
    case MCPServerStatus.CONNECTING:
      return 'Connecting';
    case MCPServerStatus.DISCONNECTING:
      return 'Disconnecting';
    case MCPServerStatus.BLOCKED:
      return 'Blocked';
    case MCPServerStatus.DISABLED:
      return 'Disabled';
    case MCPServerStatus.DISCONNECTED:
    default:
      return 'Disconnected';
  }
}

function connectionColor(status: MCPServerStatus): string {
  switch (status) {
    case MCPServerStatus.CONNECTED:
      return theme.status.success;
    case MCPServerStatus.CONNECTING:
    case MCPServerStatus.DISCONNECTING:
      return theme.status.warning;
    case MCPServerStatus.DISCONNECTED:
      return theme.status.error;
    case MCPServerStatus.BLOCKED:
      return theme.status.warning;
    case MCPServerStatus.DISABLED:
    default:
      return theme.text.secondary;
  }
}

function authColor(auth: McpServerSidebarStatus['auth']): string {
  switch (auth) {
    case 'authenticated':
      return theme.status.success;
    case 'unauthenticated':
    case 'expired':
      return theme.status.warning;
    case 'not-applicable':
    case 'unknown':
    default:
      return theme.text.secondary;
  }
}

export const McpSidebarSection: React.FC<McpSidebarSectionProps> = ({
  compact = false,
}) => {
  const config = useConfig();
  const { servers, connectedCount, issueCount } = useMcpStatus(config);

  // Do not display a healthy-looking zero-server section. The sidebar item is
  // present in the default layout, but only renders when MCP is configured or
  // discovered for this workspace.
  if (servers.length === 0) {
    return null;
  }

  return (
    <Box flexDirection="column" width="100%" marginTop={compact ? 0 : 1}>
      <HorizontalLine dim />
      <Box flexDirection="row" justifyContent="space-between" width="100%">
        <Text bold color={theme.text.primary}>
          MCP
        </Text>
        <Text
          color={issueCount > 0 ? theme.status.warning : theme.status.success}
          wrap="truncate-end"
        >
          {connectedCount}/{servers.length} connected
          {issueCount > 0 ? ` · ${issueCount} issues` : ''}
        </Text>
      </Box>

      {!compact && (
        <Box flexDirection="column" width="100%">
          {servers.map((server, index) => {
            const displayState = server.policyBlocked
              ? 'Blocked by policy'
              : server.enabled
                ? connectionLabel(server.connection)
                : server.sessionDisabled
                  ? 'Disabled for this session'
                  : 'Disabled';
            const displayColor =
              server.policyBlocked || !server.enabled
                ? theme.status.warning
                : connectionColor(server.connection);
            const overrideText = server.overriddenScopes.join(', ');
            const scopeText =
              server.overriddenScopes.length > 0
                ? `${server.scope} (overrides ${overrideText})`
                : server.scope;
            const capabilityParts = [
              server.toolCount > 0
                ? `${server.toolCount} tool${server.toolCount === 1 ? '' : 's'}`
                : null,
              server.promptCount > 0
                ? `${server.promptCount} prompt${server.promptCount === 1 ? '' : 's'}`
                : null,
              server.resourceCount > 0
                ? `${server.resourceCount} resource${server.resourceCount === 1 ? '' : 's'}`
                : null,
            ].filter((part): part is string => part !== null);
            const capabilityText =
              capabilityParts.length > 0
                ? capabilityParts.join(' · ')
                : '0 tools · 0 prompts · 0 resources';
            const capabilityLabel =
              server.connection === MCPServerStatus.CONNECTED
                ? 'Capabilities'
                : 'Cached capabilities';

            return (
              <Box
                key={server.name}
                flexDirection="column"
                marginTop={index === 0 ? 0 : 1}
              >
                <Box
                  flexDirection="row"
                  justifyContent="space-between"
                  width="100%"
                >
                  <Text color={theme.text.primary} wrap="truncate-end">
                    {server.name}
                  </Text>
                  <Text color={displayColor} wrap="truncate-end">
                    {displayState}
                  </Text>
                </Box>
                <Text color={theme.text.secondary} wrap="truncate-end">
                  {scopeText}
                </Text>
                {server.policyReason && (
                  <Text color={theme.status.warning} wrap="truncate-end">
                    {server.policyReason}
                  </Text>
                )}
                <Text color={theme.text.secondary} wrap="truncate-end">
                  {capabilityLabel}: {capabilityText}
                  {server.invocationCount > 0
                    ? ` · Used this session (${server.invocationCount})`
                    : ''}
                </Text>
                {server.auth !== 'not-applicable' && (
                  <Text color={authColor(server.auth)} wrap="truncate-end">
                    OAuth: {server.auth}
                  </Text>
                )}
                {server.error && (
                  <Text color={theme.status.error} wrap="truncate-end">
                    Error: {server.error}
                  </Text>
                )}
              </Box>
            );
          })}
        </Box>
      )}
    </Box>
  );
};
