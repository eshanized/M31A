import React from 'react';
import { Box, Text, useIsScreenReaderEnabled } from 'ink';
import { getDisplayString, loadProviderApiKey } from '@m31a/core';
import { theme } from '../semantic-colors.js';
import { HorizontalLine } from './shared/HorizontalLine.js';
import {
  useStatusColumnItems,
  getProviderKeyStatuses,
} from './statusColumns.js';
import { useUIState } from '../contexts/UIStateContext.js';
import { useInputState } from '../contexts/InputContext.js';
import { useConfig } from '../contexts/ConfigContext.js';
import { useSettings } from '../contexts/SettingsContext.js';
import { TodoTray } from './messages/Todo.js';
import { StatusDisplay } from './StatusDisplay.js';
import { ContextUsageDisplay } from './ContextUsageDisplay.js';
import { useReducedMotion } from '../hooks/useReducedMotion.js';
import { formatCompactTokenCount } from '../utils/formatters.js';
import { formatApprovalModeLabel } from './ApprovalModeIndicator.js';

interface SidebarProps {
  width: number;
  compact?: boolean;
}

const COMPACT_MAX_ITEMS = 5;

const ENV_GROUP_IDS = new Set([
  'workspace',
  'git-branch',
  'sandbox',
  'hostname',
]);

const INLINE_VALUE_IDS = new Set([
  'git-branch',
  'sandbox',
  'context-used',
  'memory-usage',
  'session-id',
  'hostname',
  'code-changes',
  'token-count',
]);

function getSidebarGroup(id: string): 'meta' | 'env' | 'session' {
  if (
    id === 'debug' ||
    id === 'vim' ||
    id === 'shell-mode' ||
    id === 'copy-mode' ||
    id === 'reduced-motion' ||
    id === 'error-count'
  ) {
    return 'meta';
  }
  return ENV_GROUP_IDS.has(id) ? 'env' : 'session';
}

function getRestrainedLabel(id: string, header: string): string {
  if (id === 'workspace') {
    return 'workspace';
  }
  return header;
}

/**
 * Right-hand workspace sidebar displaying M31A branding and vertical telemetry sections.
 */
