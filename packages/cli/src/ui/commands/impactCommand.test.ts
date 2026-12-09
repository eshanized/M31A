/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as path from 'node:path';
import { impactCommand } from './impactCommand.js';
import { createMockCommandContext } from '../../test-utils/mockCommandContext.js';
import { MessageType } from '../types.js';
import { IMPACT_REPORT_VERSION, type ImpactReport } from '@m31a/core';

function makeMockReport(queryKind: ImpactReport['queryKind']): ImpactReport {
  return {
    schemaVersion: IMPACT_REPORT_VERSION,
    analysisId: 'test-id',
    queryKind,
    workspaceIdentity: {
      roots: ['/repo'],
      primaryRoot: '/repo',
      indexTimestamp: '2026-01-01T00:00:00.000Z',
      configFingerprint: 'cfg123',
    },
    targets: [],
    resolvedSymbols: [],
    directlyAffectedFiles: [],
    indirectlyAffectedFiles: [],
    affectedModules: [],
    affectedTests: [],
    dependencyPaths: [],
    evidence: [],
    unresolvedReferences: [],
    analysisCoverage: {
      totalDiscoveredFiles: 2,
      indexedFiles: 2,
      supportedFiles: 2,
      unsupportedFiles: 0,
      skippedFiles: 0,
      staleFilesRefreshed: 0,
      languages: { typescript: 2 },
      truncated: false,
    },
    confidenceAndProvenance: {
      resolutionBreakdown: {
        statically_resolved: 0,
        partially_resolved: 0,
        inferred: 0,
        unresolved: 0,
      },
      provenanceBreakdown: {},
      ideEnrichmentUsed: false,
    },
    knownLimitations: [],
    riskAssessment: {
      level: 'low',
      score: 0,
      model: 'm31a-impact-risk-v1',
      factors: [],
      explanation: 'Low risk',
    },
  };
}

describe('impactCommand', () => {
  const mockImpactService = {
    getStatus: vi.fn(),
    syncIndex: vi.fn(),
    analyzeFile: vi.fn(),
    analyzeSymbol: vi.fn(),
    analyzeDiff: vi.fn(),
    explainDependency: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockImpactService.getStatus.mockResolvedValue(
      makeMockReport('index_status'),
    );
    mockImpactService.analyzeFile.mockResolvedValue(makeMockReport('file'));
    mockImpactService.analyzeSymbol.mockResolvedValue(makeMockReport('symbol'));
    mockImpactService.analyzeDiff.mockResolvedValue(makeMockReport('diff'));
    mockImpactService.explainDependency.mockResolvedValue(
      makeMockReport('dependency_explanation'),
    );
    mockImpactService.syncIndex.mockResolvedValue({
      totalDiscoveredFiles: 2,
      indexedFiles: 2,
      parsedFiles: 2,
      reusedCachedFiles: 0,
      removedFiles: 0,
      renamedFiles: 0,
      skippedBinaryOrOversized: 0,
      skippedIgnored: 0,
      skippedSymlinkEscapes: 0,
      unsupportedFiles: 0,
      truncated: false,
      configFingerprint: 'cfg123',
      lastUpdated: '2026-01-01T00:00:00.000Z',
      rebuiltFromScratch: true,
    });
  });

  it('dispatches /impact status and /impact index', async () => {
    const context = createMockCommandContext({
      services: {
        agentContext: {
          config: {
            getTargetDir: () => '/repo',
            validatePathAccess: () => null,
            getImpactService: () => mockImpactService,
          },
        },
      },
    } as never);

    await impactCommand.action?.(context, '');
    expect(mockImpactService.getStatus).toHaveBeenCalledWith({ refresh: true });
    expect(context.ui.addItem).toHaveBeenCalledWith(
      expect.objectContaining({ type: MessageType.INFO }),
    );

    await impactCommand.action?.(context, 'index --rebuild');
    expect(mockImpactService.syncIndex).toHaveBeenCalledWith({
      forceRebuild: true,
    });
  });

  it('enforces workspace boundary validation on /impact file', async () => {
    const context = createMockCommandContext({
      services: {
        agentContext: {
          config: {
            getTargetDir: () => '/repo',
            validatePathAccess: () => 'Path not in workspace',
            getImpactService: () => mockImpactService,
          },
        },
      },
    } as never);

    await impactCommand.action?.(context, 'file ../outside.ts');
    expect(mockImpactService.analyzeFile).not.toHaveBeenCalled();
    expect(context.ui.addItem).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MessageType.ERROR,
        text: expect.stringContaining('Path not in workspace'),
      }),
    );
  });

  it('supports --compact, --max-results, and --json flags across /impact subcommands', async () => {
    const context = createMockCommandContext({
      services: {
        agentContext: {
          config: {
            getTargetDir: () => '/repo',
            validatePathAccess: () => null,
            getImpactService: () => mockImpactService,
          },
        },
      },
    } as never);

    await impactCommand.action?.(
      context,
      'file src/a.ts --compact --max-results 5',
    );
    expect(mockImpactService.analyzeFile).toHaveBeenCalledWith({
      filePath: path.resolve('/repo/src/a.ts'),
      maxResults: 5,
    });
    expect(context.ui.addItem).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: MessageType.INFO,
        text: expect.stringContaining('## M31A Impact Report'),
      }),
    );

    await impactCommand.action?.(context, 'diff --staged --json');
    expect(mockImpactService.analyzeDiff).toHaveBeenCalledWith({
      staged: true,
      repoRoot: '/repo',
      maxResults: undefined,
    });
    const lastCall = vi.mocked(context.ui.addItem).mock.calls.at(-1)?.[0] as {
      type: MessageType;
      text: string;
    };
    expect(lastCall.type).toBe(MessageType.INFO);
    expect(JSON.parse(lastCall.text)).toMatchObject({ queryKind: 'diff' });

    await impactCommand.action?.(context, '--json');
    expect(mockImpactService.getStatus).toHaveBeenCalledWith({ refresh: true });

    await impactCommand.action?.(context, 'file src/a.ts --max-results=0');
    expect(context.ui.addItem).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: MessageType.ERROR,
        text: expect.stringContaining('Invalid --max-results'),
      }),
    );

    await impactCommand.action?.(context, 'file src/a.ts --unknown-flag');
    expect(context.ui.addItem).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: MessageType.ERROR,
        text: expect.stringContaining('Unknown /impact flag'),
      }),
    );
  });
});
