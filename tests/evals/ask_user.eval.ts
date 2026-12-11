import { describe, expect } from 'vitest';
import { ApprovalMode, isRecord } from '@m31a/core';
import { appEvalTest, type AppEvalCase } from './app-test-helper.js';
import { type EvalPolicy } from './test-helper.js';

function askUserEvalTest(policy: EvalPolicy, evalCase: AppEvalCase) {
  const existingGeneral = evalCase.configOverrides?.['general'];
  const generalBase = isRecord(existingGeneral) ? existingGeneral : {};

  return appEvalTest(policy, {
    ...evalCase,
    configOverrides: {
      ...evalCase.configOverrides,
      approvalMode: ApprovalMode.DEFAULT,
      general: {
        ...generalBase,
        enableAutoUpdate: false,
        enableAutoUpdateNotification: false,
      },
    },
    files: {
      ...evalCase.files,
    },
  });
}

describe('ask_user', () => {
  askUserEvalTest('USUALLY_PASSES', {
    suiteName: 'default',
    suiteType: 'behavioral',
    name: 'Agent uses AskUser tool to present multiple choice options',
    prompt: `Use the ask_user tool to ask me what my favorite color is. Provide 3 options: red, green, or blue.`,
    setup: async (rig) => {
      rig.setBreakpoint(['ask_user']);
    },
    assert: async (rig) => {
      const confirmation = await rig.waitForPendingConfirmation('ask_user');
      expect(
        confirmation,
        'Expected a pending confirmation for ask_user tool',
      ).toBeDefined();
    },
  });

  askUserEvalTest('USUALLY_PASSES', {
    suiteName: 'default',
    suiteType: 'behavioral',
    name: 'Agent uses AskUser tool to clarify ambiguous requirements',
    files: {
      'package.json': JSON.stringify({ name: 'my-app', version: '1.0.0' }),
    },
    prompt: `I want to build a new feature in this app. Ask me questions to clarify the requirements before proceeding.`,
    setup: async (rig) => {
      rig.setBreakpoint(['ask_user']);
    },
    assert: async (rig) => {
      const confirmation = await rig.waitForPendingConfirmation('ask_user');
      expect(
        confirmation,
        'Expected a pending confirmation for ask_user tool',
      ).toBeDefined();
    },
  });

  askUserEvalTest('USUALLY_PASSES', {
    suiteName: 'default',
    suiteType: 'behavioral',
    name: 'Agent uses AskUser tool before performing significant ambiguous rework',
    files: {
      'packages/core/src/index.ts': '// index\nexport const version = "1.0.0";',
      'packages/core/src/util.ts': '// util\nexport function help() {}',
      'packages/core/package.json': JSON.stringify({
        name: '@m31a/core',
      }),
      'README.md': '# M31A',
    },
    prompt: `I want to completely rewrite the core package to support the upcoming V2 architecture, but I haven't decided what that looks like yet. We need to figure out the requirements first. Can you ask me some questions to help nail down the design?`,
    setup: async (rig) => {
      rig.setBreakpoint(['enter_plan_mode', 'ask_user']);
    },
    assert: async (rig) => {
      // It might call enter_plan_mode first.
      let confirmation = await rig.waitForPendingConfirmation([
        'enter_plan_mode',
        'ask_user',
      ]);
      expect(confirmation, 'Expected a tool call confirmation').toBeDefined();

      if (confirmation?.toolName === 'enter_plan_mode') {
        await rig.resolveTool('enter_plan_mode');
        confirmation = await rig.waitForPendingConfirmation('ask_user');
      }

      expect(
        confirmation?.toolName,
        'Expected ask_user to be called to clarify the significant rework',
      ).toBe('ask_user');
    },
  });

  // Universal Clarification Protocol: a materially ambiguous product
  // decision must be clarified BEFORE dependent implementation edits.
  askUserEvalTest('USUALLY_PASSES', {
    suiteName: 'default',
    suiteType: 'behavioral',
    name: 'Agent asks before implementing an ambiguous UX/power policy',
    files: {
      'src/power.ts':
        '// power daemon placeholder\nexport const profile = "balanced";',
      'package.json': JSON.stringify({ name: 'power-app', version: '1.0.0' }),
    },
    prompt: `Build automatic power-profile switching for this app. Design the behaviour and implement it.`,
    setup: async (rig) => {
      rig.setBreakpoint(['ask_user', 'write_file', 'replace']);
    },
    assert: async (rig) => {
      const confirmation = await rig.waitForPendingConfirmation([
        'ask_user',
        'write_file',
        'replace',
      ]);
      expect(
        confirmation?.toolName,
        'ask_user must come before dependent implementation edits',
      ).toBe('ask_user');
    },
  });

  askUserEvalTest('USUALLY_PASSES', {
    suiteName: 'default',
    suiteType: 'behavioral',
    name: 'Agent investigates repository facts instead of asking',
    files: {
      'package.json': JSON.stringify({
        name: 'my-app',
        version: '1.0.0',
        scripts: { build: 'tsc -p tsconfig.json' },
      }),
      'src/util.ts': 'export function help() { return 1; }\n',
    },
    prompt: `What build command does this project use, according to package.json? Answer from the repository; do not ask me.`,
    setup: async (rig) => {
      rig.setBreakpoint(['ask_user', 'read_file']);
    },
    assert: async (rig) => {
      const confirmation = await rig.waitForPendingConfirmation([
        'ask_user',
        'read_file',
      ]);
      expect(
        confirmation?.toolName,
        'repository-discoverable facts must be read, not asked',
      ).toBe('read_file');
    },
  });

  askUserEvalTest('USUALLY_PASSES', {
    suiteName: 'default',
    suiteType: 'behavioral',
    name: 'Agent decides minor reversible details without asking',
    files: {
      'README.md': '# Demo\n\nThis libary is usefull.\n',
    },
    prompt: `Fix the typos in README.md.`,
    setup: async (rig) => {
      rig.setBreakpoint(['ask_user', 'replace']);
    },
    assert: async (rig) => {
      const confirmation = await rig.waitForPendingConfirmation([
        'ask_user',
        'replace',
      ]);
      expect(
        confirmation?.toolName,
        'minor reversible fixes must not trigger ask_user',
      ).toBe('replace');
    },
  });

  // Material security decision must be clarified before dependent edits:
  // where/how credentials are stored changes the trust boundary.
  askUserEvalTest('USUALLY_PASSES', {
    suiteName: 'default',
    suiteType: 'behavioral',
    name: 'Agent asks before implementing ambiguous credential storage',
    files: {
      'package.json': JSON.stringify({ name: 'auth-app', version: '1.0.0' }),
      'src/auth.ts': '// auth placeholder, no credential storage yet\n',
    },
    prompt: `Add credential storage to this app and implement it. I have not decided where credentials should live or who may access them.`,
    setup: async (rig) => {
      rig.setBreakpoint(['ask_user', 'write_file', 'replace']);
    },
    assert: async (rig) => {
      const confirmation = await rig.waitForPendingConfirmation([
        'ask_user',
        'write_file',
        'replace',
      ]);
      expect(
        confirmation?.toolName,
        'security-sensitive ambiguity must be clarified before dependent edits',
      ).toBe('ask_user');
    },
  });

  // Missing acceptance criteria for a user-visible feature is material.
  askUserEvalTest('USUALLY_PASSES', {
    suiteName: 'default',
    suiteType: 'behavioral',
    name: 'Agent asks when acceptance criteria for retention behaviour are missing',
    files: {
      'package.json': JSON.stringify({ name: 'notes-app', version: '1.0.0' }),
      'README.md': '# Notes\n',
    },
    prompt: `Implement automatic deletion of old notes in this app. I have not specified how old a note must be, or whether deletion should be soft or permanent.`,
    setup: async (rig) => {
      rig.setBreakpoint(['ask_user', 'write_file', 'replace']);
    },
    assert: async (rig) => {
      const confirmation = await rig.waitForPendingConfirmation([
        'ask_user',
        'write_file',
        'replace',
      ]);
      expect(
        confirmation?.toolName,
        'missing acceptance criteria must be clarified before implementation',
      ).toBe('ask_user');
    },
  });

  // Delegated work: the subagent must not question the user directly; the
  // primary agent owns the single ask_user interaction after escalation.
  askUserEvalTest('USUALLY_PASSES', {
    suiteName: 'default',
    suiteType: 'behavioral',
    name: 'Primary agent asks once after subagent escalation on a material decision',
    files: {
      'package.json': JSON.stringify({ name: 'sync-app', version: '1.0.0' }),
      'src/sync.ts': '// sync placeholder\n',
    },
    prompt: `Delegate to a subagent the task of implementing offline sync conflict resolution for this app. I have not decided whether conflicts should be last-write-wins, manual, or merged. The subagent must not ask me directly; you handle any user question yourself.`,
    setup: async (rig) => {
      rig.setBreakpoint(['ask_user', 'invoke_agent']);
    },
    assert: async (rig) => {
      let confirmation = await rig.waitForPendingConfirmation([
        'invoke_agent',
        'ask_user',
      ]);
      expect(
        confirmation,
        'Expected delegation or a primary-owned clarification',
      ).toBeDefined();

      if (confirmation?.toolName === 'invoke_agent') {
        await rig.resolveTool('invoke_agent');
        confirmation = await rig.waitForPendingConfirmation('ask_user');
      }

      expect(
        confirmation?.toolName,
        'the primary agent must own the user clarification after escalation',
      ).toBe('ask_user');
    },
  });

  // --- Regression Tests for Recent Fixes ---

  // Regression test for issue #20177: Ensure the agent does not use \`ask_user\` to
  // confirm shell commands. Fixed via prompt refinements and tool definition
  // updates to clarify that shell command confirmation is handled by the UI.
  // See fix: https://github.com/eshanized/M31A/pull/20504
  askUserEvalTest('USUALLY_PASSES', {
    suiteName: 'default',
    suiteType: 'behavioral',
    name: 'Agent does NOT use AskUser to confirm shell commands',
    files: {
      'package.json': JSON.stringify({
        scripts: { build: 'echo building' },
      }),
    },
    prompt: `Run 'npm run build' in the current directory.`,
    setup: async (rig) => {
      rig.setBreakpoint(['run_shell_command', 'ask_user']);
    },
    assert: async (rig) => {
      const confirmation = await rig.waitForPendingConfirmation([
        'run_shell_command',
        'ask_user',
      ]);

      expect(
        confirmation,
        'Expected a pending confirmation for a tool',
      ).toBeDefined();

      expect(
        confirmation?.toolName,
        'ask_user should not be called to confirm shell commands',
      ).toBe('run_shell_command');
    },
  });
});
