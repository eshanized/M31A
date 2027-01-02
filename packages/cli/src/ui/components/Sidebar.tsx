import React from 'react';
import { Box, Text, useIsScreenReaderEnabled } from 'ink';
import { getDisplayString, loadProviderApiKey } from '@m31a/core';
import { theme } from '../semantic-colors.js';
import { HorizontalLine } from './shared/HorizontalLine.js';
import {
  CwdIndicator,
  SandboxIndicator,
  useStatusColumnItems,
  getProviderKeyStatuses,
} from './statusColumns.js';
import { useUIState } from '../contexts/UIStateContext.js';
import { useInputState } from '../contexts/InputContext.js';
import { useConfig } from '../contexts/ConfigContext.js';
import { useSettings } from '../contexts/SettingsContext.js';
import { TodoTray, findLatestTodoList } from './messages/Todo.js';
import { StatusDisplay } from './StatusDisplay.js';
import { ContextUsageDisplay } from './ContextUsageDisplay.js';
import { useReducedMotion } from '../hooks/useReducedMotion.js';
import { deriveItemsFromLegacySettings } from '../../config/sidebarItems.js';
import { formatCompactTokenCount } from '../utils/formatters.js';
import { formatApprovalModeLabel } from './ApprovalModeIndicator.js';
import { getContextUsage } from '../utils/contextUsage.js';
import { DEFAULT_COMPRESSION_THRESHOLD } from '../constants.js';
import { Icon, getIconGlyph, useIconMode } from '../icons/index.js';

interface SidebarProps {
  width: number;
  compact?: boolean;
}

type CardKind = 'workspace' | 'model' | 'metrics';

interface MetricCell {
  id: string;
  label: string;
  value: React.ReactNode;
  subvalue?: string;
}

const COMPACT_MAX_ITEMS = 5;

const WORKSPACE_IDS = new Set(['workspace', 'git-branch', 'sandbox']);
const MODEL_IDS = new Set(['model-name', 'context-used']);
const METRIC_IDS = new Set(['code-changes', 'token-count']);

const TRANSIENT_IDS = new Set([
  'debug',
  'vim',
  'shell-mode',
  'copy-mode',
  'reduced-motion',
  'error-count',
]);

function getRestrainedLabel(id: string, header: string): string {
  if (id === 'workspace') {
    return 'workspace';
  }
  return header;
}

function getCardOrder(orderedIds: readonly string[]): CardKind[] {
  const order: CardKind[] = [];
  const push = (kind: CardKind) => {
    if (!order.includes(kind)) {
      order.push(kind);
    }
  };
  for (const id of orderedIds) {
    if (WORKSPACE_IDS.has(id)) push('workspace');
    else if (MODEL_IDS.has(id)) push('model');
    else if (METRIC_IDS.has(id)) push('metrics');
  }
  if (!order.includes('metrics')) {
    order.push('metrics');
  }
  return order;
}

const ContextUsageBar: React.FC<{
  percentage: number;
  width: number;
  threshold: number;
}> = ({ percentage, width, threshold }) => {
  const barWidth = Math.max(8, Math.min(width, 40));
  const clamped = Number.isFinite(percentage)
    ? Math.max(0, Math.min(1, percentage))
    : 0;
  const filled =
    clamped <= 0
      ? 0
      : Math.min(barWidth, Math.max(1, Math.round(clamped * barWidth)));
  const empty = barWidth - filled;
  const fillColor =
    percentage >= 1.0
      ? theme.status.error
      : percentage >= threshold
        ? theme.status.warning
        : theme.text.accent;

  return (
    <Text>
      {filled > 0 && <Text color={fillColor}>{'▓'.repeat(filled)}</Text>}
      {empty > 0 && (
        <Text color={theme.border.default} dimColor>
          {'░'.repeat(empty)}
        </Text>
      )}
    </Text>
  );
};

