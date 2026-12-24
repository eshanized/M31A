/**
 * Capability-aware tool classification, fail-closed read-only shell analysis,
 * and structured verification-command analysis for TaskExecutionController.
 *
 * Reuses M31A's existing tree-sitter shell parser (`parseCommandDetails`,
 * `hasRedirection`, `detectCommandSubstitution`, `stripShellWrapper`).
 * Fails closed whenever a command's side effects or verification validity
 * cannot be established reliably.
 */
import * as path from 'node:path';
import { Kind } from '../tools/tools.js';
import {
  EDIT_TOOL_NAMES,
  KILL_BACKGROUND_PROCESS_TOOL_NAME,
  SHELL_TOOL_NAME,
  TRACKER_ADD_DEPENDENCY_TOOL_NAME,
  TRACKER_CREATE_TASK_TOOL_NAME,
  TRACKER_GET_TASK_TOOL_NAME,
  TRACKER_LIST_TASKS_TOOL_NAME,
  TRACKER_UPDATE_TASK_TOOL_NAME,
  TRACKER_VISUALIZE_TOOL_NAME,
} from '../tools/tool-names.js';
import { isMcpToolName } from '../tools/mcp-tool.js';
import {
  REDIRECTION_NAMES,
  detectCommandSubstitution,
  hasRedirection,
  parseCommandDetails,
} from '../utils/shell-utils.js';

export type ToolCapability =
  | 'read_only'
  | 'tracker_state'
  | 'workspace_mutation'
  | 'external_mutation'
  | 'shell_execution';

export type VerificationCategory =
  'test' | 'build' | 'typecheck' | 'lint' | 'check';

export interface ShellCommandSegment {
  executable: string;
  args: string[];
  raw: string;
}

export interface ShellAuthorizationResult {
  allowed: boolean;
  reason?: string;
  segments: ShellCommandSegment[];
}

export interface VerificationAnalysisResult {
  qualifiesAsVerification: boolean;
  categories: VerificationCategory[];
  executable?: string;
  args?: string[];
  reason?: string;
}

const TRACKER_TOOL_NAMES: ReadonlySet<string> = new Set([
  TRACKER_CREATE_TASK_TOOL_NAME,
  TRACKER_UPDATE_TASK_TOOL_NAME,
  TRACKER_ADD_DEPENDENCY_TOOL_NAME,
  TRACKER_GET_TASK_TOOL_NAME,
  TRACKER_LIST_TASKS_TOOL_NAME,
  TRACKER_VISUALIZE_TOOL_NAME,
]);

/**
 * Simple observational commands guaranteed not to modify workspace state when
 * invoked without redirection, command substitution, or mutating flags.
 */
const READ_ONLY_SIMPLE_EXECUTABLES: ReadonlySet<string> = new Set([
  'cat',
  'head',
  'tail',
  'wc',
  'grep',
  'rg',
  'egrep',
  'fgrep',
  'ls',
  'stat',
  'file',
  'which',
  'type',
  'pwd',
  'echo',
  'printf',
  'readlink',
  'realpath',
  'basename',
  'dirname',
  'diff',
  'cmp',
  'comm',
  'uniq',
  'cut',
  'tr',
  'jq',
  'tree',
  'du',
  'df',
  'uname',
  'whoami',
  'id',
  'printenv',
  'date',
  'true',
  'false',
  'test',
  '[',
]);

const READ_ONLY_GIT_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'status',
  'diff',
  'log',
  'show',
  'rev-parse',
  'ls-files',
  'ls-tree',
  'blame',
  'shortlog',
  'describe',
  'grep',
  'cat-file',
  'name-rev',
  'merge-base',
]);

const GIT_MUTATING_GLOBAL_FLAGS: ReadonlySet<string> = new Set([
  '-c',
  '--config-env',
  '--exec-path',
  '--output',
  '--ext-diff',
]);

const FIND_MUTATING_FLAGS: ReadonlySet<string> = new Set([
  '-exec',
  '-execdir',
  '-ok',
  '-okdir',
  '-delete',
  '-fprint',
  '-fprint0',
  '-fprintf',
  '-fls',
]);

const GIT_BRANCH_MUTATING_FLAGS: ReadonlySet<string> = new Set([
  '-d',
  '-D',
  '-m',
  '-M',
  '-c',
  '-C',
  '--delete',
  '--move',
  '--copy',
  '--create',
  '--set-upstream-to',
  '--unset-upstream',
  '--edit-description',
]);

const GIT_TAG_MUTATING_FLAGS: ReadonlySet<string> = new Set([
  '-d',
  '--delete',
  '-a',
  '-s',
  '-u',
  '-f',
  '--force',
  '-m',
  '-F',
]);

