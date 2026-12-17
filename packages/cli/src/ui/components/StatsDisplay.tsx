import React, { useContext, useMemo } from 'react';
import { Box, Text } from 'ink';
import { LlmRole, getDisplayString, type ToolCallStats } from '@m31a/core';
import { ThemedGradient } from './ThemedGradient.js';
import { HorizontalLine } from './shared/HorizontalLine.js';
import { theme } from '../semantic-colors.js';
import { formatDuration } from '../utils/formatters.js';
import {
  useSessionStats,
  type ModelMetrics,
  type RoleMetrics,
} from '../contexts/SessionContext.js';
import { UIStateContext } from '../contexts/UIStateContext.js';
import { useSettings } from '../contexts/SettingsContext.js';
import {
  getStatusColor,
  TOOL_SUCCESS_RATE_HIGH,
  TOOL_SUCCESS_RATE_MEDIUM,
  USER_AGREEMENT_RATE_HIGH,
  USER_AGREEMENT_RATE_MEDIUM,
} from '../utils/displayUtils.js';
import {
  calculateAverageLatency,
  computeSessionStats,
} from '../utils/computeStats.js';
import { Icon, getIconGlyph } from '../icons/index.js';

const MAX_TOOL_ROWS = 5;
const SPLIT_BAR_WIDTH = 10;

const formatTokenCount = (count: number): string =>
  count.toLocaleString('en-US');

interface StatRowProps {
  title: string;
  labelWidth?: number;
  children: React.ReactNode;
}

const StatRow: React.FC<StatRowProps> = ({
  title,
  labelWidth = 17,
  children,
}) => (
  <Box width="100%">
    <Box width={labelWidth} flexShrink={0}>
      <Text color={theme.text.secondary} wrap="truncate-end">
        {title}
      </Text>
    </Box>
    <Box flexShrink={1} overflow="hidden">
      {children}
    </Box>
  </Box>
);

interface SubStatRowProps {
  title: string;
  labelWidth?: number;
  children: React.ReactNode;
}

const SubStatRow: React.FC<SubStatRowProps> = ({
  title,
  labelWidth = 17,
  children,
}) => (
  <Box paddingLeft={2} width="100%">
    <Box width={Math.max(10, labelWidth - 2)} flexShrink={0}>
      <Text color={theme.ui.comment} wrap="truncate-end">
        <Icon name="expand" color={theme.ui.comment} trailingSpace />
        {title}
      </Text>
    </Box>
    <Box flexShrink={1} overflow="hidden">
      {children}
    </Box>
  </Box>
);

interface SectionProps {
  title: string;
  children: React.ReactNode;
}

const Section: React.FC<SectionProps> = ({ title, children }) => (
  <Box flexDirection="column" width="100%">
    <Text bold color={theme.text.primary}>
      {title}
    </Text>
    {children}
  </Box>
);

interface ActivitySplitBarProps {
  apiTimePercent: number;
  toolTimePercent: number;
}

const ActivitySplitBar: React.FC<ActivitySplitBarProps> = ({
  apiTimePercent,
  toolTimePercent,
}) => {
  const apiBlocks = Math.round((apiTimePercent / 100) * SPLIT_BAR_WIDTH);
  const clampedApi = Math.max(0, Math.min(SPLIT_BAR_WIDTH, apiBlocks));
  const toolBlocks = SPLIT_BAR_WIDTH - clampedApi;

  return (
    <Text>
      <Text color={theme.text.accent}>{'█'.repeat(clampedApi)}</Text>
      <Text color={theme.text.secondary}>{'░'.repeat(toolBlocks)}</Text>{' '}
      <Text color={theme.ui.comment}>
        {apiTimePercent.toFixed(0)}% API / {toolTimePercent.toFixed(0)}%
      </Text>
    </Text>
  );
};

interface ModelRow {
  name: string;
  displayName: string;
  requests: string;
  avgLatency: string;
  cachedTokens: string;
  inputTokens: string;
  outputTokens: string;
  hasErrors: boolean;
  isSubRow: boolean;
}

interface ModelUsageTableProps {
  models: Record<string, ModelMetrics>;
  innerWidth: number;
}

