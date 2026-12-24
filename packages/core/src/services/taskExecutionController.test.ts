import { describe, expect, it } from 'vitest';
import { ApprovalMode } from '../policy/types.js';
import {
  TaskExecutionController,
  appendTaskStatePreservation,
  classifyTaskIntent,
  extractLatestTaskStateBlockFromHistory,
  parseTaskContractBlock,
  type TaskExecutionEvent,
} from './taskExecutionController.js';
import {
  EDIT_TOOL_NAME,
  GLOB_TOOL_NAME,
  GREP_TOOL_NAME,
  READ_FILE_TOOL_NAME,
  SHELL_TOOL_NAME,
  WRITE_FILE_TOOL_NAME,
  WRITE_TODOS_TOOL_NAME,
} from '../tools/tool-names.js';

describe('TaskExecutionController lifecycle and progress watchdog', () => {
  it('classifies distinct task intents without conflating read-only and implementation requests', () => {
    expect(classifyTaskIntent('Explain how routing works in M31A')).toBe(
      'answer',
    );
    expect(
      classifyTaskIntent('Investigate why startup memory usage increased'),
    ).toBe('research');
    expect(
      classifyTaskIntent('Review this PR and identify potential bugs'),
    ).toBe('review');
    expect(
      classifyTaskIntent('Review this PR and fix any issues you find'),
    ).toBe('implementation');
    expect(
      classifyTaskIntent('Create an implementation plan for migrating auth'),
    ).toBe('planning');
    expect(
      classifyTaskIntent(
        'We have not updated the information and logo according to https://github.com/eshanized/M31A, you update the information and logo on the website.',
      ),
    ).toBe('implementation');
    expect(
      classifyTaskIntent('Debug and fix the failing logout test crash'),
    ).toBe('debugging');
    expect(
      classifyTaskIntent('Run the release script and deploy staging'),
    ).toBe('automation');
    expect(
      classifyTaskIntent(
        "Update the docs but don't make any edits yet, just explain what needs changing",
      ),
    ).toBe('answer');
    expect(classifyTaskIntent('How do I update the logo?')).toBe('answer');
    expect(
      classifyTaskIntent('How do I update the logo?\nPlease update it now.'),
    ).toBe('implementation');
  });

  it('handles repeated whitespace and newlines in linear time without regex backtracking', () => {
    const start = Date.now();
    expect(classifyTaskIntent('review' + ' '.repeat(20_000) + '!')).toBe(
      'answer',
    );
    expect(
      classifyTaskIntent('how do I update' + '\n'.repeat(20_000) + 'something'),
    ).toBe('answer');
    expect(Date.now() - start).toBeLessThan(1000);
  });

  it('Test B: keeps research-only tasks strictly read-only with no edits encouraged', () => {
    const controller = new TaskExecutionController();
    const task = controller.startTask({
      promptId: 'prompt-research-1',
      objective: 'Investigate the architectural coupling in scheduler.ts',
    });

    expect(task.intent).toBe('research');
    expect(task.authorizedWriteScope).toBe('none');
    expect(task.phase).toBe('research');

    // Simulate repeated reads without new findings until stagnation triggers.
    for (let i = 0; i < task.researchBudget.stagnationThreshold + 1; i++) {
      controller.recordToolOutcome({
        toolName: READ_FILE_TOOL_NAME,
        args: { file_path: 'packages/core/src/scheduler/scheduler.ts' },
        success: true,
        resultText: 'content',
      });
    }

    const action = controller.evaluateProgress();
    expect(action.kind).toBe('nudge');
    if (action.kind === 'nudge') {
      expect(action.message).toContain('Synthesize your findings');
      expect(action.message).not.toContain('into strategy/implementation');
    }
  });

  it('Test C: transitions a multi-file implementation task from research -> strategy -> implementation -> verification', () => {
    const events: TaskExecutionEvent[] = [];
    const controller = new TaskExecutionController();
    controller.onEvent((event) => events.push(event));

    const task = controller.startTask({
      promptId: 'prompt-impl-1',
      objective:
        'Update the website header logo and footer repository information to match M31A.',
    });

    expect(task.intent).toBe('implementation');
    expect(task.authorizedWriteScope).toBe('workspace');
    expect(task.phase).toBe('research');

    controller.recordToolOutcome({
      toolName: GLOB_TOOL_NAME,
      args: { pattern: 'src/**/*.tsx' },
      success: true,
      resultText: 'src/components/Header.tsx\nsrc/components/Footer.tsx',
    });
    expect(task.discoveredFiles).toContain('src/components/Header.tsx');

    controller.recordToolOutcome({
      toolName: WRITE_TODOS_TOOL_NAME,
      args: {
        todos: [
          { description: 'Update header & footer', status: 'in_progress' },
        ],
      },
      success: true,
    });
    expect(task.phase).toBe('strategy');

    controller.recordToolOutcome({
      toolName: EDIT_TOOL_NAME,
      args: { file_path: 'src/components/Header.tsx' },
      success: true,
    });
    expect(task.phase).toBe('implementation');
    expect(task.modifiedFiles).toEqual(['src/components/Header.tsx']);

    controller.recordToolOutcome({
      toolName: SHELL_TOOL_NAME,
      args: { command: 'npm test' },
      success: true,
      resultText: 'All tests passed',
    });
    expect(task.phase).toBe('verification');
    expect(task.verificationResults).toHaveLength(1);
    expect(task.verificationResults[0].passed).toBe(true);

    const completeResult = controller.transitionPhase(
      'completed',
      'All edits applied and verified.',
    );
    expect(completeResult.ok).toBe(true);

    // Invalid transition out of completed must be rejected.
    const invalidResult = controller.transitionPhase(
      'research',
      'Should not reopen completed task',
    );
    expect(invalidResult.ok).toBe(false);
    expect(events.some((e) => e.type === 'invalid_transition')).toBe(true);
    expect(events.some((e) => e.type === 'phase_transition')).toBe(true);
  });

  it('Test D: detects research stall across distinct file reads and blocks after recovery exhaustion', () => {
    const controller = new TaskExecutionController();
    const task = controller.startTask({
      promptId: 'prompt-stall-1',
      objective: 'Update the logo text on the website.',
    });

    expect(task.researchBudget.complexity).toBe('small');
    const softLimit = task.researchBudget.softDiscoveryLimit;

    // Read distinct files past the soft budget without modifying anything.
    for (let i = 0; i < softLimit; i++) {
      controller.recordToolOutcome({
        toolName: READ_FILE_TOOL_NAME,
        args: { file_path: `src/file_${i}.ts` },
        success: true,
        resultText: `export const x${i} = ${i};`,
      });
    }

    const first = controller.evaluateProgress();
    expect(first.kind).toBe('nudge');
    if (first.kind === 'nudge') {
      expect(first.message).toContain('strategy/implementation');
      expect(first.message).toContain(task.intent);
    }

    // Continue reading without editing or documenting an unresolved question.
    controller.recordToolOutcome({
      toolName: READ_FILE_TOOL_NAME,
      args: { file_path: 'src/yet_another_1.ts' },
      success: true,
    });
    const second = controller.evaluateProgress();
    expect(second.kind).toBe('nudge');

    controller.recordToolOutcome({
      toolName: READ_FILE_TOOL_NAME,
      args: { file_path: 'src/yet_another_2.ts' },
      success: true,
    });
    const third = controller.evaluateProgress();
    expect(third.kind).toBe('block');
    expect(task.phase).toBe('blocked');
    expect(task.blockerReason).toBeDefined();
  });

  it('Test E: grants bounded research extension when genuine uncertainty is documented', () => {
    const controller = new TaskExecutionController();
    const task = controller.startTask({
      promptId: 'prompt-uncertain-1',
      objective: 'Update the website logo source.',
    });

    const originalSoft = task.researchBudget.softDiscoveryLimit;
    const originalHard = task.researchBudget.hardDiscoveryLimit;

    const granted = controller.recordUnresolvedQuestion(
      'Which SVG asset represents the updated dark-mode logo variant?',
      'Multiple candidate SVG files exist in public/assets with similar timestamps.',
    );

    expect(granted).toBe(true);
    expect(task.unresolvedQuestions).toHaveLength(1);
    expect(task.researchBudget.softDiscoveryLimit).toBeGreaterThan(
      originalSoft,
    );
    expect(task.researchBudget.hardDiscoveryLimit).toBeGreaterThan(
      originalHard,
    );
    expect(controller.evaluateProgress().kind).toBe('none');
  });

  it('Test F: records write failures without fake progress and nudges on repeated identical failures', () => {
    const controller = new TaskExecutionController();
    const task = controller.startTask({
      promptId: 'prompt-write-fail-1',
      objective: 'Update src/config.ts timeout constant.',
    });

    controller.recordToolOutcome({
      toolName: EDIT_TOOL_NAME,
      args: { file_path: 'src/config.ts' },
      success: false,
      error: 'old_string not found in file',
    });
    expect(task.modifiedFiles).toEqual([]);
    expect(task.failedWriteAttempts).toHaveLength(1);
    expect(task.failedWriteAttempts[0].count).toBe(1);

    controller.recordToolOutcome({
      toolName: WRITE_FILE_TOOL_NAME,
      args: { file_path: 'src/config.ts' },
      success: false,
      error: 'EACCES permission denied',
    });
    controller.recordToolOutcome({
      toolName: WRITE_FILE_TOOL_NAME,
      args: { file_path: 'src/config.ts' },
      success: false,
      error: 'EACCES permission denied',
    });

    const action = controller.evaluateProgress();
    expect(action.kind).toBe('nudge');
    if (action.kind === 'nudge') {
      expect(action.message).toContain(
        'Do not retry the same failing write unchanged',
      );
      expect(action.message).toContain('EACCES permission denied');
    }
    expect(task.modifiedFiles).toEqual([]);
  });

  it('Test G: enforces Plan Mode write scope even for explicit implementation directives and restored state', () => {
    const controller = new TaskExecutionController();
    const task = controller.startTask({
      promptId: 'prompt-plan-1',
      objective: 'Implement caching for the API client.',
      approvalMode: ApprovalMode.PLAN,
    });

    expect(task.intent).toBe('implementation');
    expect(task.authorizedWriteScope).toBe('plan-only');

    // Attempt to restore a serialized state claiming 'workspace' while in Plan Mode.
    const serializedWorkspace = controller
      .serializeStateBlock('prompt-plan-1')
      .replace(
        '"authorizedWriteScope":"plan-only"',
        '"authorizedWriteScope":"workspace"',
      );
    const restored = controller.restoreFromText(
      serializedWorkspace,
      ApprovalMode.PLAN,
    );
    expect(restored?.authorizedWriteScope).toBe('plan-only');
  });

  it('Test H: preserves active task contract deterministically across context compression', () => {
    const controller = new TaskExecutionController();
    const task = controller.startTask({
      promptId: 'prompt-compress-1',
      objective: 'Update website logo and footer metadata.',
    });

    controller.recordToolOutcome({
      toolName: GREP_TOOL_NAME,
      args: { pattern: 'logo' },
      success: true,
      resultText: 'src/Header.tsx:12:import logo from "./logo.svg"',
    });
    controller.recordToolOutcome({
      toolName: EDIT_TOOL_NAME,
      args: { file_path: 'src/Header.tsx' },
      success: true,
    });
    controller.recordUnresolvedQuestion(
      'Check favicon update requirement?',
      'Need to verify whether favicon.ico references the same logo.',
    );

    const block = controller.serializeStateBlock();
    const summaryWithState = appendTaskStatePreservation(
      '<state_snapshot><overall_goal>Update website</overall_goal></state_snapshot>',
      block,
    );

    const extracted = extractLatestTaskStateBlockFromHistory([
      { parts: [{ text: summaryWithState }] },
    ]);
    expect(extracted).toBeDefined();

    const freshController = new TaskExecutionController();
    const restored = freshController.restoreFromText(
      extracted!,
      ApprovalMode.DEFAULT,
    );
    expect(restored).toBeDefined();
    expect(restored!.taskId).toBe(task.taskId);
    expect(restored!.objective).toBe(task.objective);
    expect(restored!.intent).toBe('implementation');
    expect(restored!.phase).toBe('implementation');
    expect(restored!.authorizedWriteScope).toBe('workspace');
    expect(restored!.discoveredFiles).toContain('src/Header.tsx');
    expect(restored!.modifiedFiles).toContain('src/Header.tsx');
    expect(restored!.unresolvedQuestions).toHaveLength(1);

    const reparsed = parseTaskContractBlock(summaryWithState);
    expect(reparsed?.promptId).toBe('prompt-compress-1');
  });

  it('Test J: does not flag active long-running builds/tests as stalled', () => {
    const controller = new TaskExecutionController();
    const task = controller.startTask({
      promptId: 'prompt-build-1',
      objective: 'Update build script and run full verification.',
    });

    // Exhaust soft limit first so watchdog *would* trigger if no tool were active.
    for (let i = 0; i < task.researchBudget.softDiscoveryLimit + 1; i++) {
      controller.recordToolOutcome({
        toolName: READ_FILE_TOOL_NAME,
        args: { file_path: `src/mod_${i}.ts` },
        success: true,
      });
    }

    controller.recordToolStart('call-build-1', SHELL_TOOL_NAME, {
      command: 'npm run build && npm test',
    });
    expect(controller.hasActiveToolExecution()).toBe(true);
    expect(controller.evaluateProgress().kind).toBe('none');

    // Once finished, active flag clears.
    controller.recordToolOutcome({
      callId: 'call-build-1',
      toolName: SHELL_TOOL_NAME,
      args: { command: 'npm run build && npm test' },
      success: true,
      resultText: 'Build succeeded',
    });
    expect(controller.hasActiveToolExecution()).toBe(false);
    expect(task.verificationResults).toHaveLength(1);
    expect(task.verificationResults[0].passed).toBe(true);
  });

  it('isolates multiple independent tasks by promptId without leaking state', () => {
    const controller = new TaskExecutionController();
    const first = controller.startTask({
      promptId: 'task-a',
      objective: 'Explain how caching works',
    });
    const second = controller.startTask({
      promptId: 'task-b',
      objective: 'Implement Redis cache invalidation',
    });

    expect(first.intent).toBe('answer');
    expect(first.authorizedWriteScope).toBe('none');
    expect(second.intent).toBe('implementation');
    expect(second.authorizedWriteScope).toBe('workspace');
    expect(controller.getTask('task-a')?.intent).toBe('answer');
    expect(controller.getTask('task-b')?.intent).toBe('implementation');
  });
});