const OPAQUE_OR_INTERPRETER_EXECUTABLES: ReadonlySet<string> = new Set([
  'sh',
  'bash',
  'zsh',
  'dash',
  'fish',
  'ksh',
  'csh',
  'tcsh',
  'pwsh',
  'powershell',
  'cmd',
  'python',
  'python2',
  'python3',
  'node',
  'deno',
  'bun',
  'ruby',
  'perl',
  'php',
  'lua',
  'awk',
  'gawk',
  'sed',
  'eval',
  'exec',
  'source',
  '.',
  'xargs',
  'env',
  'rm',
  'mv',
  'cp',
  'touch',
  'mkdir',
  'rmdir',
  'chmod',
  'chown',
  'chgrp',
  'ln',
  'tee',
  'dd',
  'truncate',
  'install',
  'curl',
  'wget',
  'tar',
  'unzip',
  'zip',
  'patch',
]);

/**
 * Classifies a tool's runtime mutation capability using tool name, `Kind`,
 * and MCP annotations (failing closed for unknown/unannotated MCP tools).
 */
export function classifyToolCapability(
  toolName: string,
  toolKind?: Kind,
  toolAnnotations?: { readOnlyHint?: boolean } | null,
  isMcpTool?: boolean,
): ToolCapability {
  if (TRACKER_TOOL_NAMES.has(toolName)) {
    return 'tracker_state';
  }
  if (toolName === SHELL_TOOL_NAME) {
    return 'shell_execution';
  }
  if (toolName === KILL_BACKGROUND_PROCESS_TOOL_NAME) {
    return 'external_mutation';
  }
  if (EDIT_TOOL_NAMES.has(toolName)) {
    return 'workspace_mutation';
  }
  if (isMcpTool || isMcpToolName(toolName)) {
    return toolAnnotations?.readOnlyHint === true
      ? 'read_only'
      : 'external_mutation';
  }
  if (
    toolKind === Kind.Edit ||
    toolKind === Kind.Delete ||
    toolKind === Kind.Move
  ) {
    return 'workspace_mutation';
  }
  if (toolKind === Kind.Execute) {
    return 'external_mutation';
  }
  return 'read_only';
}

function normalizeExecutableName(raw: string): string {
  const base = path.posix.basename(raw.replaceAll('\\', '/'));
  return base.toLowerCase();
}

/**
 * Tokenizes a single simple shell segment (no redirection, substitution, or
 * nested quotes) respecting single/double quotes and backslash escapes.
 * Returns `null` on unbalanced quotes (fail closed).
 */
function tokenizeSimpleSegment(segment: string): string[] | null {
  const tokens: string[] = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  let tokenStarted = false;

  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (escaped) {
      current += ch;
      escaped = false;
      tokenStarted = true;
      continue;
    }
    if (ch === '\\' && !inSingle) {
      escaped = true;
      tokenStarted = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      tokenStarted = true;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      tokenStarted = true;
      continue;
    }
    if (!inSingle && !inDouble && (ch === ' ' || ch === '\t')) {
      if (tokenStarted) {
        tokens.push(current);
        current = '';
        tokenStarted = false;
      }
      continue;
    }
    current += ch;
    tokenStarted = true;
  }

  if (inSingle || inDouble || escaped) {
    return null;
  }
  if (tokenStarted) {
    tokens.push(current);
  }
  return tokens;
}

/**
 * Splits a shell command into segments on unquoted `&&`, `||`, `;`, `|`.
 * Returns `null` if quotes are unbalanced or newlines/subshells appear outside quotes.
 */
function splitShellSegmentsSafe(command: string): string[] | null {
  const segments: string[] = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && !inSingle) {
      escaped = true;
      current += ch;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      current += ch;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      current += ch;
      continue;
    }
    if (!inSingle && !inDouble) {
      if (ch === '\n' || ch === '\r') {
        const trimmed = current.trim();
        if (trimmed) segments.push(trimmed);
        current = '';
        continue;
      }
      if (ch === '(' || ch === ')' || ch === '{' || ch === '}' || ch === '`') {
        return null;
      }
      if (ch === ';') {
        const trimmed = current.trim();
        if (trimmed) segments.push(trimmed);
        current = '';
        continue;
      }
      if (ch === '&') {
        if (command[i + 1] === '&') {
          const trimmed = current.trim();
          if (trimmed) segments.push(trimmed);
          current = '';
          i++;
          continue;
        }
        // Background '&' or fd redirect like '&>' is rejected (fail closed).
        return null;
      }
      if (ch === '|') {
        if (command[i + 1] === '|') {
          const trimmed = current.trim();
          if (trimmed) segments.push(trimmed);
          current = '';
          i++;
          continue;
        }
        const trimmed = current.trim();
        if (trimmed) segments.push(trimmed);
        current = '';
        continue;
      }
    }
    current += ch;
  }

  if (inSingle || inDouble || escaped) {
    return null;
  }
  const trailing = current.trim();
  if (trailing) segments.push(trailing);
  return segments;
}

