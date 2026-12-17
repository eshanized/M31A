/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import type React from 'react';
import { useState } from 'react';
import { Box, Text } from 'ink';
import type { EngineeringStatusSummary } from '@m31a/core';
import { theme } from '../semantic-colors.js';
import { useKeypress } from '../hooks/useKeypress.js';
import { Command } from '../key/keyMatchers.js';
import { useKeyMatchers } from '../hooks/useKeyMatchers.js';
import { TabHeader, type Tab } from './shared/TabHeader.js';
import { Icon } from '../icons/index.js';

export interface EngineeringSpaceDialogProps {
  summary: EngineeringStatusSummary;
  onClose: () => void;
}

const TABS: Tab[] = [
  { key: 'overview', header: 'Overview' },
  { key: 'specs', header: 'Specs & ADRs' },
  { key: 'delivery', header: 'Delivery & Tasks' },
  { key: 'quality', header: 'Quality & Acceptance' },
];

export const EngineeringSpaceDialog: React.FC<EngineeringSpaceDialogProps> = ({
  summary,
  onClose,
}) => {
  const keyMatchers = useKeyMatchers();
  const [tabIndex, setTabIndex] = useState(0);

  useKeypress(
    (key) => {
      if (keyMatchers[Command.ESCAPE](key) || key.sequence === 'q') {
        onClose();
        return true;
      }
      if (key.name === 'left' || key.name === 'h') {
        setTabIndex((prev) => (prev - 1 + TABS.length) % TABS.length);
        return true;
      }
      if (key.name === 'right' || key.name === 'l' || key.name === 'tab') {
        setTabIndex((prev) => (prev + 1) % TABS.length);
        return true;
      }
      return false;
    },
    { isActive: true },
  );

  const docs = summary.inspection.existingDocuments;
  const decisions = Object.values(summary.runtime.decisions);
  const milestones = Object.values(summary.runtime.milestones);
  const wps = Object.values(summary.runtime.workPackages);
  const tasks = Object.values(summary.runtime.tasks);
  const validations = Object.values(summary.runtime.validations);
  const acceptances = summary.runtime.acceptances;
  const requirements = Object.values(summary.runtime.requirements);

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={theme.border.default}
      paddingX={2}
      paddingY={1}
    >
      <Box marginBottom={1} justifyContent="space-between">
        <Text bold color={theme.text.accent}>
          <Icon
            name="engineeringWorkspace"
            color={theme.text.accent}
            trailingSpace
          />
          M31A Engineering Workspace (.m31a/.space/)
        </Text>
        <Text color={theme.text.secondary}>
          {summary.initialized ? 'Initialized' : 'Not Initialized'}
        </Text>
      </Box>

      <TabHeader tabs={TABS} currentIndex={tabIndex} showStatusIcons={false} />

      <Box flexDirection="column" marginTop={1}>
        {tabIndex === 0 && (
          <Box flexDirection="column">
            <Text color={theme.text.primary}>
              Project Root: {summary.paths.projectRoot}
            </Text>
            <Text color={theme.text.secondary}>
              Workspace Path: {summary.paths.spaceDir}
            </Text>
            <Text color={theme.text.secondary}>
              Runtime Store: {summary.paths.runtimeEngineeringDir}
            </Text>
            <Text color={theme.text.primary}>
              Documents: {docs.length} | Requirements: {requirements.length} |
              ADRs: {decisions.length}
            </Text>
            <Text color={theme.text.primary}>
              Milestones: {milestones.length} | Work Packages: {wps.length} |
              Tasks: {tasks.length}
            </Text>
            <Text
              color={
                summary.consistencyFindings.length > 0
                  ? theme.status.warning
                  : theme.status.success
              }
            >
              Consistency Findings: {summary.consistencyFindings.length} | Stale
              Validations: {summary.staleValidationCount}
            </Text>
          </Box>
        )}

        {tabIndex === 1 && (
          <Box flexDirection="column">
            <Text bold color={theme.text.accent}>
              Specifications ({docs.length})
            </Text>
            {docs.length === 0 ? (
              <Text color={theme.text.secondary}>
                No documents in .m31a/.space/ yet. Run /space init.
              </Text>
            ) : (
              docs.slice(0, 10).map((doc) => (
                <Text key={doc.relativePath} color={theme.text.primary}>
                  <Icon
                    name="bullet"
                    color={theme.text.primary}
                    trailingSpace
                  />
                  {doc.relativePath} [{doc.metadata?.status ?? 'unstructured'} v
                  {doc.metadata?.version ?? '?'}]
                </Text>
              ))
            )}
            <Box marginTop={1} flexDirection="column">
              <Text bold color={theme.text.accent}>
                Architecture Decisions ({decisions.length})
              </Text>
              {decisions.length === 0 ? (
                <Text color={theme.text.secondary}>No ADRs recorded yet.</Text>
              ) : (
                decisions.slice(0, 6).map((adr) => (
                  <Text key={adr.id} color={theme.text.primary}>
                    <Icon
                      name="bullet"
                      color={theme.text.primary}
                      trailingSpace
                    />
                    {adr.id}: {adr.title} [{adr.status}]
                  </Text>
                ))
              )}
            </Box>
          </Box>
        )}

        {tabIndex === 2 && (
          <Box flexDirection="column">
            <Text bold color={theme.text.accent}>
              Milestones ({milestones.length}) & Work Packages ({wps.length})
            </Text>
            {milestones.slice(0, 5).map((ms) => (
              <Text key={ms.id} color={theme.text.primary}>
                <Icon name="bullet" color={theme.text.primary} trailingSpace />
                {ms.id}: {ms.title} [{ms.status}] ({ms.workPackageIds.length}{' '}
                WP)
              </Text>
            ))}
            <Box marginTop={1} flexDirection="column">
              <Text bold color={theme.text.accent}>
                Canonical Tasks ({tasks.length})
              </Text>
              {tasks.length === 0 ? (
                <Text color={theme.text.secondary}>
                  No canonical engineering tasks created yet.
                </Text>
              ) : (
                tasks.slice(0, 8).map((task) => (
                  <Text key={task.id} color={theme.text.primary}>
                    <Icon
                      name="bullet"
                      color={theme.text.primary}
                      trailingSpace
                    />
                    {task.id} [{task.status}] {task.title} ({task.workPackageId}
                    )
                  </Text>
                ))
              )}
            </Box>
          </Box>
        )}

        {tabIndex === 3 && (
          <Box flexDirection="column">
            <Text bold color={theme.text.accent}>
              Validation Evidence ({validations.length}, stale:{' '}
              {summary.staleValidationCount})
            </Text>
            {validations.length === 0 ? (
              <Text color={theme.text.secondary}>
                No validation evidence recorded yet.
              </Text>
            ) : (
              validations.slice(-6).map((val) => (
                <Text
                  key={val.id}
                  color={
                    val.outcome === 'passed'
                      ? theme.status.success
                      : theme.status.warning
                  }
                >
                  <Icon
                    name="bullet"
                    color={
                      val.outcome === 'passed'
                        ? theme.status.success
                        : theme.status.warning
                    }
                    trailingSpace
                  />
                  {val.id} [{val.outcome}] {val.checkName} (
                  {val.fingerprint.digest.slice(0, 10)})
                </Text>
              ))
            )}
            <Box marginTop={1} flexDirection="column">
              <Text bold color={theme.text.accent}>
                Human Acceptance History ({acceptances.length})
              </Text>
              {acceptances.length === 0 ? (
                <Text color={theme.text.secondary}>
                  No explicit human acceptance decisions recorded yet.
                </Text>
              ) : (
                acceptances.slice(-5).map((acc) => (
                  <Text key={acc.id} color={theme.text.primary}>
                    <Icon
                      name="bullet"
                      color={theme.text.primary}
                      trailingSpace
                    />
                    {acc.id} {acc.targetId}: {acc.decision} by {acc.reviewer}
                  </Text>
                ))
              )}
            </Box>
          </Box>
        )}
      </Box>

      <Box marginTop={1}>
        <Text color={theme.text.secondary}>
          <Icon name="back" color={theme.text.secondary} />/
          <Icon name="delegation" color={theme.text.secondary} /> or Tab: switch
          tabs · Esc/q: close
        </Text>
      </Box>
    </Box>
  );
};
