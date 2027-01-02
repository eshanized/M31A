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
  ACTIVATE_SKILL_TOOL_NAME,
  AGENT_TEAM_TOOL_NAME,
  AGENT_TOOL_NAME,
  ASK_USER_TOOL_NAME,
  COMPLETE_TASK_TOOL_NAME,
  DISCOVERED_TOOL_PREFIX,
  EDIT_TOOL_NAMES,
  ENTER_PLAN_MODE_TOOL_NAME,
  EXECUTE_TOOL_NAME,
  EXIT_PLAN_MODE_TOOL_NAME,
  GET_INTERNAL_DOCS_TOOL_NAME,
  GIT_DIFF_TOOL_NAME,
  GIT_STATUS_TOOL_NAME,
  GLOB_TOOL_NAME,
  GREP_TOOL_NAME,
  IMPACT_ANALYSIS_TOOL_NAME,
  KILL_BACKGROUND_PROCESS_TOOL_NAME,
  LIST_BACKGROUND_PROCESSES_TOOL_NAME,
  LIST_MCP_RESOURCES_TOOL_NAME,
  LSP_TOOL_NAME,
  LS_TOOL_NAME,
  READ_BACKGROUND_OUTPUT_TOOL_NAME,
  READ_FILE_TOOL_NAME,
  READ_MANY_FILES_TOOL_NAME,
  READ_MCP_RESOURCE_TOOL_NAME,
  SESSION_SEARCH_TOOL_NAME,
  SHELL_TOOL_NAME,
  SUBMIT_AND_EXIT_TOOL_NAME,
  TRACKER_ADD_DEPENDENCY_TOOL_NAME,
  TRACKER_CREATE_TASK_TOOL_NAME,
  TRACKER_GET_TASK_TOOL_NAME,
  TRACKER_LIST_TASKS_TOOL_NAME,
  TRACKER_UPDATE_TASK_TOOL_NAME,
  TRACKER_VISUALIZE_TOOL_NAME,
  UPDATE_TOPIC_TOOL_NAME,
  VERIFY_TOOL_NAME,
  WEB_FETCH_TOOL_NAME,
  WRITE_TODOS_TOOL_NAME,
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

export type ShellOperator =
  'start' | ';' | '&&' | '||' | '|' | '&' | '\n' | 'opaque';

