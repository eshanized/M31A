import type { ConcreteNode } from '../graph/types.js';
import { NodeType } from '../graph/types.js';
import type { ContextEnvironment } from '../pipeline/environment.js';
import { LlmRole } from '../../telemetry/llmRole.js';
import { formatNodesForLlm } from './formatNodesForLlm.js';
import { randomUUID } from 'node:crypto';
import { isRecord } from '../../utils/markdownUtils.js';
import { renderSnapshotDeltaPrompt } from '../../prompts/utilities/context-maintenance.js';

function isStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((item) => typeof item === 'string')
  );
}

function isTaskArray(
  value: unknown,
): value is Array<{ id: string; description: string }> {
  return (
    Array.isArray(value) &&
    value.every((item) => {
      if (!isRecord(item)) return false;
      const id = item['id'];
      const desc = item['description'];
      return typeof id === 'string' && typeof desc === 'string';
    })
  );
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

export interface SnapshotState {
  active_tasks: Array<{ id: string; description: string }>;
  discovered_facts: string[];
  constraints_and_preferences: string[];
  recent_arc: string[];
}

import { debugLogger } from '../../utils/debugLogger.js';

export function isSnapshotState(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return false;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!isRecord(parsed)) return false;

    // Accept older partial snapshots for migration, but validate every
    // category that is present. New snapshots always write all four.
    const hasStateCategory =
      'active_tasks' in parsed ||
      'discovered_facts' in parsed ||
      'constraints_and_preferences' in parsed ||
      'recent_arc' in parsed ||
      typeof parsed['summary'] === 'string';
    if (!hasStateCategory) return false;

    return (
      (!('active_tasks' in parsed) || isTaskArray(parsed['active_tasks'])) &&
      (!('discovered_facts' in parsed) || isStringArray(parsed['discovered_facts'])) &&
      (!('constraints_and_preferences' in parsed) ||
        isStringArray(parsed['constraints_and_preferences'])) &&
      (!('recent_arc' in parsed) || isStringArray(parsed['recent_arc'])) &&
      (!('summary' in parsed) || typeof parsed['summary'] === 'string')
    );
  } catch {
    debugLogger.log('[isSnapshotState] PARSE FAILED FOR:', trimmed);
    return false;
  }
}

export interface BaselineSnapshotInfo {
  text: string;
  abstractsIds: string[];
  id: string;
  timestamp: number;
}

/**
 * Global Lookback: Scans the target nodes in reverse to find the absolute
 * most recent valid Snapshot node to use as a Delta baseline.
 */
export function findLatestSnapshotBaseline(
  targets: readonly ConcreteNode[],
): BaselineSnapshotInfo | undefined {
  debugLogger.log(
    '[findLatestSnapshotBaseline] Targets:',
    targets.map((t) => ({
      id: t.id,
      type: t.type,
      text:
        t.payload &&
        typeof t.payload === 'object' &&
        'text' in t.payload &&
        typeof t.payload.text === 'string'
          ? t.payload.text.substring(0, 20)
          : '',
    })),
  );
  const lastSnapshotNode = [...targets]
    .reverse()
    .find(
      (n) =>
        n.type === NodeType.SNAPSHOT &&
        typeof n.payload.text === 'string' &&
        isSnapshotState(n.payload.text),
    );

  if (lastSnapshotNode?.payload.text) {
    return {
      text: lastSnapshotNode.payload.text,
      abstractsIds: lastSnapshotNode.abstractsIds
        ? [...lastSnapshotNode.abstractsIds]
        : [],
      id: lastSnapshotNode.id,
      timestamp: lastSnapshotNode.timestamp,
    };
  }

  return undefined;
}

export class SnapshotGenerator {
  constructor(private readonly env: ContextEnvironment) {}

