import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { Scheduler } from './scheduler.js';
import { CoreToolCallStatus, ROOT_SCHEDULER_ID } from './types.js';
import {
  ApprovalMode,
  PolicyDecision,
  type PolicyRule,
} from '../policy/types.js';
import { PolicyEngine } from '../policy/policy-engine.js';
import { MessageBus } from '../confirmation-bus/message-bus.js';
import {
  MessageBusType,
  type ToolCallsUpdateMessage,
} from '../confirmation-bus/types.js';
import { ToolRegistry } from '../tools/tool-registry.js';
import { ActivateSkillTool } from '../tools/activate-skill.js';
import { ACTIVATE_SKILL_TOOL_NAME } from '../tools/tool-names.js';
import type { SkillManager } from '../skills/skillManager.js';
import type { WorkspaceContext } from '../utils/workspaceContext.js';
import { makeFakeConfig } from '../test-utils/config.js';
import type { Config } from '../config/config.js';
import { ToolConfirmationOutcome } from '../tools/tools.js';

describe('Scheduler Multi-Skill Integration', () => {
  let tempRoot: string;
  let workspaceDir: string;
  let skillADir: string;
  let skillBDir: string;
  let skillCDir: string;
  let skillManager: SkillManager;
  let workspaceContext: WorkspaceContext;
  let messageBus: MessageBus;
  let policyEngine: PolicyEngine;
  let toolRegistry: ToolRegistry;
  let mockConfig: Config;

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), 'scheduler-skills-test-'),
    );
    workspaceDir = path.join(tempRoot, 'workspace');
    skillADir = path.join(tempRoot, 'skills', 'code-reviewer');
    skillBDir = path.join(tempRoot, 'skills', 'docs-writer');
    skillCDir = path.join(tempRoot, 'skills', 'ci');

    await Promise.all([
      fs.mkdir(workspaceDir, { recursive: true }),
      fs.mkdir(skillADir, { recursive: true }),
      fs.mkdir(skillBDir, { recursive: true }),
      fs.mkdir(skillCDir, { recursive: true }),
    ]);

    await Promise.all([
      fs.writeFile(
        path.join(skillADir, 'SKILL.md'),
        '---\nname: code-reviewer\ndescription: Reviews code\n---\nCheck security and correctness.',
      ),
      fs.writeFile(
        path.join(skillBDir, 'SKILL.md'),
        '---\nname: docs-writer\ndescription: Writes docs\n---\nUpdate README and API docs.',
      ),
      fs.writeFile(
        path.join(skillCDir, 'SKILL.md'),
        '---\nname: ci\ndescription: Verifies CI\n---\nCheck workflow configuration.',
      ),
    ]);

    mockConfig = makeFakeConfig({
      targetDir: workspaceDir,
      cwd: workspaceDir,
      interactive: true,
      trustedFolder: true,
      skillsSupport: true,
      enableHooks: false,
      usageStatisticsEnabled: false,
      approvalMode: ApprovalMode.DEFAULT,
    });
    skillManager = mockConfig.getSkillManager();
    skillManager.addSkills([
      {
        name: 'code-reviewer',
        description: 'Reviews code',
        location: path.join(skillADir, 'SKILL.md'),
        body: 'Check security and correctness.',
        isBuiltin: true,
      },
      {
        name: 'docs-writer',
        description: 'Writes docs',
        location: path.join(skillBDir, 'SKILL.md'),
        body: 'Update README and API docs.',
        isBuiltin: true,
      },
      {
        name: 'ci',
        description: 'Verifies CI',
        location: path.join(skillCDir, 'SKILL.md'),
        body: 'Check workflow configuration.',
        isBuiltin: false,
      },
    ]);

    workspaceContext = mockConfig.getWorkspaceContext();

    const rules: PolicyRule[] = [
      {
        toolName: ACTIVATE_SKILL_TOOL_NAME,
        decision: PolicyDecision.ASK_USER,
        priority: 10,
      },
    ];
    policyEngine = new PolicyEngine({
      rules,
      approvalMode: ApprovalMode.DEFAULT,
    });
    messageBus = new MessageBus(policyEngine, false, true);

    vi.spyOn(mockConfig, 'getPolicyEngine').mockReturnValue(policyEngine);
    vi.spyOn(mockConfig, 'getMessageBus').mockReturnValue(messageBus);

    toolRegistry = new ToolRegistry(mockConfig, messageBus);
    toolRegistry.registerTool(new ActivateSkillTool(mockConfig, messageBus));
    vi.spyOn(mockConfig, 'getToolRegistry').mockReturnValue(toolRegistry);
    Object.assign(mockConfig, {
      toolRegistry,
      messageBus,
    });
  });

  afterEach(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('executes multiple activate_skill calls in one batch with independent results and combined active state', async () => {
    const scheduler = new Scheduler({
      context: mockConfig,
      messageBus,
      getPreferredEditor: () => undefined,
      schedulerId: ROOT_SCHEDULER_ID,
    });

    const controller = new AbortController();

    // Auto-confirm any non-built-in skill awaiting approval via MessageBus
    const seenConfirmations: string[] = [];
    const onUpdate = (msg: ToolCallsUpdateMessage) => {
      for (const tc of msg.toolCalls) {
        if (
          tc.status === CoreToolCallStatus.AwaitingApproval &&
          tc.correlationId &&
          !seenConfirmations.includes(tc.correlationId)
        ) {
          seenConfirmations.push(tc.correlationId);
          queueMicrotask(() => {
            void messageBus.publish({
              type: MessageBusType.TOOL_CONFIRMATION_RESPONSE,
              correlationId: tc.correlationId!,
              confirmed: true,
              outcome: ToolConfirmationOutcome.ProceedOnce,
            });
          });
        }
      }
    };
    messageBus.subscribe(MessageBusType.TOOL_CALLS_UPDATE, onUpdate);

    try {
      const results = await scheduler.schedule(
        [
          {
            callId: 'call-1',
            name: ACTIVATE_SKILL_TOOL_NAME,
            args: { name: 'code-reviewer' },
            isClientInitiated: false,
            prompt_id: 'p1',
          },
          {
            callId: 'call-2',
            name: ACTIVATE_SKILL_TOOL_NAME,
            args: { name: 'docs-writer' },
            isClientInitiated: false,
            prompt_id: 'p1',
          },
          {
            callId: 'call-3',
            name: ACTIVATE_SKILL_TOOL_NAME,
            args: { name: 'ci' },
            isClientInitiated: false,
            prompt_id: 'p1',
          },
        ],
        controller.signal,
      );

      expect(results).toHaveLength(3);
      expect(
        results.every((r) => r.status === CoreToolCallStatus.Success),
      ).toBe(true);

      // Only the non-built-in skill ('ci') should have required confirmation
      expect(seenConfirmations).toHaveLength(1);

      // Each call retains its own arguments, groupId, and independent XML result
      expect(results[0].request.callId).toBe('call-1');
      expect(results[0].request.groupId).toBe('call-1');
      expect(JSON.stringify(results[0].response.responseParts)).toContain(
        'Check security and correctness.',
      );
      expect(JSON.stringify(results[0].response.responseParts)).not.toContain(
        'Update README and API docs.',
      );

      expect(results[1].request.callId).toBe('call-2');
      expect(results[1].request.groupId).toBe('call-1');
      expect(JSON.stringify(results[1].response.responseParts)).toContain(
        'Update README and API docs.',
      );

      expect(results[2].request.callId).toBe('call-3');
      expect(results[2].request.groupId).toBe('call-1');
      expect(JSON.stringify(results[2].response.responseParts)).toContain(
        'Check workflow configuration.',
      );

      // All three skills remain active together in SkillManager and WorkspaceContext
      expect(skillManager.getActiveSkillNames()).toEqual([
        'ci',
        'code-reviewer',
        'docs-writer',
      ]);
      const dirs = workspaceContext.getDirectories();
      expect(dirs).toContain(await fs.realpath(skillADir));
      expect(dirs).toContain(await fs.realpath(skillBDir));
      expect(dirs).toContain(await fs.realpath(skillCDir));
    } finally {
      messageBus.unsubscribe(MessageBusType.TOOL_CALLS_UPDATE, onUpdate);
      scheduler.dispose();
    }
  });

  it('keeps independent confirmation/cancellation per activate_skill call when one non-builtin skill is declined', async () => {
    skillManager.addSkills([
      {
        name: 'custom-a',
        description: 'Custom A',
        location: path.join(skillADir, 'SKILL.md'),
        body: 'Custom A instructions',
        isBuiltin: false,
      },
      {
        name: 'custom-b',
        description: 'Custom B',
        location: path.join(skillBDir, 'SKILL.md'),
        body: 'Custom B instructions',
        isBuiltin: false,
      },
    ]);
    toolRegistry.unregisterTool(ACTIVATE_SKILL_TOOL_NAME);
    toolRegistry.registerTool(new ActivateSkillTool(mockConfig, messageBus));

    const scheduler = new Scheduler({
      context: mockConfig,
      messageBus,
      getPreferredEditor: () => undefined,
      schedulerId: ROOT_SCHEDULER_ID,
    });

    const controller = new AbortController();
    const handledCorrelations = new Set<string>();

    const onUpdate = (msg: ToolCallsUpdateMessage) => {
      for (const tc of msg.toolCalls) {
        if (
          tc.status === CoreToolCallStatus.AwaitingApproval &&
          tc.correlationId &&
          !handledCorrelations.has(tc.correlationId)
        ) {
          handledCorrelations.add(tc.correlationId);
          const skillName = tc.request.args['name'];
          const approve = skillName === 'custom-a';
          queueMicrotask(() => {
            void messageBus.publish({
              type: MessageBusType.TOOL_CONFIRMATION_RESPONSE,
              correlationId: tc.correlationId!,
              confirmed: approve,
              outcome: approve
                ? ToolConfirmationOutcome.ProceedOnce
                : ToolConfirmationOutcome.Cancel,
            });
          });
        }
      }
    };
    messageBus.subscribe(MessageBusType.TOOL_CALLS_UPDATE, onUpdate);

    try {
      const results = await scheduler.schedule(
        [
          {
            callId: 'call-a',
            name: ACTIVATE_SKILL_TOOL_NAME,
            args: { name: 'custom-a' },
            isClientInitiated: false,
            prompt_id: 'p2',
          },
          {
            callId: 'call-b',
            name: ACTIVATE_SKILL_TOOL_NAME,
            args: { name: 'custom-b' },
            isClientInitiated: false,
            prompt_id: 'p2',
          },
        ],
        controller.signal,
      );

      expect(results).toHaveLength(2);
      const resA = results.find((r) => r.request.callId === 'call-a');
      const resB = results.find((r) => r.request.callId === 'call-b');
      expect(resA?.status).toBe(CoreToolCallStatus.Success);
      expect(resB?.status).toBe(CoreToolCallStatus.Cancelled);
      expect(skillManager.isSkillActive('custom-a')).toBe(true);
      expect(skillManager.isSkillActive('custom-b')).toBe(false);
    } finally {
      messageBus.unsubscribe(MessageBusType.TOOL_CALLS_UPDATE, onUpdate);
      scheduler.dispose();
    }
  });
});
