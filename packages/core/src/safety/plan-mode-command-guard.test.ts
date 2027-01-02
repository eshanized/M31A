import { describe, it, expect } from 'vitest';
import { PlanModeCommandGuard } from './plan-mode-command-guard.js';
import { SafetyCheckDecision, type SafetyCheckInput } from './protocol.js';

function input(command: string | string[]): SafetyCheckInput {
  return {
    protocolVersion: '1.0.0',
    toolCall: {
      name: 'run_shell_command',
      args: Array.isArray(command) ? { commands: command } : { command },
    },
    context: { environment: { cwd: '/repo', workspaces: ['/repo'] } },
  };
}

const guard = new PlanModeCommandGuard();

describe('PlanModeCommandGuard', () => {
  it.each(['ls -la', 'pwd', 'git status', 'git diff --stat', 'npm test'])(
    'allows read-only command: %s',
    async (command) => {
      const result = await guard.check(input(command));
      expect(result.decision).toBe(SafetyCheckDecision.ALLOW);
    },
  );

  it.each([
    'rm -rf dist',
    'mv a b',
    'git commit -m "wip"',
    'npm install',
    "python -c \"open('x','w')\"",
    'node -e "process.exit(1)"',
    'ls && rm -rf dist',
    'cat a > b',
    'curl -o file https://example.com',
  ])('denies mutating command: %s', async (command) => {
    const result = await guard.check(input(command));
    expect(result.decision).toBe(SafetyCheckDecision.DENY);
    expect(result.reason).toBeTruthy();
  });

  it('checks every command in a batch', async () => {
    const result = await guard.check(input(['git status', 'rm -rf dist']));
    expect(result.decision).toBe(SafetyCheckDecision.DENY);
  });

  it.each([
    'env rm -rf dist',
    'nice -n 10 bash -c id',
    'timeout 5s python3 -c "print(1)"',
    'nohup node script.js',
    'find . -delete',
    'find src -name "*.ts" -exec rm {} +',
  ])('denies wrapper/find bypass attempt: %s', async (command) => {
    const result = await guard.check(input(command));
    expect(result.decision).toBe(SafetyCheckDecision.DENY);
  });

  it('denies execute codemode tool calls with code args in Plan mode', async () => {
    const result = await guard.check({
      protocolVersion: '1.0.0',
      toolCall: {
        name: 'execute',
        args: { code: 'return 1;' },
      },
      context: { environment: { cwd: '/repo', workspaces: ['/repo'] } },
    });
    expect(result.decision).toBe(SafetyCheckDecision.DENY);
    expect(result.reason).toContain('execute');
  });
});
