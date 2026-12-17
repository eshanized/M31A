/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import type React from 'react';
import path from 'node:path';
import { Box, Text } from 'ink';
import type { ExternalSessionSummary } from '@m31a/core';
import { theme } from '../../semantic-colors.js';
import type { SessionBrowserState } from '../SessionBrowser.js';
import { stripUnsafeCharacters } from '../../utils/textUtils.js';
import { Icon } from '../../icons/index.js';

const EXTERNAL_PAGE_SIZE = 15;

function formatImportBadge(
  status?: ExternalSessionSummary['importStatus'],
): string {
  switch (status) {
    case 'continued':
      return 'continued';
    case 'imported':
      return 'imported';
    case 'imported_incomplete':
      return 'incomplete';
    case 'source_updated':
      return 'updated';
    default:
      return 'new';
  }
}

export const ExternalSessionsPanel = ({
  state,
  formatRelativeTime,
}: {
  state: SessionBrowserState;
  formatRelativeTime: (dateString: string, style: 'short' | 'long') => string;
}): React.JSX.Element => {
  const snapshot = state.externalSnapshot;
  const sessions = state.externalSessions ?? [];
  const activeIndex = state.externalActiveIndex ?? 0;
  const scrollOffset = state.externalScrollOffset ?? 0;
  const visible = sessions.slice(
    scrollOffset,
    scrollOffset + EXTERNAL_PAGE_SIZE,
  );

  const scopeLabel =
    snapshot?.discoveryScope === 'global'
      ? 'global API'
      : snapshot?.discoveryScope === 'project'
        ? 'project CLI fallback'
        : 'local';
  const statusLabel = snapshot?.state ?? 'idle';

  return (
    <Box flexDirection="column" paddingX={1}>
      <Box flexDirection="row" justifyContent="space-between">
        <Text color={theme.text.accent} bold>
          OpenCode External Sessions ({sessions.length} discovered ·{' '}
          {scopeLabel} · {statusLabel})
        </Text>
        <Text color={theme.text.secondary}>
          {snapshot?.version ? `OpenCode v${snapshot.version}` : 'OpenCode'}
        </Text>
      </Box>

      <Text color={theme.text.secondary}>
        Navigate: <Text bold>↑/↓</Text> Continue in M31A:{' '}
        <Text bold>Enter/c</Text> Preview: <Text bold>i</Text> Source details:{' '}
        <Text bold>D</Text> Refresh: <Text bold>R</Text> Native:{' '}
        <Text bold>e</Text> Quit: <Text bold>q</Text>
      </Text>

      {snapshot?.error && (
        <Box marginTop={1}>
          <Text
            color={
              snapshot.apiAccessible ? theme.status.warning : theme.status.error
            }
          >
            {stripUnsafeCharacters(snapshot.error)}
          </Text>
        </Box>
      )}

      {state.externalContinuing && (
        <Box marginTop={1}>
          <Text color={theme.text.accent}>
            Continuing in M31A (retrieving transcript, inspecting project state,
            and building continuation assessment)…
          </Text>
        </Box>
      )}

      {state.externalContinueError && (
        <Box marginTop={1}>
          <Text color={theme.status.error}>
            Continuation error:{' '}
            {stripUnsafeCharacters(state.externalContinueError)}
          </Text>
        </Box>
      )}

      {state.externalProjectPrompt && (
        <Box
          marginTop={1}
          paddingX={1}
          flexDirection="column"
          borderStyle="round"
          borderColor={theme.status.warning}
        >
          <Text bold color={theme.status.warning}>
            Confirm Project Directory for OpenCode Continuation
          </Text>
          <Text color={theme.text.secondary}>
            {stripUnsafeCharacters(state.externalProjectPrompt.reason)}
          </Text>
          <Text>
            Directory:{' '}
            <Text bold color={theme.text.accent}>
              {state.externalProjectPrompt.input}
            </Text>
          </Text>
          <Text color={theme.text.secondary}>
            Type path to edit · Enter to confirm & continue · Esc to cancel
          </Text>
        </Box>
      )}

      {sessions.length === 0 ? (
        <Box marginTop={1} flexDirection="column">
          <Text color={theme.ui.comment}>
            {snapshot?.state === 'discovering'
              ? 'Discovering OpenCode sessions…'
              : snapshot?.installed === false
                ? 'OpenCode discovery unavailable (OpenCode CLI/server not detected).'
                : 'No OpenCode sessions discovered.'}
          </Text>
          <Text color={theme.text.secondary}>
            Press R to refresh · Press e to return to Native M31A Sessions ·
            Press q to exit
          </Text>
        </Box>
      ) : (
        <Box flexDirection="column" marginTop={1}>
          <Box flexDirection="row">
            <Text>
              {scrollOffset > 0 ? (
                <Icon name="chevronUp" trailingSpace />
              ) : (
                '  '
              )}
            </Text>
            <Box width={5} flexShrink={0}>
              <Text color={theme.text.secondary} bold>
                Index
              </Text>
            </Box>
            <Box width={3} flexShrink={0}>
              <Text color={theme.text.secondary}> │ </Text>
            </Box>
            <Box width={8} flexShrink={0}>
              <Text color={theme.text.secondary} bold>
                Source
              </Text>
            </Box>
            <Box width={3} flexShrink={0}>
              <Text color={theme.text.secondary}> │ </Text>
            </Box>
            <Box width={4} flexShrink={0}>
              <Text color={theme.text.secondary} bold>
                Msgs
              </Text>
            </Box>
            <Box width={3} flexShrink={0}>
              <Text color={theme.text.secondary}> │ </Text>
            </Box>
            <Box width={10} flexShrink={0}>
              <Text color={theme.text.secondary} bold>
                Created
              </Text>
            </Box>
            <Box width={3} flexShrink={0}>
              <Text color={theme.text.secondary}> │ </Text>
            </Box>
            <Box width={4} flexShrink={0}>
              <Text color={theme.text.secondary} bold>
                Age
              </Text>
            </Box>
            <Box width={3} flexShrink={0}>
              <Text color={theme.text.secondary}> │ </Text>
            </Box>
            <Box width={9} flexShrink={0}>
              <Text color={theme.text.secondary} bold>
                Status
              </Text>
            </Box>
            <Box width={3} flexShrink={0}>
              <Text color={theme.text.secondary}> │ </Text>
            </Box>
            <Box flexGrow={1} flexShrink={1}>
              <Text color={theme.text.secondary} bold>
                Title / Project
              </Text>
            </Box>
          </Box>

          {visible.map((session, idx) => {
            const absoluteIdx = scrollOffset + idx;
            const isSelected = absoluteIdx === activeIndex;
            const color = isSelected ? theme.ui.focus : theme.text.primary;
            const projectLabel = session.projectDirectory
              ? path.basename(session.projectDirectory) ||
                session.projectDirectory
              : 'unknown-project';
            const flags = [
              session.isActive ? '[ACTIVE]' : '',
              session.hasInterruptedTurn ? '[INTERRUPTED]' : '',
            ]
              .filter(Boolean)
              .join(' ');
            const title = stripUnsafeCharacters(session.title);
            const suffix = `${flags ? ` ${flags}` : ''} · ${projectLabel}`;
            const maxTitleWidth = Math.max(
              16,
              state.terminalWidth - 62 - suffix.length,
            );
            const clippedTitle =
              title.length > maxTitleWidth
                ? `${title.slice(0, maxTitleWidth - 1)}…`
                : title;

            return (
              <Box
                key={`${session.sourceInstance}:${session.externalSessionId}`}
                flexDirection="row"
                backgroundColor={
                  isSelected ? theme.background.focus : undefined
                }
              >
                <Box width={2} flexShrink={0}>
                  <Text color={color}>
                    {isSelected ? (
                      <Icon name="expand" color={color} trailingSpace />
                    ) : (
                      '  '
                    )}
                  </Text>
                </Box>
                <Box width={5} flexShrink={0}>
                  <Text color={color}>#{absoluteIdx + 1}</Text>
                </Box>
                <Box width={3} flexShrink={0}>
                  <Text color={theme.text.secondary}> │ </Text>
                </Box>
                <Box width={8} flexShrink={0}>
                  <Text color={theme.text.accent}>OpenCode</Text>
                </Box>
                <Box width={3} flexShrink={0}>
                  <Text color={theme.text.secondary}> │ </Text>
                </Box>
                <Box width={4} flexShrink={0}>
                  <Text color={color}>
                    {session.messageCount !== undefined
                      ? String(session.messageCount)
                      : '—'}
                  </Text>
                </Box>
                <Box width={3} flexShrink={0}>
                  <Text color={theme.text.secondary}> │ </Text>
                </Box>
                <Box width={10} flexShrink={0}>
                  <Text color={color}>
                    {session.createdAt ? session.createdAt.slice(0, 10) : '—'}
                  </Text>
                </Box>
                <Box width={3} flexShrink={0}>
                  <Text color={theme.text.secondary}> │ </Text>
                </Box>
                <Box width={4} flexShrink={0}>
                  <Text color={color}>
                    {formatRelativeTime(session.updatedAt, 'short')}
                  </Text>
                </Box>
                <Box width={3} flexShrink={0}>
                  <Text color={theme.text.secondary}> │ </Text>
                </Box>
                <Box width={9} flexShrink={0}>
                  <Text color={theme.text.secondary}>
                    {formatImportBadge(session.importStatus)}
                  </Text>
                </Box>
                <Box width={3} flexShrink={0}>
                  <Text color={theme.text.secondary}> │ </Text>
                </Box>
                <Box flexGrow={1} flexShrink={1}>
                  <Text color={color}>
                    {clippedTitle}
                    {flags ? ` ${flags}` : ''} · {projectLabel}
                  </Text>
                </Box>
              </Box>
            );
          })}
        </Box>
      )}

      {state.externalDetailsSession && (
        <Box
          marginTop={1}
          paddingX={1}
          paddingY={1}
          borderStyle="round"
          borderColor={theme.border.default}
          flexDirection="column"
        >
          <Text bold>
            Source Details:{' '}
            {stripUnsafeCharacters(state.externalDetailsSession.title)}
          </Text>
          <Text color={theme.text.secondary}>
            Provider: OpenCode{snapshot?.version ? ` v${snapshot.version}` : ''}{' '}
            · Discovery: {state.externalDetailsSession.discoveryScope}
          </Text>
          <Text color={theme.text.secondary}>
            External Session ID:{' '}
            {state.externalDetailsSession.externalSessionId}
          </Text>
          <Text color={theme.text.secondary}>
            Source Instance: {state.externalDetailsSession.sourceInstance}
          </Text>
          <Text color={theme.text.secondary}>
            Project Directory:{' '}
            {state.externalDetailsSession.projectDirectory ?? '(unspecified)'}
            {state.externalDetailsSession.projectId
              ? ` · Project ID: ${state.externalDetailsSession.projectId}`
              : ''}
          </Text>
          {state.externalDetailsSession.parentSessionId && (
            <Text color={theme.text.secondary}>
              Parent Session ID: {state.externalDetailsSession.parentSessionId}
            </Text>
          )}
          <Text color={theme.text.secondary}>
            Created: {state.externalDetailsSession.createdAt} · Updated:{' '}
            {state.externalDetailsSession.updatedAt}
          </Text>
          <Text color={theme.text.secondary}>
            Import Status:{' '}
            {formatImportBadge(state.externalDetailsSession.importStatus)}
            {state.externalDetailsSession.importedNativeSessionId
              ? ` · Native ID: ${state.externalDetailsSession.importedNativeSessionId}`
              : ''}
            {state.externalDetailsSession.outcome
              ? ` · Outcome: ${state.externalDetailsSession.outcome}`
              : ''}
          </Text>
          <Text color={theme.text.secondary}>
            Fingerprint: {state.externalDetailsSession.sourceFingerprint} ·
            Press D to close details
          </Text>
        </Box>
      )}

      {state.externalPreviewSession && (
        <Box
          marginTop={1}
          paddingX={1}
          paddingY={1}
          borderStyle="round"
          borderColor={theme.border.default}
          flexDirection="column"
        >
          <Text bold>
            OpenCode Preview:{' '}
            {stripUnsafeCharacters(state.externalPreviewSession.title)}
          </Text>
          {state.externalPreviewLoading ? (
            <Text color={theme.text.secondary}>
              Retrieving full OpenCode transcript…
            </Text>
          ) : (
            <Text>{state.externalPreviewText || '(No visible messages)'}</Text>
          )}
          <Text color={theme.text.secondary}>
            Press i to close preview · Enter or c to Continue in M31A
          </Text>
        </Box>
      )}
    </Box>
  );
};
