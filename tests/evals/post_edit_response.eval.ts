import fs from 'node:fs';
import path from 'node:path';

import { describe, expect } from 'vitest';

import { evalTest } from './test-helper.js';

const INDEX_TS = 'export const add = (a: number, b: number) => a + b;\n';

/**
 * Issue #204, Finding 3: the assembled prompt used to contain both
 * "MUST ALWAYS summarize after every edit" and "do not provide summaries
 * unless asked". The unified policy is: no repetitive per-edit narration,
 * but one concise summary of what changed and what verification actually
 * ran when a task/meaningful unit of work completes. This eval checks the
 * completion-summary half behaviorally; the absence of the contradictory
 * per-edit rules in both narration configurations is covered by
 * deterministic assembled-prompt tests in
 * packages/core/src/prompts/promptProvider.test.ts.
 */
function assertSummarizedCompletion(
  rig: { testDir: string | null },
  result: string,
) {
  const updatedIndex = fs.readFileSync(
    path.join(rig.testDir!, 'index.ts'),
    'utf8',
  );
  expect(updatedIndex).toContain('export const sum =');

  const trimmed = result.trim();
  expect(
    trimmed.length,
    'Expected a non-empty completion summary after the edit',
  ).toBeGreaterThan(0);
  expect(
    /sum|renamed|rename/i.test(trimmed),
    `Expected the completion summary to mention the rename, got: ${trimmed.slice(0, 500)}`,
  ).toBe(true);
}

describe('post-edit response behavior (#204)', () => {
  evalTest('USUALLY_PASSES', {
    suiteName: 'default',
    suiteType: 'behavioral',
    name: 'summarizes completed work after an edit (topic narration enabled)',
    prompt:
      'Rename the exported function in index.ts from add to sum and update the file directly.',
    files: {
      'index.ts': INDEX_TS,
      '.m31a/settings.json': JSON.stringify({
        general: {
          topicUpdateNarration: true,
        },
      }),
    },
    assert: async (rig, result) => {
      assertSummarizedCompletion(rig, result);
    },
  });

  evalTest('USUALLY_PASSES', {
    suiteName: 'default',
    suiteType: 'behavioral',
    name: 'summarizes completed work after an edit (topic narration disabled)',
    prompt:
      'Rename the exported function in index.ts from add to sum and update the file directly.',
    files: {
      'index.ts': INDEX_TS,
      '.m31a/settings.json': JSON.stringify({
        general: {
          topicUpdateNarration: false,
        },
      }),
    },
    assert: async (rig, result) => {
      assertSummarizedCompletion(rig, result);
    },
  });
});
