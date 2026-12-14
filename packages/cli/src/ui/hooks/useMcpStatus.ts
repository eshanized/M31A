import { useEffect, useState } from 'react';
import {
  type Config,
  type MCPServerConfig,
  coreEvents,
  MCPDiscoveryState,
  CoreEvent,
  MCPServerStatus,
  getMCPServerStatus,
  addMCPStatusChangeListener,
  removeMCPStatusChangeListener,
  DiscoveredMCPTool,
  MCPOAuthTokenStorage,
  mcpServerRequiresOAuth,
} from '@m31a/core';
import {
  useSettings,
  useSettingsStore,
  type SettingsState,
} from '../contexts/SettingsContext.js';
import { McpServerEnablementManager } from '../../config/mcp/mcpServerEnablement.js';

export type McpServerScope =
  | 'Project'
  | 'User / Global'
  | 'System / Admin'
  | 'Extension-provided'
  | 'Runtime / unknown';

export interface McpServerSidebarStatus {
  name: string;
  scope: McpServerScope;
  overriddenScopes: string[];
  connection: MCPServerStatus;
  enabled: boolean;
  sessionDisabled: boolean;
  policyBlocked: boolean;
  policyReason?: string;
  auth:
    | 'authenticated'
    | 'unauthenticated'
    | 'expired'
    | 'not-applicable'
    | 'unknown';
  toolCount: number;
  promptCount: number;
  resourceCount: number;
  invocationCount: number;
  error?: string;
}

/**
 * Resolves the effective origin from the actual settings scopes. Workspace
 * configuration is considered only when the workspace is trusted. Extension
 * metadata is retained as a base origin when a settings scope overrides it.
 */
export function resolveMcpServerScope(
  name: string,
  server: MCPServerConfig,
  settings: SettingsState,
): { scope: McpServerScope; overriddenScopes: string[] } {
  const has = (servers: unknown) =>
    typeof servers === 'object' &&
    servers !== null &&
    Object.prototype.hasOwnProperty.call(servers, name);

  const origins: Array<{ label: McpServerScope; priority: number }> = [];
  const adminMcp = settings.merged.admin?.mcp;
  if (has(adminMcp?.requiredConfig) || has(adminMcp?.config)) {
    // Admin allowlist entries can constrain and override per-server fields,
    // even when the administrator did not inject a required server.
    origins.push({ label: 'System / Admin', priority: 60 });
  }
  if (has(settings.system.settings.mcpServers)) {
    origins.push({ label: 'System / Admin', priority: 50 });
  }
  if (settings.isTrusted && has(settings.workspace.settings.mcpServers)) {
    origins.push({ label: 'Project', priority: 40 });
  }
  if (has(settings.user.settings.mcpServers)) {
    origins.push({ label: 'User / Global', priority: 30 });
  }
  if (has(settings.systemDefaults.settings.mcpServers)) {
    origins.push({ label: 'System / Admin', priority: 20 });
  }
  if (server.extension) {
    origins.push({ label: 'Extension-provided', priority: 10 });
  }

  if (origins.length === 0) {
    return { scope: 'Runtime / unknown', overriddenScopes: [] };
  }

  origins.sort((a, b) => b.priority - a.priority);
  const scope = origins[0].label;
  const overriddenScopes = [
    ...new Set(origins.slice(1).map((origin) => origin.label)),
  ].filter((label) => label !== scope);

  return { scope, overriddenScopes };
}

export function useMcpReadiness(config: Config) {
  const manager = config.getMcpClientManager();
  const [discoveryState, setDiscoveryState] = useState<MCPDiscoveryState>(
    () => manager?.getDiscoveryState() ?? MCPDiscoveryState.NOT_STARTED,
  );
  const [mcpServerCount, setMcpServerCount] = useState<number>(
    () => manager?.getMcpServerCount() ?? 0,
  );

  useEffect(() => {
    const onChange = () => {
      const currentManager = config.getMcpClientManager();
      setDiscoveryState(
        currentManager?.getDiscoveryState() ?? MCPDiscoveryState.NOT_STARTED,
      );
      setMcpServerCount(currentManager?.getMcpServerCount() ?? 0);
    };

    coreEvents.on(CoreEvent.McpClientUpdate, onChange);
    return () => {
      coreEvents.off(CoreEvent.McpClientUpdate, onChange);
    };
  }, [config]);

  const isMcpReady =
    discoveryState === MCPDiscoveryState.COMPLETED ||
    (discoveryState === MCPDiscoveryState.NOT_STARTED && mcpServerCount === 0);

  return { discoveryState, mcpServerCount, isMcpReady };
}