  async synthesizeSnapshot(
    nodes: readonly ConcreteNode[],
    previousStateJson?: string,
    options: { maxSummaryTurns?: number; maxStateTokens?: number } = {},
  ): Promise<string> {
    const emptyState: SnapshotState = {
      active_tasks: [],
      discovered_facts: [],
      constraints_and_preferences: [],
      recent_arc: [],
    };

    let previousState = emptyState;
    if (previousStateJson) {
      if (!isSnapshotState(previousStateJson)) {
        throw new Error('Previous snapshot is malformed; refusing to compact it.');
      }
      const parsed = JSON.parse(previousStateJson) as Record<string, unknown>;
      let loadedArc: string[] = [];
      if (isStringArray(parsed['recent_arc'])) {
        loadedArc = parsed['recent_arc'];
      } else if (isString(parsed['summary']) && parsed['summary']) {
        // Migrate legacy v1 summary to V2 recent_arc array.
        loadedArc = [parsed['summary']];
      }

      previousState = {
        active_tasks: isTaskArray(parsed['active_tasks']) ? parsed['active_tasks'] : [],
        discovered_facts: isStringArray(parsed['discovered_facts']) ? parsed['discovered_facts'] : [],
        constraints_and_preferences: isStringArray(parsed['constraints_and_preferences'])
          ? parsed['constraints_and_preferences']
          : [],
        recent_arc: loadedArc,
      };
    }
    let pressureWarning = '';
    const stateString = JSON.stringify(previousState);
    const estimatedTokens =
      this.env.tokenCalculator.estimateTokensForString(stateString);
    const maxTokens = options.maxStateTokens ?? 4000;

    if (estimatedTokens > maxTokens * 0.8) {
      pressureWarning = `\n\n[CRITICAL WARNING]: The Master State is currently at ${((estimatedTokens / maxTokens) * 100).toFixed(0)}% of its maximum capacity! You MUST aggressively prune obsolete, irrelevant, or overly granular facts and constraints using \`obsolete_fact_indices\` and \`obsolete_constraint_indices\`.`;
    }

    const systemPrompt = renderSnapshotDeltaPrompt(pressureWarning);

    const userPromptText = `CURRENT MASTER STATE:
${JSON.stringify(previousState, null, 2)}

TRANSCRIPT OF NEW TURNS:
${formatNodesForLlm(nodes)}`;

    const patchSchema = {
      type: 'object',
      properties: {
        new_facts: {
          type: 'array',
          items: { type: 'string' },
          description:
            'New specific, empirical facts discovered in this transcript chunk.',
        },
        new_constraints: {
          type: 'array',
          items: { type: 'string' },
          description:
            'New specific rules or instructions provided by the user in this chunk.',
        },
        new_tasks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              description: {
                type: 'string',
                description: 'The task goal/description.',
              },
            },
          },
        },
        resolved_task_ids: {
          type: 'array',
          items: { type: 'string' },
          description:
            'IDs of tasks from the CURRENT MASTER STATE that were explicitly completed or abandoned in this transcript chunk.',
        },
        chronological_summary: {
          type: 'string',
          description:
            'A 1-2 sentence summary of the mechanical actions taken in this transcript chunk.',
        },
      },
    };

    const result = await this.env.llmClient.generateJson({
      role: LlmRole.UTILITY_STATE_SNAPSHOT_PROCESSOR,
      modelConfigKey: { model: 'context-snapshotter' },
      contents: [{ role: 'user', parts: [{ text: userPromptText }] }],
      systemInstruction: { role: 'system', parts: [{ text: systemPrompt }] },
      schema: patchSchema,
      promptId: this.env.promptId,
      abortSignal: new AbortController().signal,
    });
    if (!isRecord(result)) {
      throw new Error('Snapshot generation returned a non-object patch.');
    }
    const patch: Record<string, unknown> = result;
    const validateStringArrayField = (field: string): void => {
      if (field in patch && !isStringArray(patch[field])) {
        throw new Error(`Snapshot patch field "${field}" must be a string array.`);
      }
    };
    validateStringArrayField('new_facts');
    validateStringArrayField('new_constraints');
    validateStringArrayField('resolved_task_ids');
    if (
      'new_tasks' in patch &&
      (!Array.isArray(patch['new_tasks']) ||
        !patch['new_tasks'].every(
          (task) =>
            isRecord(task) &&
            typeof task['description'] === 'string' &&
            task['description'].trim().length > 0,
        ))
    ) {
      throw new Error('Snapshot patch field "new_tasks" is malformed.');
    }
    if (
      'chronological_summary' in patch &&
      typeof patch['chronological_summary'] !== 'string'
    ) {
      throw new Error('Snapshot patch field "chronological_summary" must be a string.');
    }

    // Merging Application Logic (The Safeguard)
    const newState: SnapshotState = {
      active_tasks: [...previousState.active_tasks],
      discovered_facts: [...previousState.discovered_facts],
      constraints_and_preferences: [
        ...previousState.constraints_and_preferences,
      ],
      recent_arc: [...previousState.recent_arc],
    };

    // 1. Process Deletions (Resolved Tasks & Obsolete Items)
    const resolvedIds = patch['resolved_task_ids'];
    if (isStringArray(resolvedIds)) {
      const resolvedSet = new Set(resolvedIds);
      newState.active_tasks = newState.active_tasks.filter(
        (t) => !resolvedSet.has(t.id),
      );
    }

    // 2. Process Additions
    const newTasks = patch['new_tasks'];
    if (Array.isArray(newTasks)) {
      for (const t of newTasks) {
        if (isRecord(t)) {
          const desc = t['description'];
          if (typeof desc === 'string' && desc) {
            newState.active_tasks.push({
              id: `task_${randomUUID().slice(0, 8)}`,
              description: desc,
            });
          }
        }
      }
    }

    const newFacts = patch['new_facts'];
    if (isStringArray(newFacts)) {
      newState.discovered_facts.push(...newFacts);
    }

    const newConstraints = patch['new_constraints'];
    if (isStringArray(newConstraints)) {
      newState.constraints_and_preferences.push(...newConstraints);
    }

    // 3. Update Summary (Rolling Window)
    const chronoSummary = patch['chronological_summary'];
    if (typeof chronoSummary === 'string' && chronoSummary) {
      newState.recent_arc.push(chronoSummary);
      const maxTurns = options.maxSummaryTurns ?? 5;
      if (newState.recent_arc.length > maxTurns) {
        newState.recent_arc = newState.recent_arc.slice(-maxTurns);
      }
    }

    // 4. Enforce the state budget without deleting facts, user constraints, or
    // outstanding tasks. Narrative history is the only disposable category.
    let currentTokens = this.env.tokenCalculator.estimateTokensForString(
      JSON.stringify(newState),
    );
    while (currentTokens > maxTokens && newState.recent_arc.length > 0) {
      newState.recent_arc.shift();
      currentTokens = this.env.tokenCalculator.estimateTokensForString(
        JSON.stringify(newState),
      );
    }

    if (!Number.isFinite(currentTokens) || currentTokens > maxTokens) {
      throw new Error(
        'Snapshot exceeds its token budget after removing narrative history; source nodes must remain unconsumed.',
      );
    }

    const snapshotText = JSON.stringify(newState);
    if (!isSnapshotState(snapshotText)) {
      throw new Error('Snapshot generator produced an invalid state document.');
    }
    return snapshotText;
  }
}

