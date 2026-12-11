/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as path from 'node:path';
import { impactCommand } from './impactCommand.js';
import {
  buildImpactAnalystPrompt,
  buildImpactInvestigationPrompt,
} from './impactAnalystPrompt.js';
import { parseSlashCommand } from '../../utils/commands.js';
import { createMockCommandContext } from '../../test-utils/mockCommandContext.js';
import { MessageType } from '../types.js';
import {
  IMPACT_ANALYSIS_TOOL_NAME,
  IMPACT_REPORT_VERSION,
  type ImpactReport,
} from '@m31a/core';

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

interface ToolActionShape {
  type: 'tool';
  toolName: string;
  toolArgs: Record<string, unknown>;
  postSubmitPrompt?: string;
}

interface SubmitPromptShape {
  type: 'submit_prompt';
  content: string;
}

function asToolAction(result: unknown): ToolActionShape {
  const action = result as ToolActionShape;
  expect(action.type).toBe('tool');
  expect(typeof action.postSubmitPrompt).toBe('string');
  expect(action.postSubmitPrompt!.length).toBeGreaterThan(0);
  return action;
}

function asSubmitPrompt(result: unknown): SubmitPromptShape {
  const action = result as SubmitPromptShape;
  expect(action.type).toBe('submit_prompt');
  expect(typeof action.content).toBe('string');
  return action;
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

  function makeContext(validatePathAccess: () => string | null = () => null) {
    return createMockCommandContext({
      services: {
        agentContext: {
          config: {
            getTargetDir: () => '/repo',
            validatePathAccess,
            getImpactService: () => mockImpactService,
          },
        },
      },
    } as never);
  }

  function lastAddedText(context: ReturnType<typeof makeContext>): {
    type: MessageType;
    text: string;
  } {
    const calls = vi.mocked(context.ui.addItem).mock.calls;
    return calls.at(-1)?.[0] as { type: MessageType; text: string };
  }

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

  describe('AI diff analysis (bare /impact and diff subcommand)', () => {
    it('bare /impact schedules impact_analysis in diff mode with an analyst prompt', async () => {
      const context = makeContext();
      const result = await impactCommand.action?.(context, '');

      const action = asToolAction(result);
      expect(action.toolName).toBe(IMPACT_ANALYSIS_TOOL_NAME);
      expect(action.toolArgs).toEqual({ mode: 'diff' });
      expect(action.postSubmitPrompt).toContain('M31A Impact Assessment');
      expect(action.postSubmitPrompt).toContain('working-tree');
      // The deterministic engine runs through the scheduled tool, not here.
      expect(mockImpactService.analyzeDiff).not.toHaveBeenCalled();
      expect(context.ui.addItem).not.toHaveBeenCalled();
    });

    it('bare /impact --staged schedules staged diff analysis', async () => {
      const context = makeContext();
      const action = asToolAction(
        await impactCommand.action?.(context, '--staged'),
      );
      expect(action.toolArgs).toEqual({ mode: 'diff', staged: true });
      expect(action.postSubmitPrompt).toContain('staged');
    });

    it('/impact diff and /impact diff --staged schedule the correct tool actions', async () => {
      const context = makeContext();

      const plain = asToolAction(await impactCommand.action?.(context, 'diff'));
      expect(plain.toolName).toBe(IMPACT_ANALYSIS_TOOL_NAME);
      expect(plain.toolArgs).toEqual({ mode: 'diff' });

      const staged = asToolAction(
        await impactCommand.action?.(context, 'diff --staged'),
      );
      expect(staged.toolArgs).toEqual({ mode: 'diff', staged: true });
      expect(mockImpactService.analyzeDiff).not.toHaveBeenCalled();
    });

    it('--compact influences the AI report instructions', async () => {
      const context = makeContext();
      const action = asToolAction(
        await impactCommand.action?.(context, 'diff --compact'),
      );
      expect(action.postSubmitPrompt).toContain('concise');
      // Compact guidance must not drop the uncertainty rules.
      expect(action.postSubmitPrompt).toContain('statically_resolved');
      expect(action.postSubmitPrompt).toContain('m31a-impact-risk-v1');
    });

    it('--max-results is validated and forwarded to the tool', async () => {
      const context = makeContext();
      const action = asToolAction(
        await impactCommand.action?.(context, '--max-results 5'),
      );
      expect(action.toolArgs).toEqual({ mode: 'diff', max_results: 5 });

      await impactCommand.action?.(context, '--max-results=0');
      expect(lastAddedText(context)).toEqual(
        expect.objectContaining({
          type: MessageType.ERROR,
          text: expect.stringContaining('Invalid --max-results'),
        }),
      );

      await impactCommand.action?.(context, 'diff --max-results abc');
      expect(lastAddedText(context).text).toContain('Invalid --max-results');
    });

    it('bare /impact --json preserves the deterministic diff JSON report', async () => {
      const context = makeContext();
      const result = await impactCommand.action?.(context, '--json');
      expect(result).toBeUndefined();
      expect(mockImpactService.analyzeDiff).toHaveBeenCalledWith({
        staged: false,
        repoRoot: '/repo',
        maxResults: undefined,
      });
      const last = lastAddedText(context);
      expect(last.type).toBe(MessageType.INFO);
      expect(JSON.parse(last.text)).toMatchObject({ queryKind: 'diff' });
    });

    it('/impact diff --staged --json returns deterministic JSON without scheduling AI', async () => {
      const context = makeContext();
      const result = await impactCommand.action?.(
        context,
        'diff --staged --json',
      );
      expect(result).toBeUndefined();
      expect(mockImpactService.analyzeDiff).toHaveBeenCalledWith({
        staged: true,
        repoRoot: '/repo',
        maxResults: undefined,
      });
      expect(JSON.parse(lastAddedText(context).text)).toMatchObject({
        queryKind: 'diff',
      });
    });

    it('rejects extra positionals and unknown flags for diff', async () => {
      const context = makeContext();

      const extra = await impactCommand.action?.(
        context,
        'diff something-else',
      );
      expect(extra).toBeUndefined();
      expect(lastAddedText(context)).toEqual(
        expect.objectContaining({
          type: MessageType.ERROR,
          text: expect.stringContaining('Usage: /impact diff'),
        }),
      );

      const unknown = await impactCommand.action?.(context, 'diff --nope');
      expect(unknown).toBeUndefined();
      expect(lastAddedText(context).text).toContain('Unknown /impact flag');
      expect(mockImpactService.analyzeDiff).not.toHaveBeenCalled();
    });
  });

  describe('AI file, symbol, and explain analysis', () => {
    it('/impact file <path> schedules a file query with an analyst prompt', async () => {
      const context = makeContext();
      const action = asToolAction(
        await impactCommand.action?.(context, 'file src/a.ts'),
      );
      expect(action.toolName).toBe(IMPACT_ANALYSIS_TOOL_NAME);
      expect(action.toolArgs).toEqual({
        mode: 'file',
        file_path: 'src/a.ts',
      });
      expect(action.postSubmitPrompt).toContain('src/a.ts');
      expect(mockImpactService.analyzeFile).not.toHaveBeenCalled();
    });

    it('/impact file forwards --max-results to the tool', async () => {
      const context = makeContext();
      const action = asToolAction(
        await impactCommand.action?.(context, 'file src/a.ts --max-results 7'),
      );
      expect(action.toolArgs).toEqual({
        mode: 'file',
        file_path: 'src/a.ts',
        max_results: 7,
      });
    });

    it('/impact file --json stays deterministic (JSON wins over --compact formatting)', async () => {
      const context = makeContext();

      const jsonResult = await impactCommand.action?.(
        context,
        'file src/a.ts --json',
      );
      expect(jsonResult).toBeUndefined();
      expect(mockImpactService.analyzeFile).toHaveBeenCalledWith({
        filePath: path.resolve('/repo/src/a.ts'),
        maxResults: undefined,
      });
      expect(JSON.parse(lastAddedText(context).text)).toMatchObject({
        queryKind: 'file',
      });

      const compactJsonResult = await impactCommand.action?.(
        context,
        'file src/a.ts --compact --json',
      );
      expect(compactJsonResult).toBeUndefined();
      expect(JSON.parse(lastAddedText(context).text)).toMatchObject({
        queryKind: 'file',
      });
    });

    it('malformed file invocations are errors, not AI prompts', async () => {
      const context = makeContext();

      expect(await impactCommand.action?.(context, 'file')).toBeUndefined();
      expect(lastAddedText(context).text).toContain('Usage: /impact file');

      expect(
        await impactCommand.action?.(context, 'file src/a.ts src/b.ts'),
      ).toBeUndefined();
      expect(lastAddedText(context).text).toContain('Usage: /impact file');
      expect(mockImpactService.analyzeFile).not.toHaveBeenCalled();
    });

    it('external paths cannot bypass workspace restrictions for AI file analysis', async () => {
      const context = makeContext(() => 'Path not in workspace');
      const result = await impactCommand.action?.(
        context,
        'file ../outside.ts',
      );
      expect(result).toBeUndefined();
      expect(mockImpactService.analyzeFile).not.toHaveBeenCalled();
      expect(lastAddedText(context)).toEqual(
        expect.objectContaining({
          type: MessageType.ERROR,
          text: expect.stringContaining('Path not in workspace'),
        }),
      );
    });

    it('/impact symbol <name> schedules a symbol query', async () => {
      const context = makeContext();
      const action = asToolAction(
        await impactCommand.action?.(context, 'symbol ImpactService'),
      );
      expect(action.toolArgs).toEqual({
        mode: 'symbol',
        target: 'ImpactService',
      });
      expect(action.postSubmitPrompt).toContain('ImpactService');
      expect(mockImpactService.analyzeSymbol).not.toHaveBeenCalled();
    });

    it('/impact symbol <name> <file> restricts the query to a file', async () => {
      const context = makeContext();
      const action = asToolAction(
        await impactCommand.action?.(
          context,
          'symbol ImpactService src/service.ts',
        ),
      );
      expect(action.toolArgs).toEqual({
        mode: 'symbol',
        target: 'ImpactService',
        file_path: 'src/service.ts',
      });
    });

    it('/impact symbol --json stays deterministic and malformed symbol calls error', async () => {
      const context = makeContext();

      const jsonResult = await impactCommand.action?.(
        context,
        'symbol ImpactService src/service.ts --json',
      );
      expect(jsonResult).toBeUndefined();
      expect(mockImpactService.analyzeSymbol).toHaveBeenCalledWith({
        symbol: 'ImpactService',
        filePath: path.resolve('/repo/src/service.ts'),
        maxResults: undefined,
      });
      expect(JSON.parse(lastAddedText(context).text)).toMatchObject({
        queryKind: 'symbol',
      });

      expect(await impactCommand.action?.(context, 'symbol')).toBeUndefined();
      expect(lastAddedText(context).text).toContain('Usage: /impact symbol');

      expect(
        await impactCommand.action?.(context, 'symbol a b c'),
      ).toBeUndefined();
      expect(lastAddedText(context).text).toContain('Usage: /impact symbol');
    });

    it('/impact explain <source> <target> passes both endpoints to the tool', async () => {
      const context = makeContext();
      const action = asToolAction(
        await impactCommand.action?.(context, 'explain src/a.ts src/b.ts'),
      );
      expect(action.toolName).toBe(IMPACT_ANALYSIS_TOOL_NAME);
      expect(action.toolArgs).toEqual({
        mode: 'explain',
        target: 'src/a.ts',
        explain_target: 'src/b.ts',
      });
      expect(action.postSubmitPrompt).toContain('src/a.ts');
      expect(action.postSubmitPrompt).toContain('src/b.ts');
      expect(mockImpactService.explainDependency).not.toHaveBeenCalled();
    });

    it('/impact explain --json stays deterministic and malformed calls error', async () => {
      const context = makeContext();

      const jsonResult = await impactCommand.action?.(
        context,
        'explain src/a.ts src/b.ts --json',
      );
      expect(jsonResult).toBeUndefined();
      expect(mockImpactService.explainDependency).toHaveBeenCalledWith({
        source: 'src/a.ts',
        target: 'src/b.ts',
      });
      expect(JSON.parse(lastAddedText(context).text)).toMatchObject({
        queryKind: 'dependency_explanation',
      });

      expect(
        await impactCommand.action?.(context, 'explain src/a.ts'),
      ).toBeUndefined();
      expect(lastAddedText(context).text).toContain('Usage: /impact explain');
    });

    it('unknown flags on explicit subcommands produce errors', async () => {
      const context = makeContext();
      const result = await impactCommand.action?.(
        context,
        'file src/a.ts --unknown-flag',
      );
      expect(result).toBeUndefined();
      expect(lastAddedText(context)).toEqual(
        expect.objectContaining({
          type: MessageType.ERROR,
          text: expect.stringContaining('Unknown /impact flag'),
        }),
      );
    });
  });

  describe('natural-language impact requests', () => {
    it('returns a submit_prompt investigation instead of an unknown-subcommand error', async () => {
      const context = makeContext();
      const action = asSubmitPrompt(
        await impactCommand.action?.(
          context,
          'I want to replace our session persistence mechanism.',
        ),
      );
      expect(action.content).toContain(
        'I want to replace our session persistence mechanism.',
      );
      expect(action.content).toContain(IMPACT_ANALYSIS_TOOL_NAME);
      expect(action.content).toContain('M31A Impact Assessment');
      expect(context.ui.addItem).not.toHaveBeenCalledWith(
        expect.objectContaining({
          text: expect.stringContaining('Unknown /impact subcommand'),
        }),
      );
    });

    it('handles hypothetical questions with spaces', async () => {
      const context = makeContext();
      const action = asSubmitPrompt(
        await impactCommand.action?.(
          context,
          'What would happen if we moved provider initialization into a separate service?',
        ),
      );
      expect(action.content).toContain(
        'What would happen if we moved provider initialization into a separate service?',
      );
    });

    it('applies trailing --compact to the investigation instructions', async () => {
      const context = makeContext();
      const action = asSubmitPrompt(
        await impactCommand.action?.(
          context,
          'Investigate the consequences of changing the authentication lifecycle. --compact',
        ),
      );
      expect(action.content).toContain('concise');
      expect(action.content).toContain(
        'Investigate the consequences of changing the authentication lifecycle.',
      );
    });

    it('applies leading --compact to the investigation instructions', async () => {
      const context = makeContext();
      const action = asSubmitPrompt(
        await impactCommand.action?.(
          context,
          '--compact Identify the components affected by replacing the storage backend',
        ),
      );
      expect(action.content).toContain('concise');
      expect(action.content).toContain(
        'Identify the components affected by replacing the storage backend',
      );
    });

    it('rejects --json combined with a natural-language request', async () => {
      const context = makeContext();
      const result = await impactCommand.action?.(
        context,
        '--json What is impacted by changing the auth lifecycle?',
      );
      expect(result).toBeUndefined();
      expect(lastAddedText(context)).toEqual(
        expect.objectContaining({
          type: MessageType.ERROR,
          text: expect.stringContaining('--json cannot be combined'),
        }),
      );
    });
  });

  describe('deterministic status and index operations', () => {
    it('/impact status remains deterministic, including --json', async () => {
      const context = makeContext();

      const markdownResult = await impactCommand.action?.(context, 'status');
      expect(markdownResult).toBeUndefined();
      expect(mockImpactService.getStatus).toHaveBeenCalledWith({
        refresh: true,
      });
      expect(lastAddedText(context)).toEqual(
        expect.objectContaining({ type: MessageType.INFO }),
      );

      const jsonResult = await impactCommand.action?.(context, 'status --json');
      expect(jsonResult).toBeUndefined();
      expect(JSON.parse(lastAddedText(context).text)).toMatchObject({
        queryKind: 'index_status',
      });

      // Deterministic compact formatting is preserved for raw reports.
      const compactResult = await impactCommand.action?.(
        context,
        'status --compact',
      );
      expect(compactResult).toBeUndefined();
      expect(lastAddedText(context).text).toContain('## M31A Impact Report');
    });

    it('/impact status rejects extra arguments', async () => {
      const context = makeContext();
      expect(
        await impactCommand.action?.(context, 'status extra'),
      ).toBeUndefined();
      expect(lastAddedText(context).text).toContain('Usage: /impact status');
      expect(mockImpactService.getStatus).not.toHaveBeenCalled();
    });

    it('/impact index and --rebuild remain functional; unknown index args error', async () => {
      const context = makeContext();

      await impactCommand.action?.(context, 'index');
      expect(mockImpactService.syncIndex).toHaveBeenCalledWith({
        forceRebuild: false,
      });

      await impactCommand.action?.(context, 'index --rebuild');
      expect(mockImpactService.syncIndex).toHaveBeenCalledWith({
        forceRebuild: true,
      });

      const bad = await impactCommand.action?.(context, 'index --bogus');
      expect(bad).toBeUndefined();
      expect(lastAddedText(context)).toEqual(
        expect.objectContaining({
          type: MessageType.ERROR,
          text: expect.stringContaining('Unknown /impact index argument'),
        }),
      );
    });
  });

  describe('slash-command processor routing', () => {
    it('routes explicit subcommands and natural language through parseSlashCommand', async () => {
      const context = makeContext();
      const commands = [impactCommand];

      const fileParsed = parseSlashCommand('/impact file src/a.ts', commands);
      expect(fileParsed.commandToExecute?.name).toBe('file');
      expect(fileParsed.args).toBe('src/a.ts');
      const fileAction = asToolAction(
        await fileParsed.commandToExecute?.action?.(context, fileParsed.args),
      );
      expect(fileAction.toolArgs).toEqual({
        mode: 'file',
        file_path: 'src/a.ts',
      });

      const nlParsed = parseSlashCommand(
        '/impact I want to replace our session persistence mechanism.',
        commands,
      );
      expect(nlParsed.commandToExecute?.name).toBe('impact');
      expect(nlParsed.args).toBe(
        'I want to replace our session persistence mechanism.',
      );
      const nlAction = asSubmitPrompt(
        await nlParsed.commandToExecute?.action?.(context, nlParsed.args),
      );
      expect(nlAction.content).toContain('session persistence mechanism');

      const bareParsed = parseSlashCommand('/impact', commands);
      expect(bareParsed.commandToExecute?.name).toBe('impact');
      expect(bareParsed.args).toBe('');
      const bareAction = asToolAction(
        await bareParsed.commandToExecute?.action?.(context, bareParsed.args),
      );
      expect(bareAction.toolArgs).toEqual({ mode: 'diff' });
    });
  });

  describe('analyst prompt builders', () => {
    it('analyst prompt encodes evidence, uncertainty, and report structure rules', () => {
      const prompt = buildImpactAnalystPrompt('changing the file `src/a.ts`');
      for (const expected of [
        'M31A Impact Assessment',
        'Executive Summary',
        'Architectural Consequences',
        'Potential Regressions',
        'Testing and Verification',
        'Recommended Implementation Strategy',
        'Unresolved Questions and Limitations',
        'Confidence Assessment',
        'statically_resolved',
        'partially_resolved',
        'inferred',
        'unresolved',
        'm31a-impact-risk-v1',
        'not a calibrated probability',
        'Never interpret unavailable or unmeasured execution coverage as 0%',
        'Never fabricate',
        IMPACT_ANALYSIS_TOOL_NAME,
        'read-only',
      ]) {
        expect(prompt).toContain(expected);
      }
    });

    it('compact analyst prompt still preserves risks and uncertainties', () => {
      const prompt = buildImpactAnalystPrompt('the current changes', {
        compact: true,
      });
      expect(prompt).toContain('concise');
      expect(prompt).toContain('unresolved questions');
      expect(prompt).toContain('statically_resolved');
    });

    it('investigation prompt instructs repository investigation and clarification', () => {
      const prompt = buildImpactInvestigationPrompt(
        'What if we replace the storage backend?',
      );
      expect(prompt).toContain('What if we replace the storage backend?');
      expect(prompt).toContain(IMPACT_ANALYSIS_TOOL_NAME);
      expect(prompt).toContain('ask_user');
      expect(prompt).toContain('read-only');
      expect(prompt).toContain('M31A Impact Assessment');
    });
  });
});
