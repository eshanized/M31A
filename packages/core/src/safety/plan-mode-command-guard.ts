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
const WRAPPER_COMMANDS = new Set([
  'env',
  'nice',
  'nohup',
  'time',
  'command',
  'timeout',
]);
const FIND_MUTATING_FLAGS = new Set([
  '-delete',
  '-exec',
  '-execdir',
  '-ok',
  '-okdir',
  '-fprint',
  '-fprintf',
  '-fls',
]);

function stripWrappersAndEnv(command: string): string[] {
  const tokens = command.trim().split(/\s+/).filter(Boolean);
  let idx = 0;

  while (idx < tokens.length) {
    const tok = tokens[idx];
    if (!tok) {
      break;
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) {
      idx++;
      continue;
    }
    const base = baseName(tok);
    if (!WRAPPER_COMMANDS.has(base)) {
      break;
    }
    idx++;
    // Skip flags (and values for `-n <prio>`, `-u <var>`, `-s <sig>`, etc.)
    while (idx < tokens.length) {
      const flag = tokens[idx];
      if (!flag?.startsWith('-')) {
        break;
      }
      idx++;
      if (
        (base === 'nice' && (flag === '-n' || flag === '--adjustment')) ||
        (base === 'env' &&
          (flag === '-u' || flag === '--unset' || flag === '-C')) ||
        (base === 'timeout' &&
          (flag === '-s' || flag === '--signal' || flag === '-k'))
      ) {
        if (idx < tokens.length) idx++;
      }
    }
    // Skip `timeout` duration positional argument (e.g. `5`, `10s`, `1m`)
    const nextTok = tokens[idx];
    if (
      base === 'timeout' &&
      nextTok !== undefined &&
      /^\d+(?:\.\d+)?[smhd]?$/i.test(nextTok)
    ) {
      idx++;
    }
  }

  return tokens.slice(idx);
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

  const effectiveTokens = stripWrappersAndEnv(command);
  const token = effectiveTokens[0] ?? '';
  const base = baseName(token);

  if (base === 'find') {
    for (const arg of effectiveTokens.slice(1)) {
      if (FIND_MUTATING_FLAGS.has(arg)) {
        return `command 'find ${arg}' can modify the workspace or execute arbitrary code`;
      }
    }
    return undefined;
  }

  if (!MUTATING_COMMANDS.has(base)) return undefined;

  const subcommand = effectiveTokens[1] ?? '';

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

function hasCodeArgument(args: unknown): boolean {
  if (!isRecord(args)) return false;
  const code = args['code'];
  return typeof code === 'string' && code.trim().length > 0;
}

export class PlanModeCommandGuard implements InProcessChecker {
  async check(input: SafetyCheckInput): Promise<SafetyCheckResult> {
    const { name, args } = input.toolCall;
    if (name === 'execute' || hasCodeArgument(args)) {
      return {
        decision: SafetyCheckDecision.DENY,
        reason: `tool '${name}' executes arbitrary code and is not permitted in Plan mode`,
      };
    }

    const commands = collectCommands(args);
    for (const command of commands) {
      const reason = isRiskyCommand(command);
      if (reason) {
        return { decision: SafetyCheckDecision.DENY, reason };
      }
    }
    return { decision: SafetyCheckDecision.ALLOW };
  }
}