/**
 * Parses shell command segments using M31A's tree-sitter parser when
 * available, falling back to the strict quote-aware splitter if tree-sitter
 * has not been initialized. Returns `null` on parse errors or opaque syntax.
 */
export function parseShellSegments(
  command: string,
): ShellCommandSegment[] | null {
  const trimmed = command.trim();
  if (!trimmed) return null;

  const parsed = parseCommandDetails(trimmed);
  if (parsed && !parsed.hasError && parsed.details.length > 0) {
    const segments: ShellCommandSegment[] = [];
    for (const detail of parsed.details) {
      if (REDIRECTION_NAMES.has(detail.name)) {
        return null;
      }
      const tokens = tokenizeSimpleSegment(detail.text);
      if (!tokens || tokens.length === 0) {
        return null;
      }
      const executable = normalizeExecutableName(tokens[0]);
      if (!executable) return null;
      segments.push({
        executable,
        args: tokens.slice(1),
        raw: detail.text,
      });
    }
    return segments.length > 0 ? segments : null;
  }

  // If parser returned an explicit syntax error, fail closed.
  if (parsed?.hasError) {
    return null;
  }

  // Strict fallback when tree-sitter is unavailable (e.g. cold unit tests).
  const rawSegments = splitShellSegmentsSafe(trimmed);
  if (!rawSegments || rawSegments.length === 0) return null;

  const segments: ShellCommandSegment[] = [];
  for (const raw of rawSegments) {
    const tokens = tokenizeSimpleSegment(raw);
    if (!tokens || tokens.length === 0) return null;
    const executable = normalizeExecutableName(tokens[0]);
    if (!executable) return null;
    segments.push({
      executable,
      args: tokens.slice(1),
      raw,
    });
  }
  return segments;
}

function isReadOnlyGitInvocation(args: string[]): boolean {
  let idx = 0;
  while (idx < args.length && args[idx].startsWith('-')) {
    const flag = args[idx];
    if (
      GIT_MUTATING_GLOBAL_FLAGS.has(flag) ||
      flag.startsWith('--output=') ||
      flag.startsWith('--config-env=') ||
      flag.startsWith('-c=')
    ) {
      return false;
    }
    if (flag === '-C' || flag === '--git-dir' || flag === '--work-tree') {
      idx += 2;
      continue;
    }
    if (flag === '--no-pager' || flag === '-p' || flag === '--paginate') {
      idx++;
      continue;
    }
    // Unknown global git flag -> fail closed.
    return false;
  }

  const subcommand = args[idx];
  if (!subcommand) return false;
  const subArgs = args.slice(idx + 1);

  if (
    subArgs.some(
      (a) =>
        a === '--output' || a.startsWith('--output=') || a === '--ext-diff',
    )
  ) {
    return false;
  }

  if (READ_ONLY_GIT_SUBCOMMANDS.has(subcommand)) {
    return true;
  }
  if (subcommand === 'branch') {
    if (
      subArgs.some((a) => GIT_BRANCH_MUTATING_FLAGS.has(a)) ||
      subArgs.some((a) => !a.startsWith('-'))
    ) {
      return false;
    }
    return true;
  }
  if (subcommand === 'tag') {
    if (subArgs.some((a) => GIT_TAG_MUTATING_FLAGS.has(a))) {
      return false;
    }
    // Allow listing (`git tag`, `git tag -l`, `git tag --list`) only.
    return (
      subArgs.length === 0 || subArgs[0] === '-l' || subArgs[0] === '--list'
    );
  }
  if (subcommand === 'remote') {
    return (
      subArgs.length === 0 ||
      (subArgs.length === 1 && subArgs[0] === '-v') ||
      subArgs[0] === 'show' ||
      subArgs[0] === 'get-url'
    );
  }
  if (subcommand === 'config') {
    return subArgs.some(
      (a) =>
        a === '--get' ||
        a === '--get-all' ||
        a === '--list' ||
        a === '-l' ||
        a === '--get-regexp',
    );
  }
  return false;
}

