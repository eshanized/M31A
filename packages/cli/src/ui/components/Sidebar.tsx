import React from 'react';
import { Box, Text, useIsScreenReaderEnabled } from 'ink';
import { loadProviderApiKey } from '@m31a/core';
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
import { useReducedMotion } from '../hooks/useReducedMotion.js';
import { deriveItemsFromLegacySettings } from '../../config/sidebarItems.js';
import { formatCompactTokenCount } from '../utils/formatters.js';
import { formatApprovalModeLabel } from './ApprovalModeIndicator.js';
import { McpSidebarSection } from './McpSidebarSection.js';
import { Icon, getIconGlyph, useIconMode } from '../icons/index.js';

interface SidebarProps {
  width: number;
  compact?: boolean;
}

const COMPACT_MAX_ITEMS = 5;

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
  }, [config, uiState.settingsNonce, uiState.currentModel]);

  const { columns, showLabels } = useStatusColumnItems(
    innerWidth,
    storedProviderKeys,
    compact,
  );
  const reducedMotion = useReducedMotion();
  const iconMode = useIconMode();
  const checkGlyph = getIconGlyph('success', iconMode);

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
  // Display toggles for blocks outside the ordered item list (see
  // DISPLAY_TOGGLES in sidebarItems.ts); all default to shown.
  const showProviderBadge =
    settings.merged.ui.sidebar.showProviderBadge !== false;
  const showApiKeys = settings.merged.ui.sidebar.showApiKeys !== false;
  const showSessionStatus =
    settings.merged.ui.sidebar.showSessionStatus !== false;
  const showFooter = settings.merged.ui.sidebar.showFooter !== false;
  const configuredKeys = providerStatuses.filter((entry) => entry.configured);
  // Authoritative visibility source for sections rendered outside the
  // configurable columns (currently only the thinking-token row, which is
  // part of the configurable `token-count` item). Configurable items are
  // rendered exclusively through `visibleColumns`; no fallback block may
  // reintroduce an item the user has not selected. Sections not governed by
  // this set are the documented automatic sections in `sidebarItems.ts`.
  const selectedItemIds = new Set(
    settings.merged.ui.sidebar.items ??
      deriveItemsFromLegacySettings(settings.merged),
  );
  let thoughtTokens = 0;
  for (const m of Object.values(uiState.sessionStats?.metrics?.models ?? {})) {
    thoughtTokens += m.tokens.thoughts;
  }
  const formattedThoughtTokens =
    thoughtTokens > 0 ? formatCompactTokenCount(thoughtTokens) : undefined;
  const sectionCount = uiState.history.length;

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
            <Icon name="agent" color={theme.text.accent} trailingSpace />
            <Text bold color={theme.text.primary}>
              M31A
            </Text>
          </Text>
          {showProviderBadge && (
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
                  ? `${providerBadge} · key ${checkGlyph}`
                  : `${providerBadge} · no key`}
            </Text>
          )}
        </Box>

        <HorizontalLine dim />

        <Box flexDirection="column" width="100%">
          {visibleColumns.map((col) => {
            const label = getRestrainedLabel(col.id, col.header);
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
                width="100%"
              >
                {showLabels && label && (
                  <Box flexShrink={0}>
                    <Text color={theme.ui.comment} wrap="truncate-end">
                      {compact ? `${label.split(' ')[0]}:` : label}
                    </Text>
                  </Box>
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

          {compact &&
            selectedItemIds.has('token-count') &&
            formattedThoughtTokens && (
              <Box
                flexDirection="row"
                justifyContent="space-between"
                width="100%"
              >
                {showLabels && (
                  <Box flexShrink={0}>
                    <Text color={theme.ui.comment} wrap="truncate-end">
                      think:
                    </Text>
                  </Box>
                )}
                <Text color={theme.text.secondary} wrap="truncate-end">
                  {formattedThoughtTokens} tok
                </Text>
              </Box>
            )}

          {selectedItemIds.has('mcp-status') &&
            uiState.mcpStatusPanelVisible && (
              <McpSidebarSection
                compact={compact || isShortTerminal || width < 32}
              />
            )}

          {showUserIdentity &&
            showApiKeys &&
            providerStatuses.length > 0 &&
            (compact || terminalHeight < 18 ? (
              <Box
                flexDirection="row"
                justifyContent="space-between"
                width="100%"
              >
                {showLabels && (
                  <Box flexShrink={0}>
                    <Text color={theme.ui.comment} wrap="truncate-end">
                      keys:
                    </Text>
                  </Box>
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
                      ? configuredKeys
                          .map((p) => `${p.badge} ${checkGlyph}`)
                          .join(' · ')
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
                    ? `key ${checkGlyph}`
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
                        {provider.active ? (
                          <>
                            <Icon
                              name="active"
                              color={theme.text.primary}
                              trailingSpace
                            />
                            {provider.displayName}
                          </>
                        ) : (
                          provider.displayName
                        )}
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

        {!compact && showSessionStatus && (
          <Box
            flexDirection="column"
            width="100%"
            marginTop={isShortTerminal ? 0 : 1}
          >
            <StatusDisplay hideContextSummary={false} />
            <TodoTray />
          </Box>
        )}
        {compact && showSessionStatus && <TodoTray />}
      </Box>

      {!compact && showFooter && (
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
          {selectedItemIds.has('token-count') && formattedThoughtTokens && (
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
