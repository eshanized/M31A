/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { describe, expect, it } from 'vitest';
import { ApprovalMode } from '../policy/types.js';
import { EDIT_TOOL_NAME, VERIFY_TOOL_NAME } from '../tools/tool-names.js';
import {
  TaskExecutionController,
  type TaskExecutionEvent,
} from './taskExecutionController.js';

describe('TaskExecutionController verification engine integration', () => {
  it('rejects late-arriving verification from an earlier mutationEpoch', () => {
    const controller = new TaskExecutionController();
    const events: TaskExecutionEvent[] = [];
    controller.onEvent((e) => events.push(e));

    const task = controller.startTask({
      promptId: 'p1',
      objective: 'Fix bug in math.ts and run tests',
      approvalMode: ApprovalMode.AUTO_EDIT,
    });
    expect(task.mutationEpoch).toBe(0);

    // Mutation advances epoch to 1.
    controller.recordToolOutcome(
      {
        toolName: EDIT_TOOL_NAME,
        args: { file_path: 'src/math.ts' },
        success: true,
      },
      'p1',
    );
    expect(controller.getTask('p1')?.mutationEpoch).toBe(1);

    // Late verification result captured at epoch 0 arrives AFTER the edit.
    controller.recordToolOutcome(
      {
        toolName: VERIFY_TOOL_NAME,
        success: true,
        exitCode: 0,
        verificationCommand: 'npm test',
        verificationCategories: ['test'],
        verificationScope: 'full',
        verificationMutationEpoch: 0,
      },
      'p1',
    );

    const completion = controller.completeTaskIfReady('p1', 'Done');
    expect(completion.ok).toBe(false);
    expect(completion.reason).toContain(
      'Missing required post-mutation verification',
    );
    expect(controller.formatContextSummary('p1')).toContain(
      'pending post-mutation verification',
    );

    const outcomeEvent = events.find((e) => e.type === 'verification_outcome');
    expect(outcomeEvent).toMatchObject({
      type: 'verification_outcome',
      scope: 'full',
      mutationEpoch: 0,
      categories: ['test'],
      passed: true,
    });
  });

  it('prevents targeted verification from silently satisfying full completion gating', () => {
    const controller = new TaskExecutionController();
    controller.startTask({
      promptId: 'p2',
      objective: 'Update helper and run tests',
      approvalMode: ApprovalMode.AUTO_EDIT,
    });

    controller.recordToolOutcome(
      {
        toolName: EDIT_TOOL_NAME,
        args: { file_path: 'src/helper.ts' },
        success: true,
      },
      'p2',
    );

    controller.recordToolOutcome(
      {
        toolName: VERIFY_TOOL_NAME,
        success: true,
        exitCode: 0,
        verificationCommand: 'npx vitest run src/helper.test.ts',
        verificationCategories: ['test'],
        verificationScope: 'targeted',
        verificationMutationEpoch: 1,
      },
      'p2',
    );

    const blocked = controller.completeTaskIfReady('p2', 'Done');
    expect(blocked.ok).toBe(false);
    expect(blocked.reason).toContain('targeted verification');
    expect(controller.formatContextSummary('p2')).toContain('targeted only');

    // Full pass at the same epoch satisfies gating.
    controller.recordToolOutcome(
      {
        toolName: VERIFY_TOOL_NAME,
        success: true,
        exitCode: 0,
        verificationCommand: 'npm test',
        verificationCategories: ['test'],
        verificationScope: 'full',
        verificationMutationEpoch: 1,
      },
      'p2',
    );
    expect(controller.completeTaskIfReady('p2', 'Done').ok).toBe(true);
    expect(controller.formatContextSummary('p2')).toContain('passed (current)');
  });

  it('reports failed (not passed) in formatContextSummary when a later check fails', () => {
    const controller = new TaskExecutionController();
    controller.startTask({
      promptId: 'p3',
      objective: 'Build and test changes',
      approvalMode: ApprovalMode.AUTO_EDIT,
      requiredVerificationCategories: ['build', 'test'],
    });

    controller.recordToolOutcome(
      {
        toolName: EDIT_TOOL_NAME,
        args: { file_path: 'src/a.ts' },
        success: true,
      },
      'p3',
    );
    controller.recordToolOutcome(
      {
        toolName: VERIFY_TOOL_NAME,
        success: true,
        exitCode: 0,
        verificationCommand: 'npm run build',
        verificationCategories: ['build'],
        verificationScope: 'full',
        verificationMutationEpoch: 1,
      },
      'p3',
    );
    controller.recordToolOutcome(
      {
        toolName: VERIFY_TOOL_NAME,
        success: false,
        exitCode: 1,
        verificationCommand: 'npm test',
        verificationCategories: ['test'],
        verificationScope: 'full',
        verificationMutationEpoch: 1,
        verificationFailureCount: 2,
        verificationFailureFingerprint: 'deadbeef01234567',
      },
      'p3',
    );

    const summary = controller.formatContextSummary('p3');
    expect(summary).toContain('verification_status: failed (test)');
    expect(summary).not.toContain('passed (current)');
  });

  it('round-trips mutationEpoch, scope, and failureFingerprint through serialization', () => {
    const original = new TaskExecutionController();
    original.startTask({
      promptId: 'p4',
      objective: 'Update code and run tests',
      approvalMode: ApprovalMode.AUTO_EDIT,
    });
    original.recordToolOutcome(
      {
        toolName: EDIT_TOOL_NAME,
        args: { file_path: 'src/x.ts' },
        success: true,
      },
      'p4',
    );
    original.recordToolOutcome(
      {
        toolName: VERIFY_TOOL_NAME,
        success: false,
        exitCode: 1,
        verificationCommand: 'npm test',
        verificationCategories: ['test'],
        verificationScope: 'targeted',
        verificationMutationEpoch: 1,
        verificationFailureCount: 1,
        verificationFailureFingerprint: '0123456789abcdef',
      },
      'p4',
    );

    const serialized = original.serializeStateBlock('p4');
    const restored = new TaskExecutionController();
    const task = restored.restoreFromText(serialized, ApprovalMode.AUTO_EDIT);
    expect(task?.mutationEpoch).toBe(1);
    expect(task?.verificationResults[0]).toMatchObject({
      scope: 'targeted',
      mutationEpoch: 1,
      failureCount: 1,
      failureFingerprint: '0123456789abcdef',
    });
  });
});