function isReadOnlySegment(segment: ShellCommandSegment): boolean {
  const { executable, args } = segment;

  if (OPAQUE_OR_INTERPRETER_EXECUTABLES.has(executable)) {
    return false;
  }
  if (executable === 'git') {
    return isReadOnlyGitInvocation(args);
  }
  if (executable === 'find') {
    return !args.some((a) => FIND_MUTATING_FLAGS.has(a.toLowerCase()));
  }
  if (executable === 'sort') {
    return !args.some(
      (a) => a === '-o' || a === '--output' || a.startsWith('--output='),
    );
  }
  if (executable === 'env') {
    return args.length === 0;
  }
  return READ_ONLY_SIMPLE_EXECUTABLES.has(executable);
}

/**
 * Strictly validates whether a shell command is safe to execute on a read-only
 * or plan-only task. Fails closed on redirection, command substitution,
 * subshells, interpreters, opaque wrappers, and any unrecognized executable.
 */
export function analyzeReadOnlyShellCommand(
  command: string,
): ShellAuthorizationResult {
  const trimmed = command.trim();
  if (!trimmed) {
    return {
      allowed: false,
      reason: 'Empty shell command is not permitted.',
      segments: [],
    };
  }

  // Reject redirections, process substitutions, and command substitutions.
  if (hasRedirection(trimmed)) {
    return {
      allowed: false,
      reason:
        'Shell redirection or process substitution is not permitted for read-only/plan-only tasks.',
      segments: [],
    };
  }
  if (detectCommandSubstitution(trimmed)) {
    return {
      allowed: false,
      reason:
        'Shell command substitution is not permitted for read-only/plan-only tasks.',
      segments: [],
    };
  }

  const segments = parseShellSegments(trimmed);
  if (!segments || segments.length === 0) {
    return {
      allowed: false,
      reason:
        'Shell command could not be safely parsed into read-only observational commands (fail-closed).',
      segments: [],
    };
  }

  for (const segment of segments) {
    if (!isReadOnlySegment(segment)) {
      return {
        allowed: false,
        reason: `Shell command '${segment.executable}' is not permitted for read-only/plan-only tasks (only verified observational commands are allowed).`,
        segments,
      };
    }
  }

  return { allowed: true, segments };
}

function classifyScriptName(scriptName: string): VerificationCategory[] {
  const lower = scriptName.toLowerCase();
  const categories = new Set<VerificationCategory>();
  if (
    lower === 'test' ||
    lower.startsWith('test:') ||
    lower.endsWith(':test') ||
    lower === 'unit' ||
    lower === 'integration' ||
    lower === 'e2e'
  ) {
    categories.add('test');
  }
  if (lower === 'build' || lower.startsWith('build:') || lower === 'compile') {
    categories.add('build');
  }
  if (
    lower === 'typecheck' ||
    lower === 'type-check' ||
    lower === 'tsc' ||
    lower.startsWith('typecheck:')
  ) {
    categories.add('typecheck');
  }
  if (lower === 'lint' || lower.startsWith('lint:') || lower === 'eslint') {
    categories.add('lint');
  }
  if (
    lower === 'check' ||
    lower.startsWith('check:') ||
    lower === 'verify' ||
    lower === 'format:check'
  ) {
    categories.add('check');
  }
  return [...categories];
}