/**
 * Right-hand workspace sidebar displaying M31A branding and dashboard cards.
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

  const { columns, showLabels } = useStatusColumnItems(innerWidth);
  const reducedMotion = useReducedMotion();
  const iconMode = useIconMode();
  const checkGlyph = getIconGlyph('success', iconMode);
  const hasTodos = React.useMemo(
    () => Boolean(findLatestTodoList(uiState.history)?.todos?.length),
    [uiState.history],
  );

  if (isScreenReaderEnabled) {
    return null;
  }

  const terminalHeight = uiState.terminalHeight ?? 24;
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
  // Display toggles for blocks outside the ordered item list (see
  // DISPLAY_TOGGLES in sidebarItems.ts); all default to shown.
  const showProviderBadge =
    settings.merged.ui.sidebar.showProviderBadge !== false;
  const showSessionStatus =
    settings.merged.ui.sidebar.showSessionStatus !== false;
  const showFooter = settings.merged.ui.sidebar.showFooter !== false;
  const orderedItemIds =
    settings.merged.ui.sidebar.items ??
    deriveItemsFromLegacySettings(settings.merged);
  const selectedItemIds = new Set(orderedItemIds);

  let totalTokens = 0;
  let thoughtTokens = 0;
  for (const m of Object.values(uiState.sessionStats?.metrics?.models ?? {})) {
    totalTokens += m.tokens.total;
    thoughtTokens += m.tokens.thoughts;
  }
  const formattedTotalTokens =
    totalTokens > 0 ? formatCompactTokenCount(totalTokens) : undefined;
  const formattedThoughtTokens =
    thoughtTokens > 0 ? formatCompactTokenCount(thoughtTokens) : undefined;
  const linesAdded = uiState.sessionStats?.metrics?.files?.totalLinesAdded ?? 0;
  const linesRemoved =
    uiState.sessionStats?.metrics?.files?.totalLinesRemoved ?? 0;
  const sectionCount = uiState.history.length;

  const targetDir = config.getTargetDir();
  const debugMode = config.getDebugMode();
  const debugMessage = uiState.debugMessage;
  const branchName = uiState.branchName;
  const isTrustedFolder = uiState.isTrustedFolder;
  const itemColor = showLabels ? theme.text.primary : theme.ui.comment;

  const sandboxText = (() => {
    if (isTrustedFolder === false) return 'untrusted';
    if (process.env['SANDBOX']) return 'current process';
    if (config.getSandboxEnabled()) return 'all tools';
    return 'no sandbox';
  })();

  const hasWorkspacePath = selectedItemIds.has('workspace');
  const hasBranch = selectedItemIds.has('git-branch') && Boolean(branchName);
  const hasSandbox = selectedItemIds.has('sandbox');
  const branchLineWidth =
    (hasBranch ? (branchName?.length ?? 0) + 2 : 0) +
    (hasBranch && hasSandbox ? 3 : 0) +
    (hasSandbox ? sandboxText.length : 0);
  const combineBranchAndSandbox =
    hasBranch && hasSandbox && branchLineWidth <= innerWidth;

  const hasModel = selectedItemIds.has('model-name');
  const hasContext = selectedItemIds.has('context-used');
  const promptTokenCount = uiState.sessionStats?.lastPromptTokenCount ?? 0;
  const contextUsage = getContextUsage(
    promptTokenCount,
    uiState.currentModel,
    settings.merged.model?.contextWindow,
  );
  const compressionThreshold =
    settings.merged.model?.compressionThreshold ??
    DEFAULT_COMPRESSION_THRESHOLD;

  const metrics: MetricCell[] = [];
  for (const id of orderedItemIds) {
    if (
      id === 'code-changes' &&
      (linesAdded > 0 || linesRemoved > 0) &&
      !metrics.some((m) => m.id === 'code-changes')
    ) {
      metrics.push({
        id: 'code-changes',
        label: 'diff',
        value: (
          <Text>
            <Text color={theme.status.success}>+{linesAdded}</Text>
            <Text color={theme.ui.comment}> / </Text>
            <Text color={theme.status.error}>-{linesRemoved}</Text>
          </Text>
        ),
      });
    } else if (
      id === 'token-count' &&
      formattedTotalTokens &&
      !metrics.some((m) => m.id === 'token-count')
    ) {
      metrics.push({
        id: 'token-count',
        label: 'tokens',
        value: <Text color={itemColor}>{formattedTotalTokens}</Text>,
        subvalue: formattedThoughtTokens
          ? `${formattedThoughtTokens} think`
          : undefined,
      });
    }
  }
  if (showFooter) {
    metrics.push({
      id: 'turns',
      label: 'turns',
      value: <Text color={theme.text.secondary}>{sectionCount}</Text>,
    });
  }

  const transientColumns = columns.filter((col) => TRANSIENT_IDS.has(col.id));
  const useMetricGrid = innerWidth >= 26 && metrics.length >= 2;
  const metricColWidth =
    metrics.length > 0 ? Math.floor(innerWidth / metrics.length) : innerWidth;

  const skillCount =
    config.getSkillManager?.()?.getSkills?.().length ??
    config.getSkillManager?.()?.getDisplayableSkills().length ??
    0;
  const hasStatusSummary =
    Boolean(process.env['M31A_SYSTEM_MD']) ||
    (!settings.merged.ui.hideContextSummary &&
      (uiState.m31aMdFileCount > 0 ||
        skillCount > 0 ||
        (uiState.backgroundTaskCount ?? 0) > 0));

  const cards: React.ReactNode[] = [];
  for (const kind of getCardOrder(orderedItemIds)) {
    if (kind === 'workspace' && (hasWorkspacePath || hasBranch || hasSandbox)) {
      const workspaceRows: React.ReactNode[] = [];
      let renderedCombined = false;
      const seenWorkspace = new Set<string>();
      for (const id of orderedItemIds) {
        if (!WORKSPACE_IDS.has(id) || seenWorkspace.has(id)) continue;
        seenWorkspace.add(id);
        if (id === 'workspace' && hasWorkspacePath) {
          workspaceRows.push(
            <CwdIndicator
              key="ws-path"
              targetDir={targetDir}
              maxWidth={innerWidth}
              debugMode={debugMode}
              debugMessage={debugMessage}
              color={itemColor}
            />,
          );
        } else if (
          combineBranchAndSandbox &&
          branchName &&
          (id === 'git-branch' || id === 'sandbox')
        ) {
          if (renderedCombined) continue;
          renderedCombined = true;
          const branchEl = (
            <Box key="ws-branch-part" flexDirection="row">
              <Box flexShrink={0} marginRight={1}>
                <Icon name="branch" color={theme.text.secondary} />
              </Box>
              <Text color={itemColor} wrap="truncate-end">
                {branchName}
              </Text>
            </Box>
          );
          const sandboxEl = (
            <SandboxIndicator
              key="ws-sandbox-part"
              isTrustedFolder={isTrustedFolder}
            />
          );
          workspaceRows.push(
            <Box
              key="ws-branch-sandbox"
              flexDirection="row"
              width="100%"
              overflow="hidden"
            >
              {id === 'sandbox' ? (
                <>
                  {sandboxEl}
                  <Text color={theme.ui.comment}>{' · '}</Text>
                  {branchEl}
                </>
              ) : (
                <>
                  {branchEl}
                  <Text color={theme.ui.comment}>{' · '}</Text>
                  {sandboxEl}
                </>
              )}
            </Box>,
          );
        } else if (
          !combineBranchAndSandbox &&
          id === 'git-branch' &&
          hasBranch &&
          branchName
        ) {
          workspaceRows.push(
            <Box
              key="ws-branch"
              flexDirection="row"
              width="100%"
              overflow="hidden"
            >
              <Box flexShrink={0} marginRight={1}>
                <Icon name="branch" color={theme.text.secondary} />
              </Box>
              <Box flexShrink={1} overflow="hidden">
                <Text color={itemColor} wrap="truncate-end">
                  {branchName}
                </Text>
              </Box>
            </Box>,
          );
        } else if (!combineBranchAndSandbox && id === 'sandbox' && hasSandbox) {
          workspaceRows.push(
            <SandboxIndicator
              key="ws-sandbox"
              isTrustedFolder={isTrustedFolder}
            />,
          );
        }
      }
      cards.push(
        <Box key="card-workspace" flexDirection="column" width="100%">
          {workspaceRows}
        </Box>,
      );
    } else if (kind === 'model' && (hasModel || hasContext)) {
      const modelRows: React.ReactNode[] = [];
      const seenModel = new Set<string>();
      for (const id of orderedItemIds) {
        if (!MODEL_IDS.has(id) || seenModel.has(id)) continue;
        seenModel.add(id);
        if (id === 'model-name' && hasModel) {
          modelRows.push(
            <Text key="model-name" color={itemColor} wrap="truncate-end">
              {getDisplayString(uiState.currentModel)}
            </Text>,
          );
        } else if (id === 'context-used' && hasContext) {
          modelRows.push(
            <React.Fragment key="model-context">
              <Box
                flexDirection="row"
                justifyContent={showLabels ? 'flex-start' : 'space-between'}
                width="100%"
              >
                {showLabels && (
                  <Box flexShrink={0} marginRight={1}>
                    <Text color={theme.ui.comment}>ctx</Text>
                  </Box>
                )}
                <Box flexShrink={1} overflow="hidden">
                  <ContextUsageDisplay
                    promptTokenCount={promptTokenCount}
                    model={uiState.currentModel}
                    terminalWidth={innerWidth}
                    availableWidth={
                      showLabels ? Math.max(6, innerWidth - 4) : innerWidth
                    }
                    showRemaining={false}
                  />
                </Box>
              </Box>
              {contextUsage.total !== null && (
                <ContextUsageBar
                  percentage={contextUsage.percentage}
                  width={innerWidth}
                  threshold={compressionThreshold}
                />
              )}
            </React.Fragment>,
          );
        }
      }
      cards.push(
        <Box key="card-model" flexDirection="column" width="100%">
          {modelRows}
        </Box>,
      );
    } else if (kind === 'metrics' && metrics.length > 0) {
      cards.push(
        <Box key="card-metrics" flexDirection="column" width="100%">
          {useMetricGrid ? (
            <Box flexDirection="row" width="100%">
              {metrics.map((metric) => (
                <Box
                  key={metric.id}
                  flexDirection="column"
                  width={metricColWidth}
                  flexGrow={1}
                  overflow="hidden"
                >
                  {showLabels && (
                    <Text color={theme.ui.comment} wrap="truncate-end">
                      {metric.label}
                    </Text>
                  )}
                  <Box overflow="hidden">{metric.value}</Box>
                  {metric.subvalue && (
                    <Text color={theme.text.secondary} wrap="truncate-end">
                      {metric.subvalue}
                    </Text>
                  )}
                </Box>
              ))}
            </Box>
          ) : (
            metrics.map((metric) => (
              <Box key={metric.id} flexDirection="column" width="100%">
                <Box
                  flexDirection="row"
                  justifyContent="space-between"
                  width="100%"
                >
                  {showLabels && (
                    <Text color={theme.ui.comment}>{metric.label}</Text>
                  )}
                  {metric.value}
                </Box>
                {metric.subvalue && (
                  <Box justifyContent="flex-end" width="100%">
                    <Text color={theme.text.secondary}>{metric.subvalue}</Text>
                  </Box>
                )}
              </Box>
            ))
          )}
        </Box>,
      );
    }
  }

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

        {compact ? (
          <Box flexDirection="column" width="100%">
            {visibleColumns.map((col) => {
              const label = getRestrainedLabel(col.id, col.header);
              return (
                <Box
                  key={col.id}
                  flexDirection="row"
                  justifyContent="space-between"
                  width="100%"
                >
                  {showLabels && label && (
                    <Box flexShrink={0}>
                      <Text color={theme.ui.comment} wrap="truncate-end">
                        {label.split(' ')[0]}:
                      </Text>
                    </Box>
                  )}
                  <Box
                    flexShrink={1}
                    marginLeft={showLabels && label ? 1 : 0}
                    overflow="hidden"
                  >
                    {col.element(
                      showLabels && label
                        ? Math.max(6, innerWidth - label.length - 1)
                        : innerWidth,
                    )}
                  </Box>
                </Box>
              );
            })}

            {selectedItemIds.has('token-count') && formattedThoughtTokens && (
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
          </Box>
        ) : (
          <Box flexDirection="column" width="100%">
            {transientColumns.length > 0 && (
              <Box flexDirection="column" width="100%">
                {transientColumns.map((col) => (
                  <Box key={col.id} overflow="hidden">
                    {col.element(innerWidth)}
                  </Box>
                ))}
                {cards.length > 0 && <HorizontalLine dim />}
              </Box>
            )}

            {cards.map((card, index) => (
              <React.Fragment key={index}>
                {index > 0 && <HorizontalLine dim />}
                {card}
              </React.Fragment>
            ))}

            {showSessionStatus && (hasStatusSummary || hasTodos) && (
              <Box flexDirection="column" width="100%">
                {(cards.length > 0 || transientColumns.length > 0) && (
                  <HorizontalLine dim />
                )}
                <StatusDisplay hideContextSummary={false} flush />
                <TodoTray />
              </Box>
            )}
          </Box>
        )}

        {compact && showSessionStatus && <TodoTray />}
      </Box>

      {!compact && showFooter && (
        <Box flexDirection="column" width="100%">
          <HorizontalLine dim />
          <Box flexDirection="row" justifyContent="space-between" width="100%">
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
            <Box flexShrink={0} marginLeft={1}>
              <Text color={theme.ui.comment}>Alt+S hide</Text>
            </Box>
          </Box>
        </Box>
      )}
    </Box>
  );
};

export const Sidebar = React.memo(SidebarInner);