export interface ShellCommandSegment {
  executable: string;
  /** Original executable token before path stripping (used for fail-closed policy checks). */
  rawExecutable?: string;
  args: string[];
  raw: string;
  /** Operator connecting this segment to the previous one ('start' for first). */
  precedingOperator?: ShellOperator;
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
 * Built-in tools audited as genuinely read-only or pure control tools (no
 * workspace/external side effects when invoked). Registration in this set is
 * the explicit trusted declaration; unknown tools are never added implicitly.
 * `invoke_agent`/`agent_team` delegation itself performs no side effect:
 * authorization is re-enforced inside the subagent scheduler against the
 * parent task scope.
 */
const EXPLICIT_READ_ONLY_TOOL_NAMES: ReadonlySet<string> = new Set([
  READ_FILE_TOOL_NAME,
  READ_MANY_FILES_TOOL_NAME,
  GLOB_TOOL_NAME,
  GREP_TOOL_NAME,
  LS_TOOL_NAME,
  SESSION_SEARCH_TOOL_NAME,
  GIT_STATUS_TOOL_NAME,
  GIT_DIFF_TOOL_NAME,
  LIST_BACKGROUND_PROCESSES_TOOL_NAME,
  READ_BACKGROUND_OUTPUT_TOOL_NAME,
  LIST_MCP_RESOURCES_TOOL_NAME,
  READ_MCP_RESOURCE_TOOL_NAME,
  IMPACT_ANALYSIS_TOOL_NAME,
  LSP_TOOL_NAME,
  GET_INTERNAL_DOCS_TOOL_NAME,
  WEB_FETCH_TOOL_NAME,
  // Bounded, workspace-read-only sandboxed VM inspection tool.
  EXECUTE_TOOL_NAME,
  ASK_USER_TOOL_NAME,
  ACTIVATE_SKILL_TOOL_NAME,
  ENTER_PLAN_MODE_TOOL_NAME,
  EXIT_PLAN_MODE_TOOL_NAME,
  UPDATE_TOPIC_TOOL_NAME,
  COMPLETE_TASK_TOOL_NAME,
  SUBMIT_AND_EXIT_TOOL_NAME,
  AGENT_TOOL_NAME,
  AGENT_TEAM_TOOL_NAME,
  'codebase_investigator',
  'cli_help',
  'analyze_screenshot',
]);

export interface ToolCapabilityAnnotations {
  readOnlyHint?: boolean;
  trustedReadOnly?: boolean;
}

export interface ClassifyToolCapabilityOptions {
  isDiscoveredTool?: boolean;
  trustedReadOnly?: boolean;
}

/**
 * Classifies a tool's runtime mutation capability using tool name, `Kind`,
 * and MCP annotations. Fails closed: unknown/unclassified tools (including
 * `Kind.Other` and unannotated MCP/discovered tools) are treated as
 * external_mutation, never read-only. Project-discovered subprocess tools
 * are external_mutation unless a trusted explicit read-only declaration
 * (`trustedReadOnly` / annotation) establishes otherwise.
 */
export function classifyToolCapability(
  toolName: string,
  toolKind?: Kind,
  toolAnnotations?: ToolCapabilityAnnotations | null,
  isMcpTool?: boolean,
  options?: ClassifyToolCapabilityOptions,
): ToolCapability {
  if (TRACKER_TOOL_NAMES.has(toolName) || toolName === WRITE_TODOS_TOOL_NAME) {
    return 'tracker_state';
  }
  if (toolName === SHELL_TOOL_NAME || toolName === VERIFY_TOOL_NAME) {
    return 'shell_execution';
  }
  if (toolName === KILL_BACKGROUND_PROCESS_TOOL_NAME) {
    return 'external_mutation';
  }
  if (EDIT_TOOL_NAMES.has(toolName)) {
    return 'workspace_mutation';
  }
  const trustedReadOnly =
    options?.trustedReadOnly === true ||
    toolAnnotations?.trustedReadOnly === true ||
    toolAnnotations?.readOnlyHint === true;
  if (
    options?.isDiscoveredTool === true ||
    toolName.startsWith(DISCOVERED_TOOL_PREFIX) ||
    toolName === 'DiscoveredTool'
  ) {
    return trustedReadOnly ? 'read_only' : 'external_mutation';
  }
  if (isMcpTool || isMcpToolName(toolName)) {
    return toolAnnotations?.readOnlyHint === true || trustedReadOnly
      ? 'read_only'
      : 'external_mutation';
  }
  if (EXPLICIT_READ_ONLY_TOOL_NAMES.has(toolName)) {
    return 'read_only';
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
  // Explicitly declared observational kinds from trusted tool registration.
  if (
    toolKind === Kind.Read ||
    toolKind === Kind.Search ||
    toolKind === Kind.Fetch ||
    toolKind === Kind.Think ||
    toolKind === Kind.Plan
  ) {
    return 'read_only';
  }
  // Kind.Other / Kind.Agent / Kind.Communicate / unknown: fail closed.
  return 'external_mutation';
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
 * Quote-aware split preserving the shell operator preceding each segment.
 * Returns `null` on unbalanced quotes/escapes or opaque constructs
 * (subshells, braces, backticks outside quotes). Single `&` is reported as
 * the background operator instead of being silently dropped.
 */
export function splitShellSegmentsWithOperators(command: string): {
  segments: string[];
  operators: ShellOperator[];
} | null {
  const segments: string[] = [];
  const operators: ShellOperator[] = [];
  let current = '';
  let pendingOp: ShellOperator = 'start';
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  const flush = (force = false) => {
    const trimmed = current.trim();
    if (trimmed) {
      segments.push(trimmed);
      operators.push(pendingOp);
    } else if (force) {
      // Trailing operator (e.g. background `npm test &`): record an empty
      // segment so segment counts diverge from simple-command parses and
      // verification analysis fails closed.
      segments.push('');
      operators.push(pendingOp);
    }
    current = '';
  };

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
        flush();
        pendingOp = '\n';
        continue;
      }
      if (ch === '(' || ch === ')' || ch === '{' || ch === '}' || ch === '`') {
        return null;
      }
      if (ch === ';') {
        flush();
        pendingOp = ';';
        continue;
      }
      if (ch === '&') {
        if (command[i + 1] === '&') {
          flush();
          pendingOp = '&&';
          i++;
          continue;
        }
        flush();
        pendingOp = '&';
        continue;
      }
      if (ch === '|') {
        if (command[i + 1] === '|') {
          flush();
          pendingOp = '||';
          i++;
          continue;
        }
        flush();
        pendingOp = '|';
        continue;
      }
    }
    current += ch;
  }

