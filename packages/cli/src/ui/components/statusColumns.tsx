import type React from 'react';
import { Box, Text } from 'ink';
import process from 'node:process';
import os from 'node:os';
import {
  shortenPath,
  tildeifyPath,
  getDisplayString,
  checkExhaustive,
  AuthType,
  NVIDIA_NIM_PROVIDER_ID,
  getProviderMetadata,
  isValidCloudflareAccountId,
  listBuiltInProviderMetadata,
  normalizeProviderId,
  OPENROUTER_PROVIDER_ID,
  OPENROUTER_DEFAULT_BASE_URL,
  OPENROUTER_API_KEY_ENV,
  OPENROUTER_BASE_URL_ENV,
  type Config,
  type ProviderConfigInput,
} from '@m31a/core';
import { theme } from '../semantic-colors.js';
import { ConsoleSummaryDisplay } from './ConsoleSummaryDisplay.js';
import { MemoryUsageDisplay } from './MemoryUsageDisplay.js';
import { ContextUsageDisplay } from './ContextUsageDisplay.js';
import { OpenRouterQuotaDisplay } from './OpenRouterQuotaDisplay.js';
import { isOpenRouterFreeModel } from '../utils/openRouterQuota.js';
import { DebugProfiler } from './DebugProfiler.js';
import { useReducedMotion } from '../hooks/useReducedMotion.js';
import { useUIState } from '../contexts/UIStateContext.js';
import { useConfig } from '../contexts/ConfigContext.js';
import { useSettings } from '../contexts/SettingsContext.js';
import { useVimMode } from '../contexts/VimModeContext.js';
import { useInputState } from '../contexts/InputContext.js';
import {
  ALL_ITEMS,
  type SidebarItemId,
  deriveItemsFromLegacySettings,
} from '../../config/sidebarItems.js';
import { isDevelopment } from '../../utils/installationInfo.js';
import { formatCompactTokenCount } from '../utils/formatters.js';
import { getIconGlyph, useIconMode } from '../icons/index.js';

const HOSTNAME = os.hostname();

export interface ProviderKeyStatus {
  id: string;
  displayName: string;
  badge: string;
  configured: boolean;
  active: boolean;
  requiresApiKey: boolean;
}

/**
 * Resolves the normalized active provider ID from config, defaulting to NVIDIA NIM.
 */
export function getActiveProviderId(config: Config): string {
  const raw =
    config.getContentGeneratorConfig?.()?.provider ??
    config.getActiveProvider?.() ??
    config.getProvider?.() ??
    NVIDIA_NIM_PROVIDER_ID;
  const normalized =
    typeof normalizeProviderId === 'function'
      ? normalizeProviderId(raw)
      : raw.trim().toLowerCase();
  return normalized || NVIDIA_NIM_PROVIDER_ID;
}

/**
 * Collects API key configuration status across all built-in and custom providers
 * without ever exposing secret values.
 */