function classifyVerificationSegment(
  segment: ShellCommandSegment,
): VerificationCategory[] {
  const { executable, args } = segment;

  // Reject opaque wrappers / interpreters / observational commands explicitly.
  if (
    OPAQUE_OR_INTERPRETER_EXECUTABLES.has(executable) &&
    executable !== 'bun'
  ) {
    return [];
  }
  if (READ_ONLY_SIMPLE_EXECUTABLES.has(executable)) {
    return [];
  }
  // Never trust `--help` or `--version` as verification.
  if (args.some((a) => a === '--help' || a === '-h' || a === '--version')) {
    return [];
  }

  if (
    executable === 'npm' ||
    executable === 'pnpm' ||
    executable === 'yarn' ||
    executable === 'bun'
  ) {
    const first = args[0]?.toLowerCase();
    const second = args[1]?.toLowerCase();
    if (!first) return [];
    if (first === 'test' || first === 't') return ['test'];
    if (first === 'run' && second) {
      return classifyScriptName(second);
    }
    if (first === 'build' || first === 'typecheck' || first === 'lint') {
      return classifyScriptName(first);
    }
    if (first === 'check') return ['check'];
    if (first === 'exec' && second) {
      return classifyVerificationSegment({
        executable: normalizeExecutableName(second),
        args: args.slice(2),
        raw: segment.raw,
      });
    }
    return [];
  }

  if (executable === 'npx') {
    const tool = args[0] ? normalizeExecutableName(args[0]) : undefined;
    if (!tool) return [];
    return classifyVerificationSegment({
      executable: tool,
      args: args.slice(1),
      raw: segment.raw,
    });
  }

  if (
    executable === 'vitest' ||
    executable === 'jest' ||
    executable === 'pytest' ||
    executable === 'mocha' ||
    executable === 'ava' ||
    executable === 'tap'
  ) {
    return ['test'];
  }
  if (executable === 'playwright' && args[0] === 'test') {
    return ['test'];
  }
  if (executable === 'cypress' && args[0] === 'run') {
    return ['test'];
  }
  if (executable === 'tsc') {
    return args.includes('--noEmit') ? ['typecheck'] : ['build'];
  }
  if (
    executable === 'eslint' ||
    executable === 'flake8' ||
    (executable === 'ruff' && args[0] === 'check') ||
    (executable === 'biome' && args[0] === 'check')
  ) {
    return ['lint'];
  }
  if (executable === 'mypy' || executable === 'pyright') {
    return ['typecheck'];
  }
  if (executable === 'cargo') {
    if (args[0] === 'test') return ['test'];
    if (args[0] === 'build') return ['build'];
    if (args[0] === 'check') return ['check'];
    if (args[0] === 'clippy') return ['lint'];
    return [];
  }
  if (executable === 'go') {
    if (args[0] === 'test') return ['test'];
    if (args[0] === 'build') return ['build'];
    if (args[0] === 'vet') return ['lint'];
    return [];
  }
  if (executable === 'make') {
    const cats = new Set<VerificationCategory>();
    for (const arg of args) {
      if (arg.startsWith('-')) continue;
      for (const cat of classifyScriptName(arg)) {
        cats.add(cat);
      }
    }
    return [...cats];
  }

  return [];
}

/**
 * Analyzes a shell command structurally to decide whether it qualifies as real
 * verification evidence (and which `VerificationCategory` values it covers).
 *
 * Rejects:
 * - `echo test`, `echo "All tests passed"`, `printf`, `cat`, etc.
 * - Opaque wrappers (`sh -c ...`, `bash -c ...`, `python -c ...`, `eval ...`).
 * - Exit-code masking (`|| true`, `|| :`, `; true`, `; exit 0`).
 * - Redirections that hide failures or mutate targets.
 */
export function analyzeVerificationCommand(
  command: string,
): VerificationAnalysisResult {
  const trimmed = command.trim();
  if (!trimmed) {
    return {
      qualifiesAsVerification: false,
      categories: [],
      reason: 'Empty command cannot satisfy verification.',
    };
  }

  // Reject exit-code masking (`|| true`, `|| :`, `|| echo ...`).
  if (/\|\|\s*(true|:|exit\s+0|echo)\b/i.test(trimmed)) {
    return {
      qualifiesAsVerification: false,
      categories: [],
      reason: 'Command masks failure exit status.',
    };
  }

  if (hasRedirection(trimmed) || detectCommandSubstitution(trimmed)) {
    return {
      qualifiesAsVerification: false,
      categories: [],
      reason:
        'Commands with redirection or command substitution do not qualify as clean verification evidence.',
    };
  }

  const segments = parseShellSegments(trimmed);
  if (!segments || segments.length === 0) {
    return {
      qualifiesAsVerification: false,
      categories: [],
      reason: 'Command could not be parsed structurally.',
    };
  }

  // Reject trailing `; true` or `; echo` masking overall exit status.
  const lastSeg = segments[segments.length - 1];
  if (
    segments.length > 1 &&
    (lastSeg.executable === 'true' || lastSeg.executable === 'echo')
  ) {
    return {
      qualifiesAsVerification: false,
      categories: [],
      reason: 'Trailing command masks verification exit status.',
    };
  }

  const categories = new Set<VerificationCategory>();
  let primaryExecutable: string | undefined;
  let primaryArgs: string[] | undefined;

  for (const segment of segments) {
    const segCats = classifyVerificationSegment(segment);
    if (segCats.length > 0) {
      if (!primaryExecutable) {
        primaryExecutable = segment.executable;
        primaryArgs = segment.args;
      }
      for (const cat of segCats) {
        categories.add(cat);
      }
    }
  }

  if (categories.size === 0) {
    return {
      qualifiesAsVerification: false,
      categories: [],
      reason: 'Command is not a recognized verification invocation.',
    };
  }

  return {
    qualifiesAsVerification: true,
    categories: [...categories],
    executable: primaryExecutable,
    args: primaryArgs,
  };
}
