import type { JSONSchemaType } from 'ajv';
import type { AsyncContextProcessor, ProcessArgs } from '../pipeline.js';
import type { ContextEnvironment } from '../pipeline/environment.js';
import {
  SnapshotGenerator,
  findLatestSnapshotBaseline,
  isSnapshotState,
} from '../utils/snapshotGenerator.js';
import { debugLogger } from '../../utils/debugLogger.js';

export interface StateSnapshotAsyncProcessorOptions {
  type?: 'accumulate' | 'point-in-time';
  systemInstruction?: string;
  maxSummaryTurns?: number;
  maxStateTokens?: number;
}

export const StateSnapshotAsyncProcessorOptionsSchema: JSONSchemaType<StateSnapshotAsyncProcessorOptions> =
  {
    type: 'object',
    properties: {
      type: {
        type: 'string',
        enum: ['accumulate', 'point-in-time'],
        nullable: true,
      },
      systemInstruction: { type: 'string', nullable: true },
      maxSummaryTurns: { type: 'number', nullable: true },
      maxStateTokens: { type: 'number', nullable: true },
    },
    required: [],
  };

export function createStateSnapshotAsyncProcessor(
  id: string,
  env: ContextEnvironment,
  options: StateSnapshotAsyncProcessorOptions,
): AsyncContextProcessor {
  const generator = new SnapshotGenerator(env);

  return {
    id,
    name: 'StateSnapshotAsyncProcessor',
    process: async ({ targets, inbox }: ProcessArgs): Promise<void> => {
      if (targets.length === 0) return;

      try {
        let supersededDraftIds: string[] = [];
        const processorType = options.type ?? 'point-in-time';
        let nodesToSummarize = [...targets];
        let previousStateJson: string | undefined = undefined;
        let previousBaselineIdToExclude: string | undefined;

        if (processorType === 'accumulate') {
          // 1. Look for the most recent unconsumed accumulate snapshot in the inbox
          const proposedSnapshots = inbox.getMessages<{
            newText: string;
            consumedIds: string[];
            type: string;
            supersedesDraftIds?: string[];
          }>('PROPOSED_SNAPSHOT');
          const accumulateSnapshots = proposedSnapshots.filter(
            (s) => s.payload.type === 'accumulate',
          );

          if (accumulateSnapshots.length > 0) {
            // Sort to find the most recent draft; break same-millisecond ties
            // by broader coverage, then later insertion order.
            const latest = accumulateSnapshots
              .map((snapshot, index) => ({ snapshot, index }))
              .sort((a, b) => {
                const aCount = Array.isArray(a.snapshot.payload.consumedIds)
                  ? a.snapshot.payload.consumedIds.length
                  : -1;
                const bCount = Array.isArray(b.snapshot.payload.consumedIds)
                  ? b.snapshot.payload.consumedIds.length
                  : -1;
                return (
                  b.snapshot.timestamp - a.snapshot.timestamp ||
                  bCount - aCount ||
                  b.index - a.index
                );
              })[0].snapshot;

            const targetIds = targets.map((node) => node.id);
            const draftConsumedIds = latest.payload.consumedIds;
            const priorSupersededDraftIds = latest.payload.supersedesDraftIds;
            const hasWellFormedCoverageIds =
              Array.isArray(draftConsumedIds) &&
              draftConsumedIds.length > 0 &&
              draftConsumedIds.every((id) => typeof id === 'string') &&
              new Set(draftConsumedIds).size === draftConsumedIds.length;
            const draftIndexes = hasWellFormedCoverageIds
              ? draftConsumedIds.map((id) => targetIds.indexOf(id))
              : [];
            const validDraftCoverage =
              hasWellFormedCoverageIds &&
              draftIndexes.every((index, position) => index === position);
            const validDraftAncestry =
              priorSupersededDraftIds === undefined ||
              (Array.isArray(priorSupersededDraftIds) &&
                priorSupersededDraftIds.every(
                  (id) => typeof id === 'string' && id !== latest.id,
                ) &&
                new Set(priorSupersededDraftIds).size ===
                  priorSupersededDraftIds.length);

            const isValidState = isSnapshotState(latest.payload.newText);
            if (!isValidState || !validDraftCoverage || !validDraftAncestry) {
              if (
                !isValidState ||
                !validDraftAncestry ||
                !hasWellFormedCoverageIds
              ) {
                debugLogger.error(
                  '[StateSnapshotAsyncProcessor] Refusing to replace an invalid accumulated snapshot draft.',
                );
              } else {
                // Well-formed IDs that no longer align with current targets are
                // expected after concurrent masking, degradation, or compaction.
                debugLogger.debug(
                  '[StateSnapshotAsyncProcessor] Refusing to replace a stale accumulated snapshot draft.',
                );
              }
              return;
            }

            // Keep every ancestor draft until the graph processor validates and
            // commits the newest replacement. A failed or rejected proposal
            // must leave the entire accumulation chain recoverable.
            supersededDraftIds = [
              ...(priorSupersededDraftIds ?? []),
              latest.id,
            ];
            previousStateJson = latest.payload.newText;
            const alreadySummarizedIds = new Set(draftConsumedIds);
            nodesToSummarize = nodesToSummarize.filter(
              (node) => !alreadySummarizedIds.has(node.id),
            );
          } else {
            // 2. Global Lookback: No draft in inbox, scan the context graph for the last live snapshot
            const baseline = findLatestSnapshotBaseline(targets);

            if (baseline) {
              previousStateJson = baseline.text;
              previousBaselineIdToExclude = baseline.id;
              // The live baseline snapshot is already part of targets and is
              // included in the new proposal. Its abstracted source IDs are
              // not live graph nodes and must not be marked as consumed again.
            } else {
              debugLogger.log(
                '[StateSnapshotAsyncProcessor] No previous snapshot found in Inbox or Graph. Initializing new Master State baseline in background.',
              );
            }
          }
        }

        // Exclude only the exact snapshot node used as the baseline. Matching
        // by text could remove a different, older snapshot with identical text.
        if (previousBaselineIdToExclude) {
          nodesToSummarize = nodesToSummarize.filter(
            (node) => node.id !== previousBaselineIdToExclude,
          );
        }

        if (nodesToSummarize.length === 0) return;

        const snapshotText = await generator.synthesizeSnapshot(
          nodesToSummarize,
          previousStateJson,
          {
            maxSummaryTurns: options.maxSummaryTurns,
            maxStateTokens: options.maxStateTokens,
          },
        );

        if (!isSnapshotState(snapshotText)) {
          throw new Error(
            'Snapshot generator returned an invalid state document.',
          );
        }

        env.tracer.logEvent(
          'StateSnapshotAsyncProcessor',
          'Snapshot Synthesized',
          {
            snapshotText,
          },
        );

        const newConsumedIds = targets.map((target) => target.id);

        // In V2, async pipelines communicate their work to the inbox, and the processor picks it up.
        env.inbox.publish('PROPOSED_SNAPSHOT', {
          newText: snapshotText,
          consumedIds: newConsumedIds,
          type: processorType,
          timestamp: targets[targets.length - 1].timestamp,
          ...(supersededDraftIds.length > 0
            ? { supersedesDraftIds: supersededDraftIds }
            : {}),
        });

        // The superseded draft remains available until the synchronous graph
        // processor validates coverage and commits this replacement.
      } catch (e) {
        debugLogger.error(
          'StateSnapshotAsyncProcessor failed to generate snapshot',
          e,
        );
      }
    },
  };
}