export function getProviderKeyStatuses(
  config: Config,
  storedProviderKeys: Record<string, boolean> = {},
): ProviderKeyStatus[] {
  const activeProvider = getActiveProviderId(config);
  const contentGenConfig = config.getContentGeneratorConfig?.();
  const activeProviderConfigKey = config.getProviderConfig?.()?.apiKey?.trim();
  const rawCustomProviders = config.getProviders?.() ?? {};
  const configEnv = (config as { env?: Record<string, string | undefined> })
    .env;
  const catalogueService = config.getModelCatalogueService?.();

  const normalize = (id: string) =>
    typeof normalizeProviderId === 'function'
      ? normalizeProviderId(id)
      : id.trim().toLowerCase();

  const customProviders = new Map<string, ProviderConfigInput>();
  for (const [key, value] of Object.entries(rawCustomProviders)) {
    if (value) {
      customProviders.set(normalize(value.id || key), value);
    }
  }

  const builtIns =
    typeof listBuiltInProviderMetadata === 'function'
      ? listBuiltInProviderMetadata()
      : [];
  const statuses: ProviderKeyStatus[] = [];
  const seen = new Set<string>();

  const checkConfigured = (
    id: string,
    envVar: string | undefined,
    customCfgKey: string | undefined,
  ): boolean => {
    const envVal = envVar
      ? process.env[envVar]?.trim() || configEnv?.[envVar]?.trim()
      : undefined;
    const activeKey =
      id === activeProvider
        ? contentGenConfig?.apiKey?.trim() || activeProviderConfigKey
        : undefined;
    const snapshot = catalogueService?.getSnapshotSync?.(id);
    const snapshotConfigured = Boolean(
      snapshot && snapshot.status !== 'not_configured',
    );
    return Boolean(
      envVal ||
        customCfgKey ||
        activeKey ||
        storedProviderKeys[id] ||
        snapshotConfigured,
    );
  };

  for (const meta of builtIns) {
    const id = normalize(meta.id);
    seen.add(id);
    const customCfg = customProviders.get(id);
    statuses.push({
      id,
      displayName: meta.displayName,
      badge: id === NVIDIA_NIM_PROVIDER_ID ? 'NIM' : meta.displayName,
      configured:
        checkConfigured(id, meta.apiKeyEnvVar, customCfg?.apiKey) &&
        (!meta.accountIdEnvVar ||
          isValidCloudflareAccountId(
            process.env[meta.accountIdEnvVar] ??
              configEnv?.[meta.accountIdEnvVar] ??
              '',
          )),
      active: id === activeProvider,
      requiresApiKey: meta.requiresApiKey,
    });
  }

  for (const [id, customCfg] of customProviders.entries()) {
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    const displayName = customCfg.displayName?.trim() || customCfg.id || id;
    statuses.push({
      id,
      displayName,
      badge: displayName,
      configured: checkConfigured(id, undefined, customCfg.apiKey),
      active: id === activeProvider,
      requiresApiKey: false,
    });
  }

  // Fallback for mocked tests where listBuiltInProviderMetadata is stubbed out.
  if (statuses.length === 0) {
    const meta =
      typeof getProviderMetadata === 'function'
        ? getProviderMetadata(activeProvider)
        : undefined;
    const envVar = meta?.apiKeyEnvVar ?? 'NVIDIA_API_KEY';
    const displayName =
      meta?.displayName ??
      (activeProvider === NVIDIA_NIM_PROVIDER_ID
        ? 'NVIDIA NIM'
        : activeProvider);
    statuses.push({
      id: activeProvider,
      displayName,
      badge: activeProvider === NVIDIA_NIM_PROVIDER_ID ? 'NIM' : displayName,
      configured: checkConfigured(
        activeProvider,
        envVar,
        customProviders.get(activeProvider)?.apiKey,
      ),
      active: true,
      requiresApiKey: meta?.requiresApiKey ?? true,
    });
  }

  return statuses;
}

/**
 * Checks whether an API key is configured for the active provider without ever exposing the key value.
 */
export function hasActiveProviderKey(
  config: Config,
  storedProviderKeys: Record<string, boolean> = {},
): boolean {
  const active = getProviderKeyStatuses(config, storedProviderKeys).find(
    (entry) => entry.active,
  );
  return active?.configured ?? false;
}

/**
 * Checks whether an NVIDIA NIM API key is configured without ever exposing the key value.
 */
export function hasNvidiaNimKey(config: Config): boolean {
  return hasActiveProviderKey(config);
}

export interface StatusColumnItem {
  id: string;
  header: string;
  element: (maxWidth: number) => React.ReactNode;
  width: number;
  isHighPriority: boolean;
}

interface CwdIndicatorProps {
  targetDir: string;
  maxWidth: number;
  debugMode?: boolean;
  debugMessage?: string;
  color?: string;
}

export const CwdIndicator: React.FC<CwdIndicatorProps> = ({
  targetDir,
  maxWidth,
  debugMode,
  debugMessage,
  color = theme.text.primary,
}) => {
  const debugSuffix = debugMode ? ' ' + (debugMessage || '--debug') : '';
  const availableForPath = Math.max(10, maxWidth - debugSuffix.length);
  const displayPath = shortenPath(tildeifyPath(targetDir), availableForPath);

  return (
    <Text color={color}>
      {displayPath}
      {debugMode && <Text color={theme.status.error}>{debugSuffix}</Text>}
    </Text>
  );
};

export const SandboxIndicator: React.FC<{
  isTrustedFolder: boolean | undefined;
}> = ({ isTrustedFolder }) => {
  const config = useConfig();
  const sandboxEnabled = config.getSandboxEnabled();
  if (isTrustedFolder === false) {
    return <Text color={theme.status.warning}>untrusted</Text>;
  }

  const sandbox = process.env['SANDBOX'];
  if (sandbox) {
    return <Text color={theme.status.success}>current process</Text>;
  }

  if (sandboxEnabled) {
    return <Text color={theme.status.success}>all tools</Text>;
  }

  return <Text color={theme.text.secondary}>no sandbox</Text>;
};