const SidebarInner: React.FC<SidebarProps> = ({ width, compact = false }) => {
  const isScreenReaderEnabled = useIsScreenReaderEnabled();
  const uiState = useUIState();
  const { copyModeEnabled, shellModeActive } = useInputState();
  const config = useConfig();
  const settings = useSettings();
  const innerWidth = Math.max(10, width - 3);
  const [storedProviderKeys, setStoredProviderKeys] = React.useState<
    Record<string, boolean>
  >({});

  React.useEffect(() => {
    if (
      process.env['VITEST'] === 'true' ||
      typeof loadProviderApiKey !== 'function'
    ) {
      return;
    }
    let cancelled = false;
    const providerIds = getProviderKeyStatuses(config).map((p) => p.id);
    void Promise.all(
      providerIds.map(async (id) => {
        try {
          const stored = await loadProviderApiKey(id);
          return [id, Boolean(stored?.trim())] as const;
        } catch {
          return [id, false] as const;
        }
      }),
    ).then((entries) => {
      if (cancelled) return;
      const next: Record<string, boolean> = {};
      for (const [id, present] of entries) {
        if (present) {
          next[id] = true;
        }
      }
      setStoredProviderKeys((prev) => {
        const prevKeys = Object.keys(prev);
        const nextKeys = Object.keys(next);
        if (
          prevKeys.length === nextKeys.length &&
          nextKeys.every((k) => prev[k] === next[k])
        ) {
          return prev;
        }
        return next;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [
    config,
    uiState.dialogsVisible,
    uiState.settingsNonce,
    uiState.currentModel,
  ]);

  const { columns, showLabels } = useStatusColumnItems(
    innerWidth,
    storedProviderKeys,
    compact,
  );
  const reducedMotion = useReducedMotion();

  if (isScreenReaderEnabled) {
    return null;
  }

  const terminalHeight = uiState.terminalHeight ?? 24;
  const isShortTerminal = terminalHeight < 22;

  const maxCompactItems =
    terminalHeight < 18 ? 3 : width < 28 ? 4 : COMPACT_MAX_ITEMS;

  const visibleColumns = compact ? columns.slice(0, maxCompactItems) : columns;
  const visibleIds = new Set(visibleColumns.map((col) => col.id));

  const isProviderConfigured = Boolean(
    config.getContentGeneratorConfig()?.authType,
  );
  const providerStatuses = getProviderKeyStatuses(config, storedProviderKeys);
  const activeStatus =
    providerStatuses.find((entry) => entry.active) ?? providerStatuses[0];
  const providerBadge = activeStatus?.badge ?? 'NIM';
  const keyPresent = activeStatus?.configured ?? false;
  const showUserIdentity = settings.merged.ui.showUserIdentity !== false;
  const configuredKeys = providerStatuses.filter((entry) => entry.configured);
  const model = uiState.currentModel || config.getModel();
  const sessionId = (
    uiState.sessionStats?.sessionId ||
    config.getSessionId() ||
    ''
  ).slice(0, 8);
  const promptTokenCount = uiState.sessionStats?.lastPromptTokenCount ?? 0;
  let totalTokens = 0;
  let thoughtTokens = 0;
  for (const m of Object.values(uiState.sessionStats?.metrics?.models ?? {})) {
    totalTokens += m.tokens.total;
    thoughtTokens += m.tokens.thoughts;
  }
  const formattedTokens = formatCompactTokenCount(totalTokens);
  const formattedThoughtTokens =
    thoughtTokens > 0 ? formatCompactTokenCount(thoughtTokens) : undefined;
  const sectionCount = uiState.history.length;

  const lastGroup =
    visibleColumns.length > 0
      ? getSidebarGroup(visibleColumns[visibleColumns.length - 1].id)
      : undefined;

  return (
    <Box
      flexDirection="column"
      width={width}
      height={compact ? undefined : '100%'}
      flexShrink={0}
      flexGrow={0}
      borderStyle="single"
      borderLeft
      borderRight={false}
      borderTop={false}
      borderBottom={false}
      borderColor={theme.border.default}
      borderDimColor
      paddingLeft={1}
      paddingRight={1}
      justifyContent="space-between"
      overflow="hidden"
    >
      <Box flexDirection="column" width="100%">
        <Box flexDirection="row" justifyContent="space-between" width="100%">
          <Text>
            <Text color={theme.text.accent}>◈ </Text>
            <Text bold color={theme.text.primary}>
              M31A
            </Text>
          </Text>
          <Text
            color={
              !isProviderConfigured
                ? theme.text.secondary
                : keyPresent
                  ? theme.status.success
                  : theme.status.warning
            }
            wrap="truncate-end"
          >
            {!isProviderConfigured
              ? 'SETUP'
              : keyPresent
                ? `${providerBadge} · key ✓`
                : `${providerBadge} · no key`}
          </Text>
        </Box>

        <HorizontalLine dim />

        <Box flexDirection="column" width="100%">
          {visibleColumns.map((col, idx) => {
            const label = getRestrainedLabel(col.id, col.header);
            const currentGroup = getSidebarGroup(col.id);
            const prevGroup =
              idx > 0 ? getSidebarGroup(visibleColumns[idx - 1].id) : undefined;
            const isGroupStart =
              !compact &&
              !isShortTerminal &&
              idx > 0 &&
              currentGroup !== prevGroup;
            const useInlineRow =
              compact ||
              (showLabels &&
                Boolean(label) &&
                INLINE_VALUE_IDS.has(col.id) &&
                innerWidth >= 18);

            return (
              <Box
                key={col.id}
                flexDirection={useInlineRow ? 'row' : 'column'}
                justifyContent={useInlineRow ? 'space-between' : 'flex-start'}
                marginTop={isGroupStart ? 1 : 0}
                width="100%"
              >
                {showLabels && label && (
                  <Text color={theme.ui.comment} wrap="truncate-end">
                    {compact ? `${label.split(' ')[0]}:` : label}
                  </Text>
                )}
                <Box
                  flexShrink={1}
                  marginLeft={useInlineRow && showLabels && label ? 1 : 0}
                  overflow="hidden"
                >
                  {col.element(
                    useInlineRow && showLabels && label
                      ? Math.max(6, innerWidth - label.length - 1)
                      : innerWidth,
                  )}
                </Box>
              </Box>
            );
          })}

          {!visibleIds.has('model-name') && model && (
            <Box
              flexDirection={compact ? 'row' : 'column'}
              justifyContent={compact ? 'space-between' : 'flex-start'}
              marginTop={
                !compact &&
                !isShortTerminal &&
                lastGroup !== undefined &&
                lastGroup !== 'session'
                  ? 1
                  : 0
              }
              width="100%"
            >
              {showLabels && (
                <Text color={theme.ui.comment} wrap="truncate-end">
                  {compact ? '/model:' : '/model'}
                </Text>
              )}
              <Text color={theme.text.primary} wrap="truncate-end">
                {getDisplayString(model)}
              </Text>
            </Box>
          )}

          {!visibleIds.has('context-used') && (
            <Box
              flexDirection={
                compact || (showLabels && innerWidth >= 18) ? 'row' : 'column'
              }
              justifyContent={
                compact || (showLabels && innerWidth >= 18)
                  ? 'space-between'
                  : 'flex-start'
              }
              width="100%"
            >
              {showLabels && (
                <Text color={theme.ui.comment} wrap="truncate-end">
                  {compact ? 'context:' : 'context'}
                </Text>
              )}
              <ContextUsageDisplay
                promptTokenCount={promptTokenCount}
                model={model}
                terminalWidth={innerWidth}
              />
            </Box>
          )}

          {compact && !visibleIds.has('token-count') && (
            <Box
              flexDirection="row"
              justifyContent="space-between"
              width="100%"
            >
              {showLabels && (
                <Text color={theme.ui.comment} wrap="truncate-end">
                  tokens:
                </Text>
              )}
              <Text color={theme.text.secondary} wrap="truncate-end">
                {formattedTokens} tok
              </Text>
            </Box>
          )}

          {compact && formattedThoughtTokens && (
            <Box
              flexDirection="row"
              justifyContent="space-between"
              width="100%"
            >
              {showLabels && (
                <Text color={theme.ui.comment} wrap="truncate-end">
                  think:
                </Text>
              )}
              <Text color={theme.text.secondary} wrap="truncate-end">
                {formattedThoughtTokens} tok
              </Text>
            </Box>
          )}

          {showUserIdentity &&
            providerStatuses.length > 0 &&
            (compact || terminalHeight < 18 ? (
              <Box
                flexDirection="row"
                justifyContent="space-between"
                width="100%"
              >
                {showLabels && (
                  <Text color={theme.ui.comment} wrap="truncate-end">
                    keys:
                  </Text>
                )}
                <Box
                  flexShrink={1}
                  marginLeft={showLabels ? 1 : 0}
                  overflow="hidden"
                >
                  <Text
                    color={
                      configuredKeys.length > 0
                        ? theme.status.success
                        : theme.ui.comment
                    }
                    wrap="truncate-end"
                  >
                    {configuredKeys.length > 0
                      ? configuredKeys.map((p) => `${p.badge} ✓`).join(' · ')
                      : `0/${providerStatuses.length} keys`}
                  </Text>
                </Box>
              </Box>
            ) : (
              <Box
                flexDirection="column"
                width="100%"
                marginTop={isShortTerminal ? 0 : 1}
              >
                {showLabels && (
                  <Text color={theme.ui.comment} wrap="truncate-end">
                    api keys ({configuredKeys.length}/{providerStatuses.length})
                  </Text>
                )}
                {providerStatuses.map((provider) => {
                  const statusLabel = provider.configured
                    ? 'key ✓'
                    : provider.requiresApiKey
                      ? 'no key'
                      : 'optional';
                  const statusColor = provider.configured
                    ? theme.status.success
                    : provider.active && provider.requiresApiKey
                      ? theme.status.warning
                      : theme.ui.comment;
                  return (
                    <Box
                      key={provider.id}
                      flexDirection="row"
                      justifyContent="space-between"
                      width="100%"
                    >
                      <Text
                        color={
                          provider.active
                            ? theme.text.primary
                            : theme.text.secondary
                        }
                        wrap="truncate-end"
                      >
                        {provider.active
                          ? `• ${provider.displayName}`
                          : provider.displayName}
                      </Text>
                      <Box flexShrink={0} marginLeft={1}>
                        <Text color={statusColor}>{statusLabel}</Text>
                      </Box>
                    </Box>
                  );
                })}
              </Box>
            ))}
        </Box>

        {!compact && (
          <Box
            flexDirection="column"
            width="100%"
            marginTop={isShortTerminal ? 0 : 1}
          >
            <StatusDisplay hideContextSummary={false} />
            <TodoTray />
          </Box>
        )}
      </Box>

      {!compact && (
        <Box
          flexDirection="column"
          width="100%"
          marginTop={isShortTerminal ? 0 : 1}
        >
          <HorizontalLine dim />
          <Box flexDirection="row" flexWrap="wrap" columnGap={1}>
            {uiState.showApprovalModeIndicator && (
              <Text color={theme.text.accent}>
                [{formatApprovalModeLabel(uiState.showApprovalModeIndicator)}]
              </Text>
            )}
            {shellModeActive && !visibleIds.has('shell-mode') && (
              <Text color={theme.status.warning}>[! shell]</Text>
            )}
            {copyModeEnabled && !visibleIds.has('copy-mode') && (
              <Text color={theme.status.warning}>[copy]</Text>
            )}
            {reducedMotion && !visibleIds.has('reduced-motion') && (
              <Text color={theme.text.secondary}>[reduced-motion]</Text>
            )}
          </Box>
          {(!visibleIds.has('session-id') && sessionId) ||
          !visibleIds.has('token-count') ? (
            <Box justifyContent="space-between" width="100%">
              {!visibleIds.has('session-id') && sessionId ? (
                <Text color={theme.text.secondary} wrap="truncate-end">
                  ses:{sessionId}
                </Text>
              ) : (
                <Box />
              )}
              {!visibleIds.has('token-count') && (
                <Text color={theme.text.secondary}>{formattedTokens} tok</Text>
              )}
            </Box>
          ) : null}
          {formattedThoughtTokens && (
            <Box justifyContent="space-between" width="100%">
              <Text color={theme.ui.comment}>think:</Text>
              <Text color={theme.text.secondary}>
                {formattedThoughtTokens} tok
              </Text>
            </Box>
          )}
          <Box justifyContent="space-between" width="100%">
            <Text color={theme.text.secondary}>turns: {sectionCount}</Text>
            <Text color={theme.ui.comment}>Alt+S hide</Text>
          </Box>
        </Box>
      )}
    </Box>
  );
};

export const Sidebar = React.memo(SidebarInner);