/**
 * Shared logic for working with Snapshot node state.
 */
export class SnapshotStateHelper {
  /**
   * Flatten nested abstract IDs to only the "pristine" (non-snapshot) IDs.
   */
  static flattenAbstracts(
    nodes: ConcreteNode[],
    abstractsIds: readonly string[],
  ): string[] {
    const pristineIds: string[] = [];
    const nodeMap = new Map(nodes.map((n) => [n.id, n]));

    const walk = (ids: readonly string[]) => {
      for (const id of ids) {
        const node = nodeMap.get(id);
        if (!node) {
          // Fallback: if node not in map, treat as pristine ID
          pristineIds.push(id);
          continue;
        }

        if (node.type === NodeType.SNAPSHOT && node.abstractsIds) {
          walk(node.abstractsIds);
        } else {
          pristineIds.push(id);
        }
      }
    };

    walk(abstractsIds);
    return Array.from(new Set(pristineIds)); // Dedupe
  }

  /**
   * Helper to extract state from the most recent snapshot in a list of nodes.
   */
  static exportState(nodes: ConcreteNode[]): {
    snapshot?: { text: string; consumedIds: string[] };
  } {
    const baseline = findLatestSnapshotBaseline(nodes);
    if (!baseline) return {};

    const node = nodes.find((n) => n.id === baseline.id);
    if (!node || node.type !== NodeType.SNAPSHOT) return {};

    const consumedIds = this.flattenAbstracts(nodes, node.abstractsIds || []);

    return {
      snapshot: {
        text: baseline.text,
        consumedIds,
      },
    };
  }
}