function isSidebarItemId(id: string): id is SidebarItemId {
  return ALL_ITEMS.some((i) => i.id === id);
}

/**
 * Collects ordered workspace telemetry items shared by the Sidebar.
 */
export function useStatusColumnItems(
  widthForContext: number,
  storedProviderKeys: Record<string, boolean> = {},
  compact = false,
): {
  columns: StatusColumnItem[];
  showLabels: boolean;
} {
  const uiState = useUIState();
  const { copyModeEnabled, shellModeActive } = useInputState();
  const config = useConfig();
  const settings = useSettings();
  const { vimEnabled, vimMode } = useVimMode();
  const reducedMotion = useReducedMotion();
  const iconMode = useIconMode();
  const checkGlyph = getIconGlyph('success', iconMode);

  const authType = config.getContentGeneratorConfig()?.authType;
  const model = uiState.currentModel;
  const targetDir = config.getTargetDir();
  const debugMode = config.getDebugMode();
  const branchName = uiState.branchName;
  const debugMessage = uiState.debugMessage;
  const errorCount = uiState.errorCount;
  const showErrorDetails = uiState.showErrorDetails;
  const promptTokenCount = uiState.sessionStats?.lastPromptTokenCount ?? 0;
  const openRouterFreeRequestCount = Object.entries(
    uiState.sessionStats?.metrics?.models ?? {},
  ).reduce(
    (total, [modelId, metrics]) =>
      total + (isOpenRouterFreeModel(modelId) ? metrics.api.totalRequests : 0),
    0,
  );
  const isTrustedFolder = uiState.isTrustedFolder;

  const isFullErrorVerbosity = settings.merged.ui.errorVerbosity === 'full';
  const showErrorSummary =
    !showErrorDetails &&
    errorCount > 0 &&
    (isFullErrorVerbosity || debugMode || isDevelopment);
  const displayVimMode = vimEnabled ? vimMode : undefined;

  const items =
    settings.merged.ui.sidebar.items ??
    deriveItemsFromLegacySettings(settings.merged);
  const showLabels = settings.merged.ui.sidebar.showLabels !== false;
  const itemColor = showLabels ? theme.text.primary : theme.ui.comment;

  const columns: StatusColumnItem[] = [];

  const addCol = (
    id: string,
    header: string,
    element: (maxWidth: number) => React.ReactNode,
    dataWidth: number,
    isHighPriority = false,
  ) => {
    columns.push({
      id,
      header: showLabels ? header : '',
      element,
      width: Math.max(dataWidth, showLabels ? header.length : 0),
      isHighPriority,
    });
  };

  if (uiState.showDebugProfiler) {
    addCol('debug', '', () => <DebugProfiler />, 45, true);
  }
  if (displayVimMode) {
    const vimStr = `[${displayVimMode}]`;
    addCol(
      'vim',
      '',
      () => <Text color={theme.text.accent}>{vimStr}</Text>,
      vimStr.length,
      true,
    );
  }
  if (shellModeActive) {
    addCol(
      'shell-mode',
      '',
      () => <Text color={theme.status.warning}>[! shell]</Text>,
      9,
      true,
    );
  }
  if (copyModeEnabled) {
    addCol(
      'copy-mode',
      '',
      () => <Text color={theme.status.warning}>[copy]</Text>,
      6,
      true,
    );
  }
  if (reducedMotion) {
    addCol(
      'reduced-motion',
      '',
      () => <Text color={theme.text.secondary}>[reduced-motion]</Text>,
      16,
      true,
    );
  }

  for (const id of items) {
    if (!isSidebarItemId(id)) continue;
    const itemConfig = ALL_ITEMS.find((i) => i.id === id);
    const header = itemConfig?.header ?? id;

    switch (id) {
      case 'workspace': {
        const fullPath = tildeifyPath(targetDir);
        const debugSuffix = debugMode ? ' ' + (debugMessage || '--debug') : '';
        addCol(
          id,
          header,
          (maxWidth) => (
            <CwdIndicator
              targetDir={targetDir}
              maxWidth={maxWidth}
              debugMode={debugMode}
              debugMessage={debugMessage}
              color={itemColor}
            />
          ),
          fullPath.length + debugSuffix.length,
        );
        break;
      }
      case 'git-branch': {
        if (branchName) {
          addCol(
            id,
            header,
            () => (
              <Text color={itemColor} wrap="truncate-end">
                {branchName}
              </Text>
            ),
            branchName.length,
          );
        }
        break;
      }
      case 'sandbox': {
        let str = 'no sandbox';
        const sandbox = process.env['SANDBOX'];
        if (isTrustedFolder === false) str = 'untrusted';
        else if (sandbox) str = 'current process';
        else if (config.getSandboxEnabled()) str = 'all tools';

        addCol(
          id,
          header,
          () => <SandboxIndicator isTrustedFolder={isTrustedFolder} />,
          str.length,
        );
        break;
      }
      case 'model-name': {
        const str = getDisplayString(model);
        addCol(
          id,
          header,
          () => (
            <Text color={itemColor} wrap="truncate-end">
              {str}
            </Text>
          ),
          str.length,
        );
        break;
      }
      case 'openrouter-quota': {
        if (getActiveProviderId(config) !== OPENROUTER_PROVIDER_ID) break;
        const activeContentConfig = config.getContentGeneratorConfig?.();
        const activeProviderConfig = config.getProviderConfig?.();
        const configEnv = (
          config as { env?: Record<string, string | undefined> }
        ).env;
        const apiKey =
          activeContentConfig?.apiKey?.trim() ||
          activeProviderConfig?.apiKey?.trim() ||
          process.env[OPENROUTER_API_KEY_ENV]?.trim() ||
          configEnv?.[OPENROUTER_API_KEY_ENV]?.trim();
        const baseUrl =
          activeProviderConfig?.baseUrl?.trim() ||
          process.env[OPENROUTER_BASE_URL_ENV]?.trim() ||
          configEnv?.[OPENROUTER_BASE_URL_ENV]?.trim() ||
          OPENROUTER_DEFAULT_BASE_URL;
        addCol(
          id,
          header,
          (maxWidth) => (
            <OpenRouterQuotaDisplay
              apiKey={apiKey}
              baseUrl={baseUrl}
              requestCount={openRouterFreeRequestCount}
              width={maxWidth}
              compact={compact}
            />
          ),
          24,
        );
        break;
      }
      case 'context-used': {
        addCol(
          id,
          header,
          (maxWidth) => (
            <ContextUsageDisplay
              promptTokenCount={promptTokenCount}
              model={model}
              terminalWidth={widthForContext}
              availableWidth={maxWidth}
            />
          ),
          10,
        );
        break;
      }
      case 'memory-usage': {
        addCol(
          id,
          header,
          () => (
            <MemoryUsageDisplay
              color={itemColor}
              isActive={!copyModeEnabled && uiState.constrainHeight}
            />
          ),
          10,
        );
        break;
      }
      case 'session-id': {
        addCol(
          id,
          header,
          () => (
            <Text color={itemColor}>
              {(uiState.sessionStats?.sessionId ?? '').slice(0, 8)}
            </Text>
          ),
          8,
        );
        break;
      }
      case 'hostname': {
        addCol(
          id,
          header,
          () => (
            <Text color={itemColor} wrap="truncate-end">
              {HOSTNAME}
            </Text>
          ),
          HOSTNAME.length,
        );
        break;
      }
      case 'auth': {
        if (!settings.merged.ui.showUserIdentity) break;
        if (!authType) break;
        const statuses = getProviderKeyStatuses(config, storedProviderKeys);
        const configuredCount = statuses.filter((s) => s.configured).length;
        const activeEntry = statuses.find((s) => s.active);
        const baseAuth =
          authType === AuthType.USE_NVIDIA_NIM && activeEntry
            ? `${activeEntry.badge} (${activeEntry.configured ? `key ${checkGlyph}` : 'no key'})`
            : authType;
        const displayStr =
          statuses.length > 1
            ? `${baseAuth} · ${configuredCount}/${statuses.length} keys`
            : baseAuth;
        addCol(
          id,
          header,
          () => (
            <Text color={itemColor} wrap="truncate-end">
              {displayStr}
            </Text>
          ),
          displayStr.length,
        );
        break;
      }
      case 'code-changes': {
        const added =
          uiState.sessionStats?.metrics?.files?.totalLinesAdded ?? 0;
        const removed =
          uiState.sessionStats?.metrics?.files?.totalLinesRemoved ?? 0;
        if (added > 0 || removed > 0) {
          const str = `+${added} -${removed}`;
          addCol(
            id,
            header,
            () => (
              <Text>
                <Text color={theme.status.success}>+{added}</Text>{' '}
                <Text color={theme.status.error}>-{removed}</Text>
              </Text>
            ),
            str.length,
          );
        }
        break;
      }
      case 'mcp-status': {
        // Rendered as a dedicated multi-line section by Sidebar so it can
        // show per-server details without consuming a status-column slot.
        break;
      }
      case 'skill-activity': {
        const historyEvents =
          config
            .getM31aClient?.()
            ?.getChatRecordingService?.()
            ?.getConversation()?.historyEvents ?? [];
        type SkillActivityEntry = NonNullable<
          (typeof historyEvents)[number]['skillActivity']
        >;
        const latest = new Map<
          string,
          { entry: SkillActivityEntry; timestamp: string }
        >();

        for (const event of historyEvents) {
          if (event.type !== 'skill.activity' || !event.skillActivity) {
            continue;
          }
          const entry = event.skillActivity;
          const key = [
            entry.skillName,
            entry.source,
            entry.agentId ?? 'main',
          ].join('|');
          latest.set(key, { entry, timestamp: event.timestamp });
        }

        const activities = [...latest.values()].sort((a, b) =>
          b.timestamp.localeCompare(a.timestamp),
        );
        if (activities.length === 0) break;

        const visibleActivities = activities.slice(0, 3);
        const remainingCount = activities.length - visibleActivities.length;
        const getStatusLabel = (status: SkillActivityEntry['status']) => {
          switch (status) {
            case 'available':
              return 'Available';
            case 'requested':
              return 'Loading';
            case 'awaiting_approval':
              return 'Waiting';
            case 'attached':
              return 'Attached';
            case 'loaded':
              return 'Loaded';
            case 'failed':
              return 'Failed';
            case 'cancelled':
              return 'Cancelled';
            case 'not_activated':
              return 'Not activated';
            default:
              return checkExhaustive(status);
          }
        };
        const getStatusColor = (status: SkillActivityEntry['status']) => {
          switch (status) {
            case 'loaded':
              return theme.status.success;
            case 'attached':
              return theme.text.accent;
            case 'awaiting_approval':
            case 'requested':
              return theme.status.warning;
            case 'failed':
              return theme.status.error;
            case 'available':
            case 'cancelled':
            case 'not_activated':
              return theme.text.secondary;
            default:
              return checkExhaustive(status);
          }
        };

        addCol(
          id,
          header,
          () => (
            <Box flexDirection="column" width="100%">
              {visibleActivities.map(({ entry }) => (
                <Text
                  key={`${entry.skillName}-${entry.source}-${entry.agentId ?? 'main'}`}
                  wrap="truncate-end"
                >
                  <Text color={itemColor}>{entry.skillName}</Text>
                  <Text color={getStatusColor(entry.status)}>
                    {' · '}
                    {getStatusLabel(entry.status)}
                  </Text>
                  <Text color={theme.text.secondary}>
                    {entry.source === 'user-attachment'
                      ? ' (@skill)'
                      : ' (agent)'}
                  </Text>
                </Text>
              ))}
              {remainingCount > 0 && (
                <Text color={theme.text.secondary}>+{remainingCount} more</Text>
              )}
            </Box>
          ),
          Math.min(
            36,
            Math.max(
              12,
              ...visibleActivities.map(
                ({ entry }) => entry.skillName.length + 20,
              ),
            ),
          ),
        );
        break;
      }
      case 'token-count': {
        let total = 0;
        for (const m of Object.values(
          uiState.sessionStats?.metrics?.models ?? {},
        ))
          total += m.tokens.total;
        if (total > 0) {
          const formatted = formatCompactTokenCount(total);
          addCol(
            id,
            header,
            () => <Text color={itemColor}>{formatted} tokens</Text>,
            formatted.length + 7,
          );
        }
        break;
      }
      default:
        checkExhaustive(id);
        break;
    }
  }

  if (showErrorSummary) {
    addCol(
      'error-count',
      '',
      () => <ConsoleSummaryDisplay errorCount={errorCount} />,
      12,
      true,
    );
  }

  return { columns, showLabels };
}