  if (inSingle || inDouble || escaped) {
    return null;
  }
  flush(pendingOp !== 'start');
  return segments.length > 0 ? { segments, operators } : null;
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
        rawExecutable: tokens[0],
        args: tokens.slice(1),
        raw: detail.text,
        precedingOperator: 'opaque',
      });
    }
    if (segments.length > 0) {
      segments[0].precedingOperator = 'start';
      const split = splitShellSegmentsWithOperators(trimmed);
      if (split && split.segments.length === segments.length) {
        segments.forEach((seg, i) => {
          seg.precedingOperator = split.operators[i];
        });
      }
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
      rawExecutable: tokens[0],
      args: tokens.slice(1),
      raw,
      precedingOperator: 'opaque',
    });
  }
  if (segments.length > 0) {
    segments[0].precedingOperator = 'start';
    const split = splitShellSegmentsWithOperators(trimmed);
    if (split && split.segments.length === segments.length) {
      segments.forEach((seg, i) => {
        seg.precedingOperator = split.operators[i];
      });
    }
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

function isSafeSortInvocation(args: string[]): boolean {
  // Short flags in GNU sort that consume a value (either attached or next arg).
  // `-R` (--random-sort) takes no value; `-o` and `-T` are rejected below.
  const valueShortFlags = new Set(['k', 't', 'S']);
  let passedDoubleDash = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (passedDoubleDash) {
      continue;
    }
    if (arg === '--') {
      passedDoubleDash = true;
      continue;
    }
    if (arg === '-') {
      continue;
    }
    if (arg.startsWith('--')) {
      const optName = arg.includes('=') ? arg.slice(0, arg.indexOf('=')) : arg;
      // Reject output, compress-program, and temporary-directory including
      // unambiguous GNU long-option prefixes (e.g. --out=, --comp=, --temp=).
      if (
        (optName.length >= 3 && '--output'.startsWith(optName)) ||
        (optName.length >= 3 && '--temporary-directory'.startsWith(optName)) ||
        (optName.length >= 4 && '--compress-program'.startsWith(optName))
      ) {
        return false;
      }
      continue;
    }
    if (arg.startsWith('-')) {
      for (let j = 1; j < arg.length; j++) {
        const flag = arg[j];
        if (flag === 'o' || flag === 'T') {
          return false;
        }
        if (valueShortFlags.has(flag)) {
          if (j === arg.length - 1) {
            i++;
          }
          break;
        }
      }
    }
  }
  return true;
}

function isSafeRgInvocation(args: string[]): boolean {
  // Short flags in ripgrep that consume a value (either attached or next arg).
  const valueShortFlags = new Set([
    'A',
    'B',
    'C',
    'd',
    'e',
    'f',
    'g',
    'j',
    'm',
    'M',
    'r',
    't',
    'T',
    'E',
  ]);
  let passedDoubleDash = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (passedDoubleDash) {
      continue;
    }
    if (arg === '--') {
      passedDoubleDash = true;
      continue;
    }
    if (arg === '-') {
      continue;
    }
    if (arg.startsWith('--')) {
      if (
        arg === '--pre' ||
        arg.startsWith('--pre=') ||
        arg === '--pre-glob' ||
        arg.startsWith('--pre-glob=') ||
        arg === '--hostname-bin' ||
        arg.startsWith('--hostname-bin=') ||
        arg === '--search-zip'
      ) {
        return false;
      }
      continue;
    }
    if (arg.startsWith('-')) {
      for (let j = 1; j < arg.length; j++) {
        const flag = arg[j];
        if (flag === 'z') {
          return false;
        }
        if (valueShortFlags.has(flag)) {
          if (j === arg.length - 1) {
            i++;
          }
          break;
        }
      }
    }
  }
  return true;
}

