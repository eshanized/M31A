import { describe, expect, it } from 'vitest';
import { ApprovalMode } from '../policy/types.js';
import {
  TaskExecutionController,
  appendTaskStatePreservation,
  classifyTaskIntent,
  extractLatestTaskStateBlockFromHistory,
  extractStructuredInvestigatorFindings,
  parseTaskContractBlock,
  type TaskExecutionEvent,
} from './taskExecutionController.js';
import {
  AGENT_TOOL_NAME,
  EDIT_TOOL_NAME,
  GLOB_TOOL_NAME,
  GREP_TOOL_NAME,
  READ_FILE_TOOL_NAME,
  READ_MANY_FILES_TOOL_NAME,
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

  it('Test E & F: counts first-time reads after glob, unseen ranges, and read_many_files as progress while flagging duplicates', () => {
    const controller = new TaskExecutionController();
    const task = controller.startTask({
      promptId: 'prompt-reads-1',
      objective: 'Update Header.tsx, Footer.tsx, and App.tsx styling.',
    });

    controller.recordToolOutcome({
      toolName: GLOB_TOOL_NAME,
      args: { pattern: 'src/*.tsx' },
      success: true,
      resultText: 'src/Header.tsx\nsrc/Footer.tsx\nsrc/App.tsx',
    });
    expect(task.discoveredFiles).toEqual([
      'src/Header.tsx',
      'src/Footer.tsx',
      'src/App.tsx',
    ]);
    expect(task.researchBudget.unproductiveDiscoveryStreak).toBe(0);

    // First-time read of an already-discovered file (with range) counts as progress.
    controller.recordToolOutcome({
      toolName: READ_FILE_TOOL_NAME,
      args: { file_path: 'src/Header.tsx', start_line: 1, end_line: 50 },
      success: true,
    });
    expect(task.researchBudget.unproductiveDiscoveryStreak).toBe(0);

    // Unseen range on the same file counts as progress.
    controller.recordToolOutcome({
      toolName: READ_FILE_TOOL_NAME,
      args: { file_path: 'src/Header.tsx', start_line: 51, end_line: 100 },
      success: true,
    });
    expect(task.researchBudget.unproductiveDiscoveryStreak).toBe(0);

    // read_many_files tracks individual unread files.
    controller.recordToolOutcome({
      toolName: READ_MANY_FILES_TOOL_NAME,
      args: { include: ['src/Footer.tsx', 'src/App.tsx'] },
      success: true,
      resultText:
        '--- src/Footer.tsx ---\nexport const Footer = () => null;\n--- src/App.tsx ---\nexport const App = () => null;\n',
    });
    expect(task.researchBudget.unproductiveDiscoveryStreak).toBe(0);

    // Repeating same range and repeating same read_many_files are unproductive.
    controller.recordToolOutcome({
      toolName: READ_FILE_TOOL_NAME,
      args: { file_path: 'src/Header.tsx', start_line: 1, end_line: 50 },
      success: true,
    });
    expect(task.researchBudget.unproductiveDiscoveryStreak).toBe(1);

    controller.recordToolOutcome({
      toolName: READ_MANY_FILES_TOOL_NAME,
      args: { include: ['src/Footer.tsx', 'src/App.tsx'] },
      success: true,
      resultText: '--- src/Footer.tsx ---\n---\n--- src/App.tsx ---\n---\n',
    });
    expect(task.researchBudget.unproductiveDiscoveryStreak).toBe(2);

    // Repeating an identical search yields no new progress.
    controller.recordToolOutcome({
      toolName: GLOB_TOOL_NAME,
      args: { pattern: 'src/*.tsx' },
      success: true,
      resultText: 'src/Header.tsx\nsrc/Footer.tsx\nsrc/App.tsx',
    });
    expect(task.researchBudget.unproductiveDiscoveryStreak).toBe(3);
  });

  it('Test I: preserves readRanges, seenSearchQueries, and supports v1 backward compatibility', () => {
    const controller = new TaskExecutionController();
    controller.startTask({
      promptId: 'prompt-dedup-1',
      objective: 'Update Header.tsx styling.',
    });
    controller.recordToolOutcome({
      toolName: READ_FILE_TOOL_NAME,
      args: { file_path: 'src/Header.tsx', start_line: 1, end_line: 40 },
      success: true,
    });
    controller.recordToolOutcome({
      toolName: GREP_TOOL_NAME,
      args: { pattern: 'logo', path: 'src' },
      success: true,
      resultText: 'src/Header.tsx:3:logo',
    });

    const serialized = controller.serializeStateBlock();
    expect(serialized).toContain('"version":2');

    const restoredController = new TaskExecutionController();
    const restored = restoredController.restoreFromText(
      serialized,
      ApprovalMode.DEFAULT,
    );
    expect(restored?.readRanges['src/Header.tsx']).toEqual(['1:40']);
    expect(restored?.seenSearchQueries).toEqual(['grep_search:logo:src']);

    // Repeating previously recorded operations is detected as duplicate.
    restoredController.recordToolOutcome({
      toolName: READ_FILE_TOOL_NAME,
      args: { file_path: 'src/Header.tsx', start_line: 1, end_line: 40 },
      success: true,
    });
    expect(restored!.researchBudget.unproductiveDiscoveryStreak).toBe(1);

    restoredController.recordToolOutcome({
      toolName: GREP_TOOL_NAME,
      args: { pattern: 'logo', path: 'src' },
      success: true,
      resultText: 'src/Header.tsx:3:logo',
    });
    expect(restored!.researchBudget.unproductiveDiscoveryStreak).toBe(2);

    // Version 1 block without readRanges/seenSearchQueries still restores cleanly.
    const v1Block = `<task_execution_state>{"version":1,"taskId":"t1","promptId":"p1","objective":"Check app","intent":"research","phase":"research","authorizedWriteScope":"none","readRanges":"bad","seenSearchQueries":[123]}</task_execution_state>`;
    const parsedV1 = parseTaskContractBlock(v1Block);
    expect(parsedV1?.readRanges).toEqual({});
    expect(parsedV1?.seenSearchQueries).toEqual([]);

    // Completely malformed JSON returns undefined.
    expect(
      parseTaskContractBlock(
        '<task_execution_state>{bad</task_execution_state>',
      ),
    ).toBeUndefined();
  });

  it('Test J (investigator): grants bounded extensions only from validated structured reports', () => {
    const controller = new TaskExecutionController();
    const task = controller.startTask({
      promptId: 'prompt-inv-1',
      objective: 'Update the website logo source.',
    });
    const baseSoft = task.researchBudget.softDiscoveryLimit;

    // Arbitrary natural-language prose does NOT trigger an extension.
    expect(
      extractStructuredInvestigatorFindings(
        'I have an unresolved question: which logo?',
      ),
    ).toBeUndefined();
    controller.recordToolOutcome({
      toolName: AGENT_TOOL_NAME,
      args: { agent_name: 'codebase_investigator' },
      success: true,
      resultText: 'Unresolved question in plain prose.',
    });
    expect(task.researchBudget.softDiscoveryLimit).toBe(baseSoft);

    // Failed subagent output does NOT trigger an extension.
    controller.recordToolOutcome({
      toolName: AGENT_TOOL_NAME,
      args: { agent_name: 'codebase_investigator' },
      success: true,
      resultText:
        'Subagent \'codebase_investigator\' did not complete successfully.\nTermination Reason: MAX_TURNS\nPartial result:\n{"SummaryOfFindings":"partial","RelevantLocations":[],"UnresolvedQuestions":["Ignored?"]}',
    });
    expect(task.researchBudget.softDiscoveryLimit).toBe(baseSoft);

    // Valid completed structured report grants one bounded extension per distinct question.
    const validReport = `Subagent 'codebase_investigator' completed successfully.\nTermination Reason: GOAL\nResult:\n${JSON.stringify(
      {
        SummaryOfFindings: 'Found two candidate logo SVGs.',
        ExplorationTrace: ['glob public/**/*.svg'],
        RelevantLocations: [],
        UnresolvedQuestions: ['Which SVG is the canonical dark-mode logo?'],
        ScopeNote: 'Backend excluded.',
      },
    )}`;
    controller.recordToolOutcome({
      toolName: AGENT_TOOL_NAME,
      args: { agent_name: 'codebase_investigator' },
      success: true,
      resultText: validReport,
    });
    const afterFirst = task.researchBudget.softDiscoveryLimit;
    expect(afterFirst).toBeGreaterThan(baseSoft);
    expect(task.unresolvedQuestions).toHaveLength(1);

    // Duplicate question does NOT grant another extension.
    controller.recordToolOutcome({
      toolName: AGENT_TOOL_NAME,
      args: { agent_name: 'codebase_investigator' },
      success: true,
      resultText: validReport,
    });
    expect(task.researchBudget.softDiscoveryLimit).toBe(afterFirst);

    // Max extension cap is enforced.
    for (let i = 0; i < 5; i++) {
      controller.recordUnresolvedQuestion(
        `Distinct question ${i}?`,
        'Still checking.',
      );
    }
    expect(task.researchBudget.justifiedExtensions).toBe(
      task.researchBudget.maxJustifiedExtensions,
    );

    // Unresolved questions survive compression.
    const restored = new TaskExecutionController().restoreFromText(
      controller.serializeStateBlock(),
      ApprovalMode.DEFAULT,
    );
    expect(restored?.unresolvedQuestions[0]?.question).toBe(
      'Which SVG is the canonical dark-mode logo?',
    );
  });

  it('Tests K, L, M: enforces completion rules, post-mutation verification, and stale invalidation', () => {
    const controller = new TaskExecutionController();

    // Read-only intents complete directly.
    controller.startTask({ promptId: 'k-ans', objective: 'Explain X' });
    expect(controller.completeTaskIfReady('k-ans').ok).toBe(true);
    expect(controller.getTask('k-ans')?.phase).toBe('completed');

    controller.startTask({
      promptId: 'k-res',
      objective: 'Investigate auth flow',
    });
    expect(controller.completeTaskIfReady('k-res').ok).toBe(true);

    controller.startTask({
      promptId: 'k-rev',
      objective: 'Review this PR for bugs',
    });
    expect(controller.completeTaskIfReady('k-rev').ok).toBe(true);

    controller.startTask({
      promptId: 'k-plan',
      objective: 'Create an implementation plan for caching',
    });
    expect(controller.completeTaskIfReady('k-plan').ok).toBe(true);

    // Implementation cannot complete without edits or verification.
    const impl = controller.startTask({
      promptId: 'l-impl',
      objective: 'Update Header.tsx logo',
    });
    expect(controller.completeTaskIfReady('l-impl').ok).toBe(false);

    controller.recordToolOutcome(
      {
        toolName: EDIT_TOOL_NAME,
        args: { file_path: 'src/Header.tsx' },
        success: true,
      },
      'l-impl',
    );
    expect(controller.completeTaskIfReady('l-impl').ok).toBe(false);

    // Failed verification blocks completion.
    controller.recordToolOutcome(
      {
        toolName: SHELL_TOOL_NAME,
        args: { command: 'npm test' },
        success: false,
        error: '1 test failed',
      },
      'l-impl',
    );
    expect(controller.completeTaskIfReady('l-impl').ok).toBe(false);

    // Passing verification permits completion.
    controller.recordToolOutcome(
      {
        toolName: SHELL_TOOL_NAME,
        args: { command: 'npm test' },
        success: true,
      },
      'l-impl',
    );
    // Subsequent mutation invalidates stale verification evidence.
    controller.recordToolOutcome(
      {
        toolName: EDIT_TOOL_NAME,
        args: { file_path: 'src/Header.tsx' },
        success: true,
      },
      'l-impl',
    );
    expect(controller.completeTaskIfReady('l-impl').ok).toBe(false);
    expect(impl.phase).toBe('implementation');

    // Context summary exposes acceptance criteria & required verification.
    const summary = controller.formatContextSummary('l-impl');
    expect(summary).toContain('acceptance_criteria:');
    expect(summary).toContain('required_verification:');
    expect(summary).toContain(
      'verification_status: pending post-mutation verification',
    );

    // Re-running passing verification after final mutation unlocks completion.
    controller.recordToolOutcome(
      {
        toolName: SHELL_TOOL_NAME,
        args: { command: 'npm test' },
        success: true,
      },
      'l-impl',
    );
    expect(controller.completeTaskIfReady('l-impl').ok).toBe(true);
    expect(impl.phase).toBe('completed');
  });

  it('rejects fake verification, enforces required categories, invalidates on shell mutation, and tracks automation retries', () => {
    const controller = new TaskExecutionController();

    // 1. Fake verification commands cannot satisfy completion.
    const impl = controller.startTask({
      promptId: 'ev-impl',
      objective: 'Update Header.tsx, run build and test.',
    });
    expect(impl.requiredVerificationCategories).toEqual(
      expect.arrayContaining(['build', 'test']),
    );
    controller.recordToolOutcome(
      {
        toolName: EDIT_TOOL_NAME,
        args: { file_path: 'src/Header.tsx' },
        success: true,
      },
      'ev-impl',
    );
    controller.recordToolOutcome(
      {
        toolName: SHELL_TOOL_NAME,
        args: { command: 'echo test' },
        success: true,
        resultText: 'test',
      },
      'ev-impl',
    );
    controller.recordToolOutcome(
      {
        toolName: SHELL_TOOL_NAME,
        args: { command: 'echo "All tests passed"' },
        success: true,
        resultText: 'All tests passed',
      },
      'ev-impl',
    );
    expect(impl.verificationResults).toHaveLength(0);
    expect(controller.completeTaskIfReady('ev-impl').ok).toBe(false);

    // 2. Passing test alone cannot substitute for required build.
    controller.recordToolOutcome(
      {
        toolName: SHELL_TOOL_NAME,
        args: { command: 'npm test' },
        success: true,
        exitCode: 0,
      },
      'ev-impl',
    );
    expect(controller.completeTaskIfReady('ev-impl').ok).toBe(false);

    // 3. Passing build + failing test exit code (even with "passed" output) blocks completion.
    controller.recordToolOutcome(
      {
        toolName: SHELL_TOOL_NAME,
        args: { command: 'npm run build' },
        success: true,
        exitCode: 0,
      },
      'ev-impl',
    );
    controller.recordToolOutcome(
      {
        toolName: SHELL_TOOL_NAME,
        args: { command: 'npm test' },
        success: true,
        exitCode: 1,
        resultText: '1 suite passed, 1 failed',
      },
      'ev-impl',
    );
    expect(controller.completeTaskIfReady('ev-impl').ok).toBe(false);

    // 4. Both pass -> shell mutation invalidates both -> re-verify unlocks completion.
    controller.recordToolOutcome(
      {
        toolName: SHELL_TOOL_NAME,
        args: { command: 'npm test' },
        success: true,
        exitCode: 0,
      },
      'ev-impl',
    );
    expect(controller.completeTaskIfReady('ev-impl').ok).toBe(true);

    // 5. Automation: failed deploy prevents completion until retry succeeds.
    const auto = controller.startTask({
      promptId: 'ev-auto',
      objective: 'Deploy the staging release.',
    });
    expect(auto.intent).toBe('automation');
    controller.recordToolOutcome(
      {
        toolName: SHELL_TOOL_NAME,
        args: { command: 'deploy-cli staging' },
        success: false,
        exitCode: 2,
        error: 'Network timeout',
      },
      'ev-auto',
    );
    expect(controller.completeTaskIfReady('ev-auto').ok).toBe(false);

    controller.recordToolOutcome(
      {
        toolName: SHELL_TOOL_NAME,
        args: { command: 'deploy-cli staging' },
        success: true,
        exitCode: 0,
      },
      'ev-auto',
    );
    expect(controller.completeTaskIfReady('ev-auto').ok).toBe(true);
    expect(auto.phase).toBe('completed');
  });

  it('shell mutation after passing verification invalidates evidence until re-verified', () => {
    const controller = new TaskExecutionController();
    const task = controller.startTask({
      promptId: 'ev-shell-mut',
      objective: 'Update config.ts and verify tests.',
    });
    controller.recordToolOutcome(
      {
        toolName: EDIT_TOOL_NAME,
        args: { file_path: 'src/config.ts' },
        success: true,
      },
      'ev-shell-mut',
    );
    controller.recordToolOutcome(
      {
        toolName: SHELL_TOOL_NAME,
        args: { command: 'npm test' },
        success: true,
        exitCode: 0,
      },
      'ev-shell-mut',
    );
    // Permitted shell mutation invalidates prior verification.
    controller.recordToolOutcome(
      {
        toolName: SHELL_TOOL_NAME,
        args: { command: "sed -i 's/1/2/' src/config.ts" },
        success: true,
        exitCode: 0,
      },
      'ev-shell-mut',
    );
    expect(task.lastSuccessfulVerificationAtMs).toBeUndefined();
    expect(controller.completeTaskIfReady('ev-shell-mut').ok).toBe(false);

    // Re-running verification restores completion eligibility.
    controller.recordToolOutcome(
      {
        toolName: SHELL_TOOL_NAME,
        args: { command: 'npm test' },
        success: true,
        exitCode: 0,
      },
      'ev-shell-mut',
    );
    expect(controller.completeTaskIfReady('ev-shell-mut').ok).toBe(true);
  });

  it('preserves structured verification evidence and automation outcomes across v2 restore', () => {
    const original = new TaskExecutionController();
    original.startTask({
      promptId: 'ev-restore-impl',
      objective: 'Update parser and make sure build and tests pass.',
    });
    original.recordToolOutcome(
      {
        toolName: EDIT_TOOL_NAME,
        args: { file_path: 'src/parser.ts' },
        success: true,
      },
      'ev-restore-impl',
    );
    original.recordToolOutcome(
      {
        toolName: SHELL_TOOL_NAME,
        args: { command: 'npm test' },
        success: true,
        exitCode: 0,
      },
      'ev-restore-impl',
    );
    const implSnapshot = original.serializeStateBlock('ev-restore-impl');

    const restoredImpl = new TaskExecutionController();
    const restoredTask = restoredImpl.restoreFromText(
      implSnapshot,
      ApprovalMode.DEFAULT,
    );
    expect(restoredTask).toBeDefined();
    expect(restoredTask?.requiredVerificationCategories).toContain('build');
    expect(restoredTask?.requiredVerificationCategories).toContain('test');
    expect(restoredTask?.verificationResults[0]?.categories).toEqual(['test']);
    expect(restoredTask?.verificationResults[0]?.qualifiesAsVerification).toBe(
      true,
    );
    expect(restoredTask?.verificationResults[0]?.exitCode).toBe(0);
    // Still missing required build after restore.
    expect(restoredImpl.completeTaskIfReady('ev-restore-impl').ok).toBe(false);

    restoredImpl.recordToolOutcome(
      {
        toolName: SHELL_TOOL_NAME,
        args: { command: 'npm run build' },
        success: true,
        exitCode: 0,
      },
      'ev-restore-impl',
    );
    expect(restoredImpl.completeTaskIfReady('ev-restore-impl').ok).toBe(true);

    // Automation failure persists across restore until retry succeeds.
    original.startTask({
      promptId: 'ev-restore-auto',
      objective: 'Deploy the production release.',
    });
    original.recordToolOutcome(
      {
        toolName: SHELL_TOOL_NAME,
        args: { command: 'deploy-cli prod' },
        success: false,
        exitCode: 1,
        error: 'Auth expired',
      },
      'ev-restore-auto',
    );
    const autoSnapshot = original.serializeStateBlock('ev-restore-auto');

    const restoredAuto = new TaskExecutionController();
    const autoTask = restoredAuto.restoreFromText(
      autoSnapshot,
      ApprovalMode.DEFAULT,
    );
    expect(autoTask?.operationResults).toHaveLength(1);
    expect(autoTask?.operationResults[0]?.succeeded).toBe(false);
    expect(restoredAuto.completeTaskIfReady('ev-restore-auto').ok).toBe(false);

    restoredAuto.recordToolOutcome(
      {
        toolName: SHELL_TOOL_NAME,
        args: { command: 'deploy-cli prod' },
        success: true,
        exitCode: 0,
      },
      'ev-restore-auto',
    );
    expect(restoredAuto.completeTaskIfReady('ev-restore-auto').ok).toBe(true);
  });

  it('compound shell commands cannot manufacture verification evidence', () => {
    const controller = new TaskExecutionController();
    const task = controller.startTask({
      promptId: 'compound-impl',
      objective: 'Update Header.tsx, run build and test.',
    });
    controller.recordToolOutcome(
      {
        toolName: EDIT_TOOL_NAME,
        args: { file_path: 'src/Header.tsx' },
        success: true,
      },
      'compound-impl',
    );
    const skipped = [
      'echo ok || npm test',
      'true || cargo test',
      'false && npm test',
      'npm test; npm run build',
      'npm test || echo fallback',
      'npm test | grep passed',
      'npm test &',
    ];
    for (const command of skipped) {
      controller.recordToolOutcome(
        {
          toolName: SHELL_TOOL_NAME,
          args: { command },
          success: true,
          exitCode: 0,
        },
        'compound-impl',
      );
    }
    expect(task.verificationResults).toHaveLength(0);
    expect(controller.completeTaskIfReady('compound-impl').ok).toBe(false);

    // A failed test followed by a successful unrelated command does not pass.
    controller.recordToolOutcome(
      {
        toolName: SHELL_TOOL_NAME,
        args: { command: 'npm test; echo done' },
        success: true,
        exitCode: 0,
      },
      'compound-impl',
    );
    expect(task.verificationResults).toHaveLength(0);

    // Pure-&& chain: failing aggregate records failed evidence, blocks.
    controller.recordToolOutcome(
      {
        toolName: SHELL_TOOL_NAME,
        args: { command: 'npm test && npm run build' },
        success: false,
        exitCode: 1,
      },
      'compound-impl',
    );
    expect(controller.completeTaskIfReady('compound-impl').ok).toBe(false);

    // Pure-&& chain succeeding proves both ran and passed.
    controller.recordToolOutcome(
      {
        toolName: SHELL_TOOL_NAME,
        args: { command: 'npm test && npm run build' },
        success: true,
        exitCode: 0,
      },
      'compound-impl',
    );
    expect(task.verificationResults.at(-1)?.passed).toBe(true);
    expect(task.verificationResults.at(-1)?.categories).toEqual(
      expect.arrayContaining(['test', 'build']),
    );
    expect(controller.completeTaskIfReady('compound-impl').ok).toBe(true);
  });

  it('records external MCP/discovered outcomes and enforces automation completion', () => {
    const controller = new TaskExecutionController();
    const auto = controller.startTask({
      promptId: 'ext-auto',
      objective: 'Deploy the staging release.',
    });
    expect(auto.intent).toBe('automation');

    // Failed MCP external operation is recorded and blocks completion.
    controller.recordToolOutcome(
      {
        toolName: 'mcp_deploy_release',
        args: { environment: 'staging' },
        success: false,
        error: 'upstream 503',
      },
      'ext-auto',
    );
    expect(auto.operationResults.at(-1)?.succeeded).toBe(false);
    expect(auto.operationResults.at(-1)?.capability).toBe('external_mutation');
    expect(controller.completeTaskIfReady('ext-auto').ok).toBe(false);

    // A different operation succeeding does not conceal the failure.
    controller.recordToolOutcome(
      {
        toolName: 'mcp_deploy_release',
        args: { environment: 'production' },
        success: true,
      },
      'ext-auto',
    );
    expect(controller.completeTaskIfReady('ext-auto').ok).toBe(false);

    // Successful retry of the same operation resolves it, history retained.
    controller.recordToolOutcome(
      {
        toolName: 'mcp_deploy_release',
        args: { environment: 'staging' },
        success: true,
      },
      'ext-auto',
    );
    expect(auto.operationResults).toHaveLength(3);
    expect(controller.completeTaskIfReady('ext-auto').ok).toBe(true);

    // Failed discovered-tool subprocess is recorded the same way.
    const disc = controller.startTask({
      promptId: 'ext-disc',
      objective: 'Publish the package release.',
    });
    expect(disc.intent).toBe('automation');
    controller.recordToolOutcome(
      {
        toolName: 'discovered_tool_publish',
        args: { package: 'core' },
        success: false,
        error: 'exit 2',
      },
      'ext-disc',
    );
    expect(disc.operationResults.at(-1)?.succeeded).toBe(false);
    expect(controller.completeTaskIfReady('ext-disc').ok).toBe(false);
    controller.recordToolOutcome(
      {
        toolName: 'discovered_tool_publish',
        args: { package: 'core' },
        success: true,
      },
      'ext-disc',
    );
    expect(controller.completeTaskIfReady('ext-disc').ok).toBe(true);

    // Read-only external lookup failure is not a required side effect.
    const ro = controller.startTask({
      promptId: 'ext-ro-lookup',
      objective: 'Sync the release notes.',
    });
    controller.recordToolOutcome(
      {
        toolName: 'mcp_docs_search',
        args: { query: 'release' },
        success: false,
        error: 'timeout',
        toolAnnotations: { readOnlyHint: true },
      },
      'ext-ro-lookup',
    );
    expect(ro.operationResults).toHaveLength(0);
    expect(controller.completeTaskIfReady('ext-ro-lookup').ok).toBe(true);
  });

  it('pending, rejected, background, and subagent-correlated operations block automation', () => {
    const controller = new TaskExecutionController();

    // Pending external operation (recordToolStart -> no outcome yet).
    const pendingTask = controller.startTask({
      promptId: 'ext-pending',
      objective: 'Deploy the staging release.',
    });
    controller.recordToolStart('call-deploy-1', 'mcp_deploy_release', {
      environment: 'staging',
    });
    expect(pendingTask.operationResults.at(-1)?.status).toBe('pending');
    expect(controller.completeTaskIfReady('ext-pending').ok).toBe(false);
    controller.recordToolOutcome(
      {
        callId: 'call-deploy-1',
        toolName: 'mcp_deploy_release',
        args: { environment: 'staging' },
        success: true,
      },
      'ext-pending',
    );
    expect(controller.completeTaskIfReady('ext-pending').ok).toBe(true);

    // Authorization rejection can never appear successful.
    controller.startTask({
      promptId: 'ext-rejected',
      objective: 'Deploy the staging release.',
    });
    controller.recordToolOutcome(
      {
        toolName: 'mcp_deploy_release',
        args: { environment: 'staging' },
        success: true,
        status: 'rejected',
        error: 'denied by policy',
      },
      'ext-rejected',
    );
    expect(controller.completeTaskIfReady('ext-rejected').ok).toBe(false);

    // Background shell operation remains pending until a final outcome.
    controller.startTask({
      promptId: 'ext-background',
      objective: 'Deploy the staging release.',
    });
    controller.recordToolOutcome(
      {
        toolName: SHELL_TOOL_NAME,
        args: { command: 'deploy-cli staging', is_background: true },
        success: true,
        exitCode: 0,
      },
      'ext-background',
    );
    expect(controller.completeTaskIfReady('ext-background').ok).toBe(false);

    // Subagent-correlated external operation failure blocks the parent.
    controller.startTask({
      promptId: 'ext-subagent',
      objective: 'Deploy the staging release.',
    });
    controller.recordToolOutcome(
      {
        toolName: AGENT_TOOL_NAME,
        args: { agent_name: 'deploy_agent' },
        success: false,
        error: 'deploy failed',
        operationKey: 'deploy-staging',
      },
      'ext-subagent',
    );
    expect(controller.completeTaskIfReady('ext-subagent').ok).toBe(false);
    controller.recordToolOutcome(
      {
        toolName: AGENT_TOOL_NAME,
        args: { agent_name: 'deploy_agent' },
        success: true,
        operationKey: 'deploy-staging',
      },
      'ext-subagent',
    );
    expect(controller.completeTaskIfReady('ext-subagent').ok).toBe(true);
  });

  it('explicit external authorization reaches user confirmation but never Plan Mode', () => {
    const controller = new TaskExecutionController();
    controller.startTask({
      promptId: 'ext-explicit',
      objective: 'Update src/auth.ts expiry check',
    });
    // Implementation intent alone does not authorize external operations.
    expect(
      controller.checkToolAuthorization(
        'mcp_deploy_release',
        {},
        { promptId: 'ext-explicit' },
      ).allowed,
    ).toBe(false);
    // An explicit runtime grant (e.g. the scheduler is about to ask the
    // user via an ASK_USER policy decision) may proceed to that prompt.
    expect(
      controller.checkToolAuthorization(
        'mcp_deploy_release',
        {},
        {
          promptId: 'ext-explicit',
          externalOperationAuthorized: true,
        },
      ).allowed,
    ).toBe(true);

    // Plan Mode blocks external operations even with an explicit grant.
    controller.startTask({
      promptId: 'ext-explicit-plan',
      objective: 'Deploy the staging release',
      approvalMode: ApprovalMode.PLAN,
    });
    expect(
      controller.checkToolAuthorization(
        'mcp_deploy_release',
        {},
        {
          promptId: 'ext-explicit-plan',
          approvalMode: ApprovalMode.PLAN,
          externalOperationAuthorized: true,
        },
      ).allowed,
    ).toBe(false);
  });

  it('preserves external operation invariants across restore and rejects forged success', () => {
    const original = new TaskExecutionController();
    original.startTask({
      promptId: 'ext-restore',
      objective: 'Deploy the staging release.',
    });
    original.recordToolOutcome(
      {
        toolName: 'mcp_deploy_release',
        args: { environment: 'staging' },
        success: false,
        error: 'upstream 503',
      },
      'ext-restore',
    );
    const snapshot = original.serializeStateBlock('ext-restore');

    const restored = new TaskExecutionController();
    const restoredTask = restored.restoreFromText(
      snapshot,
      ApprovalMode.DEFAULT,
    );
    expect(restoredTask?.operationResults.at(-1)?.succeeded).toBe(false);
    expect(restored.completeTaskIfReady('ext-restore').ok).toBe(false);
    restored.recordToolOutcome(
      {
        toolName: 'mcp_deploy_release',
        args: { environment: 'staging' },
        success: true,
      },
      'ext-restore',
    );
    expect(restored.completeTaskIfReady('ext-restore').ok).toBe(true);

    // A tampered succeeded=true on a pending record cannot manufacture pass.
    const pendingOriginal = new TaskExecutionController();
    pendingOriginal.startTask({
      promptId: 'ext-restore-pending',
      objective: 'Deploy the staging release.',
    });
    pendingOriginal.recordToolStart('call-p-1', 'mcp_deploy_release', {
      environment: 'staging',
    });
    const tampered = pendingOriginal
      .serializeStateBlock('ext-restore-pending')
      .replace('"succeeded":false', '"succeeded":true');
    const tamperedRestored = new TaskExecutionController().restoreFromText(
      tampered,
      ApprovalMode.DEFAULT,
    );
    expect(tamperedRestored?.operationResults.at(-1)?.succeeded).toBe(false);
    expect(tamperedRestored?.operationResults.at(-1)?.status).toBe('pending');
  });
});