export function useMcpStatus(config: Config) {
  const { discoveryState, mcpServerCount, isMcpReady } =
    useMcpReadiness(config);
  const { settings } = useSettingsStore();
  const loadedSettings = useSettings();
  const manager = config.getMcpClientManager();
  const [revision, setRevision] = useState(0);
  const [, setUsageRevision] = useState(0);
  const [enablement, setEnablement] = useState<
    Record<string, { enabled: boolean; isSessionDisabled: boolean }>
  >({});
  const [auth, setAuth] = useState<
    Record<string, McpServerSidebarStatus['auth']>
  >({});

  useEffect(() => {
    const refresh = () => {
      setRevision((value) => value + 1);
    };

    const onToolInvocation = () => {
      // Tool usage changes only the session counter; do not re-read OAuth or
      // enablement state and do not trigger slash-command reloads.
      setUsageRevision((value) => value + 1);
    };

    coreEvents.on(CoreEvent.McpClientUpdate, refresh);
    coreEvents.on(CoreEvent.McpToolInvocation, onToolInvocation);
    addMCPStatusChangeListener(refresh);
    return () => {
      coreEvents.off(CoreEvent.McpClientUpdate, refresh);
      coreEvents.off(CoreEvent.McpToolInvocation, onToolInvocation);
      removeMCPStatusChangeListener(refresh);
    };
  }, [config]);

  const serverConfigs: Record<string, MCPServerConfig> = {
    ...(settings.merged.mcpServers ?? {}),
    ...(config.getMcpServers() ?? {}),
    ...(manager?.getMcpServers() ?? {}),
  };
  for (const blocked of manager?.getBlockedMcpServers() ?? []) {
    serverConfigs[blocked.name] ??= {};
  }
  const serverNames = Object.keys(serverConfigs).sort();
  const serverNameKey = serverNames.join('\u0000');

  useEffect(() => {
    let cancelled = false;
    const enablementManager = McpServerEnablementManager.getInstance();
    const tokenStorage = new MCPOAuthTokenStorage();
    const effectServerConfigs: Record<string, MCPServerConfig> = {
      ...(settings.merged.mcpServers ?? {}),
      ...(config.getMcpServers() ?? {}),
      ...(manager?.getMcpServers() ?? {}),
    };
    for (const blocked of manager?.getBlockedMcpServers() ?? []) {
      effectServerConfigs[blocked.name] ??= {};
    }
    const effectServerNames = serverNameKey
      ? serverNameKey.split('\u0000')
      : [];

    // No server state exists to hydrate. Avoid scheduling empty state updates
    // after mount, which also keeps consumers without MCP configured inert.
    if (effectServerNames.length === 0) {
      return;
    }

    const loadStates = async () => {
      const entries = await Promise.all(
        effectServerNames.map(async (name) => {
          const server = effectServerConfigs[name];
          let enabledState = { enabled: true, isSessionDisabled: false };
          try {
            const state = await enablementManager.getDisplayState(name);
            enabledState = {
              enabled: state.enabled,
              isSessionDisabled: state.isSessionDisabled,
            };
          } catch {
            // A failed read must not take down the sidebar. The live lifecycle
            // and policy state remain visible independently.
          }

          let authState: McpServerSidebarStatus['auth'] = 'not-applicable';
          if (server.oauth?.enabled || mcpServerRequiresOAuth.has(name)) {
            try {
              const credentials = await tokenStorage.getCredentials(name);
              if (!credentials) {
                authState = 'unauthenticated';
              } else if (
                credentials.token.expiresAt &&
                credentials.token.expiresAt < Date.now()
              ) {
                authState = 'expired';
              } else {
                authState = 'authenticated';
              }
            } catch {
              authState = 'unknown';
            }
          }
          return [name, enabledState, authState] as const;
        }),
      );

      if (cancelled) return;
      setEnablement(
        Object.fromEntries(entries.map(([name, state]) => [name, state])),
      );
      setAuth(
        Object.fromEntries(entries.map(([name, , state]) => [name, state])),
      );
    };

    void loadStates();
    return () => {
      cancelled = true;
    };
  }, [config, manager, serverNameKey, revision, settings]);

  const managerBlocked = manager?.getBlockedMcpServers() ?? [];
  const blockedByName = new Map(
    managerBlocked.map((server) => [
      server.name.toLowerCase(),
      server.extensionName,
    ]),
  );
  const adminMcp = settings.merged.admin?.mcp;
  const adminAllowlist = adminMcp?.config;
  const hasAdminAllowlist = Boolean(
    adminAllowlist && Object.keys(adminAllowlist).length > 0,
  );
  // Use the same consolidated allow/exclude policy view as the configuration
  // loader and MCP manager (allowlists intersect across scopes).
  const allowedNames = loadedSettings.getConsolidatedAllowedMcpServers();
  const excludedNames = loadedSettings.getConsolidatedExcludedMcpServers();
  const normalized = (value: string) => value.toLowerCase().trim();
  const isListed = (list: string[] | undefined, name: string) =>
    Boolean(list?.some((entry) => normalized(entry) === normalized(name)));

  const servers: McpServerSidebarStatus[] = serverNames.map((name) => {
    const server = serverConfigs[name];
    const scope = resolveMcpServerScope(name, server, settings);
    const enabledState = enablement[name] ?? {
      enabled: true,
      isSessionDisabled: false,
    };
    const tools = (config.toolRegistry?.getAllTools() ?? []).filter(
      (tool) => tool instanceof DiscoveredMCPTool && tool.serverName === name,
    );
    const prompts = config
      .getPromptRegistry()
      .getAllPrompts()
      .filter((prompt) => 'serverName' in prompt && prompt.serverName === name);
    const resources =
      manager
        ?.getAllResources()
        .filter((resource) => resource.serverName === name) ?? [];
    const connection = getMCPServerStatus(name);

    let policyReason: string | undefined;
    if (blockedByName.has(normalized(name))) {
      policyReason = 'Blocked by MCP allowlist or policy';
    } else if (adminMcp?.enabled === false) {
      policyReason = 'MCP is disabled by administrator policy';
    } else if (
      hasAdminAllowlist &&
      !Object.prototype.hasOwnProperty.call(adminAllowlist, name) &&
      Object.prototype.hasOwnProperty.call(
        settings.merged.mcpServers ?? {},
        name,
      )
    ) {
      policyReason = 'Excluded by administrator MCP allowlist';
    } else if (
      allowedNames &&
      allowedNames.length > 0 &&
      !isListed(allowedNames, name)
    ) {
      policyReason = 'Not included in mcp.allowed';
    } else if (isListed(excludedNames, name)) {
      policyReason = 'Included in mcp.excluded';
    }
    const policyBlocked = Boolean(policyReason);

    return {
      name,
      scope: scope.scope,
      overriddenScopes: scope.overriddenScopes,
      connection,
      enabled: enabledState.enabled,
      sessionDisabled: enabledState.isSessionDisabled,
      policyBlocked,
      policyReason,
      auth:
        auth[name] ??
        (server.oauth?.enabled || mcpServerRequiresOAuth.has(name)
          ? 'unknown'
          : 'not-applicable'),
      toolCount: tools.length,
      promptCount: prompts.length,
      resourceCount: resources.length,
      invocationCount: manager?.getToolInvocationCount(name) ?? 0,
      error: manager?.getLastError(name),
    };
  });

  const connectedCount = servers.filter(
    (server) =>
      !server.policyBlocked &&
      server.enabled &&
      server.connection === MCPServerStatus.CONNECTED,
  ).length;
  const issueCount = servers.filter(
    (server) =>
      server.policyBlocked ||
      !server.enabled ||
      server.connection === MCPServerStatus.DISCONNECTED ||
      Boolean(server.error) ||
      server.auth === 'unauthenticated' ||
      server.auth === 'expired',
  ).length;

  return {
    discoveryState,
    mcpServerCount,
    isMcpReady,
    servers,
    connectedCount,
    issueCount,
  };
}