function isSafeUniqInvocation(args: string[]): boolean {
  const valueShortFlags = new Set(['f', 's', 'w']);
  const valueLongFlags = new Set([
    '--skip-fields',
    '--skip-chars',
    '--check-chars',
  ]);
  let passedDoubleDash = false;
  let positionalCount = 0;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!passedDoubleDash) {
      if (arg === '--') {
        passedDoubleDash = true;
        continue;
      }
      if (arg === '-') {
        positionalCount++;
        if (positionalCount > 1) return false;
        continue;
      }
      if (arg.startsWith('--')) {
        if (valueLongFlags.has(arg)) {
          i++;
        }
        continue;
      }
      if (arg.startsWith('-')) {
        for (let j = 1; j < arg.length; j++) {
          const flag = arg[j];
          if (valueShortFlags.has(flag)) {
            if (j === arg.length - 1) {
              i++;
            }
            break;
          }
        }
        continue;
      }
    }
    positionalCount++;
    if (positionalCount > 1) {
      return false;
    }
  }
  return true;
}

function isReadOnlySegment(segment: ShellCommandSegment): boolean {
  const { executable, rawExecutable, args } = segment;

  // Reject path-qualified executables (e.g. ./cat, /tmp/git, bin\grep) so an
  // attacker-controlled binary cannot masquerade as an allowlisted command.
  if (
    rawExecutable &&
    (rawExecutable.includes('/') || rawExecutable.includes('\\'))
  ) {
    return false;
  }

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
    return isSafeSortInvocation(args);
  }
  if (executable === 'rg') {
    return isSafeRgInvocation(args);
  }
  if (executable === 'uniq') {
    return isSafeUniqInvocation(args);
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
  if (
    READ_ONLY_SIMPLE_EXECUTABLES.has(executable) ||
    executable === 'rg' ||
    executable === 'uniq'
  ) {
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
    (executable === 'uv' || executable === 'poetry') &&
    args[0] === 'run' &&
    args[1]
  ) {
    return classifyVerificationSegment({
      executable: normalizeExecutableName(args[1]),
      args: args.slice(2),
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
 * - Compound control flow (`;`, `||`, `|`, `&`, newline): an aggregate shell
 *   exit code cannot prove a conditionally-skipped or piped command ran.
 *   The only compound form allowed is a pure `&&` chain, where a zero
 *   aggregate exit code proves every segment executed and succeeded; a
 *   statically-failing guard (`false`) or `exit` segment disqualifies it.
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

  // Background/trailing-operator forms (`npm test &`, `npm test;`) parse as
  // a single tree-sitter segment but must never qualify.
  {
    const split0 = splitShellSegmentsWithOperators(trimmed);
    if (
      split0 &&
      (split0.operators.includes('&') || split0.segments.some((s) => s === ''))
    ) {
      return {
        qualifiesAsVerification: false,
        categories: [],
        reason:
          'Background or trailing-operator shell command cannot establish verification execution.',
      };
    }
    if (split0 && split0.segments.length !== segments.length) {
      return {
        qualifiesAsVerification: false,
        categories: [],
        reason:
          'Shell command structure is opaque to verification analysis (fail-closed).',
      };
    }
  }

  // Preserve shell control flow: only a pure `&&` chain (or a single
  // command) may qualify. Any `;`, `||`, `|`, `&`, newline, or opaque
  // operator means a recognized verification command may have been skipped
  // or its failure masked by the aggregate exit code.
  if (segments.length > 1) {
    const split = splitShellSegmentsWithOperators(trimmed);
    const opsAgree =
      split !== null &&
      split.segments.length === segments.length &&
      segments.every((seg, i) => seg.precedingOperator === split.operators[i]);
    if (!opsAgree) {
      return {
        qualifiesAsVerification: false,
        categories: [],
        reason:
          'Compound/opaque shell command cannot establish per-command verification execution from aggregate exit status.',
      };
    }
    const badOp = segments
      .slice(1)
      .find((seg) => seg.precedingOperator !== '&&');
    if (badOp) {
      return {
        qualifiesAsVerification: false,
        categories: [],
        reason: `Compound shell command using '${badOp.precedingOperator}' cannot establish that a verification command actually executed successfully.`,
      };
    }
    if (
      segments.some(
        (seg) => seg.executable === 'false' || seg.executable === 'exit',
      )
    ) {
      return {
        qualifiesAsVerification: false,
        categories: [],
        reason:
          'Compound shell command with a failing guard or exit segment cannot establish verification execution.',
      };
    }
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