const ModelUsageTable: React.FC<ModelUsageTableProps> = ({
  models,
  innerWidth,
}) => {
  const isCompactTable = innerWidth < 74;
  const showLatencyCol = innerWidth >= 82;
  const requestsWidth = 7;
  const avgWidth = showLatencyCol ? 8 : 0;
  const inputTokensWidth = isCompactTable ? 11 : 14;
  const cacheReadsWidth = isCompactTable ? 10 : 13;
  const outputTokensWidth = isCompactTable ? 11 : 15;
  const fixedCols =
    requestsWidth +
    avgWidth +
    inputTokensWidth +
    cacheReadsWidth +
    outputTokensWidth;
  const nameWidth = Math.max(14, innerWidth - fixedCols);

  const rows: ModelRow[] = [];

  Object.entries(models).forEach(([name, metrics]) => {
    const errorsSuffix =
      metrics.api.totalErrors > 0 ? `/${metrics.api.totalErrors}!` : '';
    rows.push({
      name,
      displayName: getDisplayString(name),
      requests: `${metrics.api.totalRequests}${errorsSuffix}`,
      avgLatency:
        metrics.api.totalRequests > 0
          ? formatDuration(calculateAverageLatency(metrics))
          : '—',
      cachedTokens: formatTokenCount(metrics.tokens.cached),
      inputTokens: formatTokenCount(metrics.tokens.prompt),
      outputTokens: formatTokenCount(metrics.tokens.candidates),
      hasErrors: metrics.api.totalErrors > 0,
      isSubRow: false,
    });

    if (metrics.roles) {
      const roleEntries = Object.entries(metrics.roles).filter(
        (entry): entry is [string, RoleMetrics] =>
          entry[1] !== undefined && entry[1].totalRequests > 0,
      );

      roleEntries.sort(([a], [b]) => {
        if (a === b) return 0;
        if (a === LlmRole.MAIN) return -1;
        if (b === LlmRole.MAIN) return 1;
        return a.localeCompare(b);
      });

      roleEntries.forEach(([role, roleMetrics]) => {
        rows.push({
          name: `${name}-${role}`,
          displayName: `  ${getIconGlyph('expand')} ${role}`,
          requests: String(roleMetrics.totalRequests),
          avgLatency:
            roleMetrics.totalRequests > 0
              ? formatDuration(
                  roleMetrics.totalLatencyMs / roleMetrics.totalRequests,
                )
              : '—',
          cachedTokens: formatTokenCount(roleMetrics.tokens.cached),
          inputTokens: formatTokenCount(roleMetrics.tokens.prompt),
          outputTokens: formatTokenCount(roleMetrics.tokens.candidates),
          hasErrors: roleMetrics.totalErrors > 0,
          isSubRow: true,
        });
      });
    }
  });

  return (
    <Box flexDirection="column" marginTop={1} width="100%">
      <Box justifyContent="space-between" width="100%">
        <Text bold color={theme.text.primary}>
          Model Usage
        </Text>
        <Text color={theme.ui.comment} wrap="truncate-end">
          /model to switch model or provider
        </Text>
      </Box>

      <Box
        borderBottom={true}
        borderStyle="single"
        borderColor={theme.border.default}
        borderDimColor
        borderTop={false}
        borderLeft={false}
        borderRight={false}
        width="100%"
      >
        <Box width={nameWidth}>
          <Text bold color={theme.text.secondary}>
            Model
          </Text>
        </Box>
        <Box width={requestsWidth} justifyContent="flex-end">
          <Text bold color={theme.text.secondary}>
            Reqs
          </Text>
        </Box>
        {showLatencyCol && (
          <Box width={avgWidth} justifyContent="flex-end">
            <Text bold color={theme.text.secondary}>
              Avg
            </Text>
          </Box>
        )}
        <Box width={inputTokensWidth} justifyContent="flex-end">
          <Text bold color={theme.text.secondary}>
            {isCompactTable ? 'In Tokens' : 'Input Tokens'}
          </Text>
        </Box>
        <Box width={cacheReadsWidth} justifyContent="flex-end">
          <Text bold color={theme.text.secondary}>
            {isCompactTable ? 'Cached' : 'Cache Reads'}
          </Text>
        </Box>
        <Box width={outputTokensWidth} justifyContent="flex-end">
          <Text bold color={theme.text.secondary}>
            {isCompactTable ? 'Out Tokens' : 'Output Tokens'}
          </Text>
        </Box>
      </Box>

      {rows.map((row) => (
        <Box key={row.name} width="100%">
          <Box width={nameWidth}>
            <Text
              color={row.isSubRow ? theme.text.secondary : theme.text.primary}
              wrap="truncate-end"
            >
              {row.displayName}
            </Text>
          </Box>
          <Box width={requestsWidth} justifyContent="flex-end">
            <Text
              color={
                row.hasErrors
                  ? theme.status.warning
                  : row.isSubRow
                    ? theme.text.secondary
                    : theme.text.primary
              }
            >
              {row.requests}
            </Text>
          </Box>
          {showLatencyCol && (
            <Box width={avgWidth} justifyContent="flex-end">
              <Text
                color={row.isSubRow ? theme.ui.comment : theme.text.secondary}
              >
                {row.avgLatency}
              </Text>
            </Box>
          )}
          <Box width={inputTokensWidth} justifyContent="flex-end">
            <Text
              color={row.isSubRow ? theme.text.secondary : theme.text.primary}
            >
              {row.inputTokens}
            </Text>
          </Box>
          <Box width={cacheReadsWidth} justifyContent="flex-end">
            <Text
              color={row.isSubRow ? theme.text.secondary : theme.text.primary}
            >
              {row.cachedTokens}
            </Text>
          </Box>
          <Box width={outputTokensWidth} justifyContent="flex-end">
            <Text
              color={row.isSubRow ? theme.text.secondary : theme.text.primary}
            >
              {row.outputTokens}
            </Text>
          </Box>
        </Box>
      ))}
    </Box>
  );
};

