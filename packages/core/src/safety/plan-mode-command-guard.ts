import {
  SafetyCheckDecision,
  type SafetyCheckInput,
  type SafetyCheckResult,
} from './protocol.js';
import type { InProcessChecker } from './built-in.js';
import { isRecord } from '../utils/markdownUtils.js';

/**
 * Cline-style plan-mode command guard.
 *
 * Plan mode permits read-only investigation; this checker is a hard backstop
 * that rejects commands which can mutate the workspace or execute arbitrary
 * code, even if a policy rule would otherwise allow them. It deliberately
 * uses an allow-by-default / deny-on-risk shape rather than trying to parse
 * the shell: anything containing command separators, redirections, command
 * substitution, or a known mutating/invoking binary is denied.
 */

const MUTATING_COMMANDS = new Set([
  'rm',
  'rmdir',
  'mv',
  'cp',
  'install',
  'mkdir',
  'touch',
  'truncate',
  'chmod',
  'chown',
  'chgrp',
  'ln',
  'dd',
  'tee',
  'shred',
  'sed',
  'awk',
  'perl',
  'python',
  'python3',
  'node',
  'bash',
  'sh',
  'zsh',
  'fish',
  'eval',
  'exec',
  'xargs',
  'sudo',
  'su',
  'doas',
  'git',
  'npm',
  'npx',
  'yarn',
  'pnpm',
  'pip',
  'pip3',
  'apt',
  'apt-get',
  'brew',
  'dnf',
  'yum',
  'pacman',
  'cargo',
  'go',
  'make',
  'docker',
  'podman',
  'systemctl',
  'service',
  'kill',
  'killall',
  'pkill',
  'curl',
  'wget',
  'ssh',
  'scp',
  'rsync',
  'crontab',
  'at',
]);

const SAFE_GIT_SUBCOMMANDS = new Set([
  'status',
  'diff',
  'log',
  'show',
  'remote',
  'rev-parse',
  'ls-files',
  'grep',
  'blame',
  'describe',
]);

const SAFE_PACKAGE_SUBCOMMANDS = new Set([
  'test',
  'list',
  'ls',
  'view',
  'info',
  'why',
  'explain',
  'help',
  'version',
  '--version',
  '-v',
]);

const SHELL_RISK_PATTERN = /[;&|<>$\n\r`]|\$\(/;

function firstToken(command: string): string {
  const trimmed = command.trim();
  if (!trimmed) return '';
  // Skip leading environment assignments (FOO=bar command ...).
  const parts = trimmed.split(/\s+/);
  const index = parts.findIndex(
    (part) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(part),
  );
  return (index === -1 ? parts[0] : parts[index]) ?? '';
}

function baseName(token: string): string {
  const normalized = token.replace(/\\/g, '/');
  return normalized.slice(normalized.lastIndexOf('/') + 1);
}

function isRiskyCommand(command: string): string | undefined {
  if (!command.trim()) return undefined;
  if (SHELL_RISK_PATTERN.test(command)) {
    return 'uses shell separators, redirections, or command substitution';
  }

  const token = firstToken(command);
  const base = baseName(token);
  if (!MUTATING_COMMANDS.has(base)) return undefined;

  const rest = command.trim().slice(token.length).trim();
  const subcommand = rest.split(/\s+/)[0] ?? '';

  if (base === 'git' && SAFE_GIT_SUBCOMMANDS.has(subcommand)) return undefined;
  if (
    ['npm', 'npx', 'yarn', 'pnpm', 'cargo', 'go', 'make'].includes(base) &&
    SAFE_PACKAGE_SUBCOMMANDS.has(subcommand)
  ) {
    return undefined;
  }
  return `command '${base}' can modify the workspace or execute arbitrary code`;
}

function collectCommands(args: unknown): string[] {
  if (typeof args === 'string') return [args];
  if (!isRecord(args)) return [];
  const result: string[] = [];
  for (const key of ['command', 'commands']) {
    const value = args[key];
    if (typeof value === 'string') result.push(value);
    else if (Array.isArray(value)) {
      for (const item of value) if (typeof item === 'string') result.push(item);
    }
  }
  return result;
}

export class PlanModeCommandGuard implements InProcessChecker {
  async check(input: SafetyCheckInput): Promise<SafetyCheckResult> {
    const commands = collectCommands(input.toolCall.args);
    for (const command of commands) {
      const reason = isRiskyCommand(command);
      if (reason) {
        return { decision: SafetyCheckDecision.DENY, reason };
      }
    }
    return { decision: SafetyCheckDecision.ALLOW };
  }
}