interface ToolActivityTableProps {
  byName: Record<string, ToolCallStats>;
  innerWidth: number;
}

const ToolActivityTable: React.FC<ToolActivityTableProps> = ({
  byName,
  innerWidth,
}) => {
  const activeTools = Object.entries(byName)
    .filter(([, toolStats]) => toolStats.count > 0)
    .sort(([, a], [, b]) => b.count - a.count || b.durationMs - a.durationMs);

  if (activeTools.length === 0) {
    return null;
  }

  const visibleTools = activeTools.slice(0, MAX_TOOL_ROWS);
  const hiddenCount = activeTools.length - visibleTools.length;
  const callsWidth = 7;
  const successWidth = 9;
  const avgWidth = innerWidth >= 66 ? 9 : 0;
  const totalWidth = 9;
  const nameWidth = Math.max(
    14,
    innerWidth - callsWidth - successWidth - avgWidth - totalWidth,
  );
  const successThresholds = {
    green: TOOL_SUCCESS_RATE_HIGH,
    yellow: TOOL_SUCCESS_RATE_MEDIUM,
  };

  return (
    <Box flexDirection="column" marginTop={1} width="100%">
      <Box justifyContent="space-between" width="100%">
        <Text bold color={theme.text.primary}>
          Top Tools
        </Text>
        <Text color={theme.ui.comment}>
          {activeTools.length} active tool{activeTools.length === 1 ? '' : 's'}
        </Text>
      </Box>

      <Box
        borderBottom={true}
        borderStyle="single"
        borderColor={theme.border.default}
        borderDimColor
        borderTop={false}
        borderLeft={false}
        borderRight={false}
        width="100%"
      >
        <Box width={nameWidth}>
          <Text bold color={theme.text.secondary}>
            Tool
          </Text>
        </Box>
        <Box width={callsWidth} justifyContent="flex-end">
          <Text bold color={theme.text.secondary}>
            Calls
          </Text>
        </Box>
        <Box width={successWidth} justifyContent="flex-end">
          <Text bold color={theme.text.secondary}>
            Success
          </Text>
        </Box>
        {avgWidth > 0 && (
          <Box width={avgWidth} justifyContent="flex-end">
            <Text bold color={theme.text.secondary}>
              Avg
            </Text>
          </Box>
        )}
        <Box width={totalWidth} justifyContent="flex-end">
          <Text bold color={theme.text.secondary}>
            Total
          </Text>
        </Box>
      </Box>

      {visibleTools.map(([toolName, toolStats]) => {
        const rate =
          toolStats.count > 0 ? (toolStats.success / toolStats.count) * 100 : 0;
        const avgMs =
          toolStats.count > 0 ? toolStats.durationMs / toolStats.count : 0;
        const rateColor = getStatusColor(rate, successThresholds);
        return (
          <Box key={toolName} width="100%">
            <Box width={nameWidth}>
              <Text color={theme.text.primary} wrap="truncate-end">
                {toolName}
              </Text>
            </Box>
            <Box width={callsWidth} justifyContent="flex-end">
              <Text color={theme.text.primary}>{toolStats.count}</Text>
            </Box>
            <Box width={successWidth} justifyContent="flex-end">
              <Text color={rateColor}>{rate.toFixed(0)}%</Text>
            </Box>
            {avgWidth > 0 && (
              <Box width={avgWidth} justifyContent="flex-end">
                <Text color={theme.text.secondary}>
                  {formatDuration(avgMs)}
                </Text>
              </Box>
            )}
            <Box width={totalWidth} justifyContent="flex-end">
              <Text color={theme.text.secondary}>
                {formatDuration(toolStats.durationMs)}
              </Text>
            </Box>
          </Box>
        );
      })}

      {hiddenCount > 0 && (
        <Text color={theme.ui.comment}>
          +{hiddenCount} more — run /stats tools for full breakdown
        </Text>
      )}
    </Box>
  );
};

interface StatsDisplayProps {
  duration: string;
  title?: string;
  footer?: string;
  selectedAuthType?: string;
  currentModel?: string;
  terminalWidth?: number;
}

const StatsDisplayInner: React.FC<StatsDisplayProps> = ({
  duration,
  title,
  footer,
  selectedAuthType,
  currentModel,
  terminalWidth,
}) => {
  const { stats } = useSessionStats();
  const uiState = useContext(UIStateContext);
  const { metrics } = stats;
  const { tools, files, models } = metrics;
  const computed = useMemo(() => computeSessionStats(metrics), [metrics]);
  const settings = useSettings();

  const showUserIdentity = settings.merged.ui.showUserIdentity;
  const effectiveWidth = terminalWidth ?? uiState?.terminalWidth ?? 100;
  const innerWidth = Math.max(40, effectiveWidth - 6);
  const isWideLayout = innerWidth >= 82;
  const rowLabelWidth = isWideLayout ? 16 : 18;

  const modelEntries = Object.values(models);
  const totalApiRequests = modelEntries.reduce(
    (acc, m) => acc + m.api.totalRequests,
    0,
  );
  const totalApiErrors = modelEntries.reduce(
    (acc, m) => acc + m.api.totalErrors,
    0,
  );
  const totalOutputTokens = modelEntries.reduce(
    (acc, m) => acc + m.tokens.candidates,
    0,
  );
  const totalThoughtsTokens = modelEntries.reduce(
    (acc, m) => acc + m.tokens.thoughts,
    0,
  );
  const totalToolTokens = modelEntries.reduce(
    (acc, m) => acc + m.tokens.tool,
    0,
  );
  const totalTokens = modelEntries.reduce(
    (acc, m) =>
      acc +
      (m.tokens.total > 0
        ? m.tokens.total
        : m.tokens.prompt + m.tokens.candidates + m.tokens.thoughts),
    0,
  );
  const avgApiLatency =
    totalApiRequests > 0 ? computed.totalApiTime / totalApiRequests : 0;

  const successThresholds = {
    green: TOOL_SUCCESS_RATE_HIGH,
    yellow: TOOL_SUCCESS_RATE_MEDIUM,
  };
  const agreementThresholds = {
    green: USER_AGREEMENT_RATE_HIGH,
    yellow: USER_AGREEMENT_RATE_MEDIUM,
  };
  const successColor = getStatusColor(computed.successRate, successThresholds);
  const agreementColor = getStatusColor(
    computed.agreementRate,
    agreementThresholds,
  );

  const hasCodeChanges =
    Boolean(files) &&
    (files.totalLinesAdded > 0 || files.totalLinesRemoved > 0);
  const netCodeLines = files
    ? files.totalLinesAdded - files.totalLinesRemoved
    : 0;
  const netCodeLabel =
    netCodeLines >= 0 ? `+${netCodeLines}` : String(netCodeLines);

  const renderTitle = () => {
    if (title) {
      return <ThemedGradient bold>{title}</ThemedGradient>;
    }
    return (
      <Text>
        <Icon name="agent" color={theme.text.accent} trailingSpace />
        <Text bold color={theme.text.accent}>
          Session Stats
        </Text>
      </Text>
    );
  };

  const renderFooter = () => {
    if (footer) {
      return (
        <Box marginTop={1}>
          <ThemedGradient bold>{footer}</ThemedGradient>
        </Box>
      );
    }
    return (
      <Box marginTop={1}>
        <Text color={theme.ui.comment} wrap="truncate-end">
          Views: /stats model · /stats tools · /stats heatmap
        </Text>
      </Box>
    );
  };

  const interactionSection = (
    <Section title="Interaction Summary">
      <StatRow title="Session ID:" labelWidth={rowLabelWidth}>
        <Text color={theme.text.primary} wrap="truncate-end">
          {stats.sessionId}
        </Text>
      </StatRow>
      {showUserIdentity && selectedAuthType && (
        <StatRow title="Auth Method:" labelWidth={rowLabelWidth}>
          <Text color={theme.text.primary} wrap="truncate-end">
            {selectedAuthType}
          </Text>
        </StatRow>
      )}
      {currentModel && (
        <StatRow title="Active Model:" labelWidth={rowLabelWidth}>
          <Text color={theme.text.primary} wrap="truncate-end">
            {getDisplayString(currentModel)}
          </Text>
        </StatRow>
      )}
      <StatRow title="Prompts:" labelWidth={rowLabelWidth}>
        <Text color={theme.text.primary}>{stats.promptCount}</Text>
      </StatRow>
      <StatRow title="Tool Calls:" labelWidth={rowLabelWidth}>
        <Text color={theme.text.primary}>
          {tools.totalCalls} (
          <Text color={theme.status.success}>
            <Icon name="success" color={theme.status.success} trailingSpace />
            {tools.totalSuccess}
          </Text>{' '}
          <Text color={theme.status.error}>
            <Icon name="error" color={theme.status.error} trailingSpace />
            {tools.totalFail}
          </Text>
          )
        </Text>
      </StatRow>
      <StatRow title="Success Rate:" labelWidth={rowLabelWidth}>
        <Text color={successColor}>{computed.successRate.toFixed(1)}%</Text>
      </StatRow>
      {computed.totalDecisions > 0 && (
        <StatRow title="User Agreement:" labelWidth={rowLabelWidth}>
          <Text color={agreementColor}>
            {computed.agreementRate.toFixed(1)}%{' '}
            <Text color={theme.text.secondary}>
              ({computed.totalDecisions} reviewed)
            </Text>
          </Text>
        </StatRow>
      )}
      {hasCodeChanges && (
        <StatRow title="Code Changes:" labelWidth={rowLabelWidth}>
          <Text color={theme.text.primary}>
            <Text color={theme.status.success}>+{files.totalLinesAdded}</Text>{' '}
            <Text color={theme.status.error}>-{files.totalLinesRemoved}</Text>{' '}
            <Text color={theme.ui.comment}>({netCodeLabel} net)</Text>
          </Text>
        </StatRow>
      )}
    </Section>
  );

  const performanceSection = (
    <Section title="Performance">
      <StatRow title="Wall Time:" labelWidth={rowLabelWidth}>
        <Text color={theme.text.primary}>{duration}</Text>
      </StatRow>
      <StatRow title="Agent Active:" labelWidth={rowLabelWidth}>
        <Text color={theme.text.primary}>
          {formatDuration(computed.agentActiveTime)}
        </Text>
      </StatRow>
      {computed.agentActiveTime > 0 && (
        <StatRow title="Time Split:" labelWidth={rowLabelWidth}>
          <ActivitySplitBar
            apiTimePercent={computed.apiTimePercent}
            toolTimePercent={computed.toolTimePercent}
          />
        </StatRow>
      )}
      <SubStatRow title="API Time:" labelWidth={rowLabelWidth}>
        <Text color={theme.text.primary}>
          {formatDuration(computed.totalApiTime)}{' '}
          <Text color={theme.text.secondary}>
            ({computed.apiTimePercent.toFixed(1)}%)
          </Text>
        </Text>
      </SubStatRow>
      <SubStatRow title="Tool Time:" labelWidth={rowLabelWidth}>
        <Text color={theme.text.primary}>
          {formatDuration(computed.totalToolTime)}{' '}
          <Text color={theme.text.secondary}>
            ({computed.toolTimePercent.toFixed(1)}%)
          </Text>
        </Text>
      </SubStatRow>
      {totalApiRequests > 0 && (
        <StatRow title="API Requests:" labelWidth={rowLabelWidth}>
          <Text color={theme.text.primary}>
            {totalApiRequests}{' '}
            {totalApiErrors > 0 && (
              <Text color={theme.status.error}>({totalApiErrors} err) </Text>
            )}
            <Text color={theme.text.secondary}>
              · avg {formatDuration(avgApiLatency)}
            </Text>
          </Text>
        </StatRow>
      )}
      {totalTokens > 0 && (
        <>
          <StatRow title="Total Tokens:" labelWidth={rowLabelWidth}>
            <Text color={theme.text.primary}>
              {formatTokenCount(totalTokens)}
            </Text>
          </StatRow>
          <SubStatRow title="In / Out:" labelWidth={rowLabelWidth}>
            <Text color={theme.text.secondary}>
              {formatTokenCount(computed.totalPromptTokens)} /{' '}
              {formatTokenCount(totalOutputTokens)}
            </Text>
          </SubStatRow>
          {(totalThoughtsTokens > 0 || totalToolTokens > 0) && (
            <SubStatRow title="Extra:" labelWidth={rowLabelWidth}>
              <Text color={theme.text.secondary}>
                {totalThoughtsTokens > 0
                  ? `think ${formatTokenCount(totalThoughtsTokens)}`
                  : ''}
                {totalThoughtsTokens > 0 && totalToolTokens > 0 ? ' · ' : ''}
                {totalToolTokens > 0
                  ? `tool ${formatTokenCount(totalToolTokens)}`
                  : ''}
              </Text>
            </SubStatRow>
          )}
        </>
      )}
      {computed.totalCachedTokens > 0 && (
        <StatRow title="Cache Hit Rate:" labelWidth={rowLabelWidth}>
          <Text color={theme.status.success}>
            {computed.cacheEfficiency.toFixed(1)}%{' '}
            <Text color={theme.text.secondary}>
              ({formatTokenCount(computed.totalCachedTokens)} cached)
            </Text>
          </Text>
        </StatRow>
      )}
    </Section>
  );

  return (
    <Box
      borderStyle="round"
      borderColor={theme.border.default}
      flexDirection="column"
      paddingX={2}
      overflow="hidden"
    >
      <Box justifyContent="space-between" width="100%">
        {renderTitle()}
        <Text color={theme.ui.comment}>
          {duration} · {stats.promptCount}{' '}
          {stats.promptCount === 1 ? 'prompt' : 'prompts'}
        </Text>
      </Box>

      <HorizontalLine dim />

      {isWideLayout ? (
        <Box flexDirection="row" columnGap={2} width="100%">
          <Box width="50%">{interactionSection}</Box>
          <Box width="50%">{performanceSection}</Box>
        </Box>
      ) : (
        <Box flexDirection="column" rowGap={1} width="100%">
          {interactionSection}
          {performanceSection}
        </Box>
      )}

      {modelEntries.length > 0 && (
        <ModelUsageTable models={models} innerWidth={innerWidth} />
      )}

      <ToolActivityTable byName={tools.byName} innerWidth={innerWidth} />

      {renderFooter()}
    </Box>
  );
};

export const StatsDisplay = React.memo(StatsDisplayInner);
