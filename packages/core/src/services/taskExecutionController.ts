/**
 * Structured task execution lifecycle controller for the primary agent.
 *
 * Provides:
 * - Typed per-task contract (`TaskContract`) scoped by `promptId`.
 * - Deterministic local intent classification from authoritative user text
 *   (never from attached skill instructions).
 * - Validated execution phase transitions with observable events.
 * - Runtime-authoritative `authorizedWriteScope` that the model cannot widen.
 * - Adaptive research budgets proportional to task complexity & intent.
 * - Semantic progress tracking (productive vs unproductive discovery, write
 *   failures, verification results, active long-running execution immunity).
 * - Deterministic serialization/restoration across context compression and
 *   session continuation.
 */
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { ApprovalMode } from '../policy/types.js';
import {
  READ_FILE_TOOL_NAME,
  READ_MANY_FILES_TOOL_NAME,
  GREP_TOOL_NAME,
  GLOB_TOOL_NAME,
  LS_TOOL_NAME,
  IMPACT_ANALYSIS_TOOL_NAME,
  LSP_TOOL_NAME,
  GET_INTERNAL_DOCS_TOOL_NAME,
  LIST_MCP_RESOURCES_TOOL_NAME,
  READ_MCP_RESOURCE_TOOL_NAME,
  WEB_FETCH_TOOL_NAME,
  SESSION_SEARCH_TOOL_NAME,
  GIT_STATUS_TOOL_NAME,
  GIT_DIFF_TOOL_NAME,
  EDIT_TOOL_NAME,
  WRITE_FILE_TOOL_NAME,
  APPLY_PATCH_TOOL_NAME,
  SHELL_TOOL_NAME,
  EXECUTE_TOOL_NAME,
  VERIFY_TOOL_NAME,
  WRITE_TODOS_TOOL_NAME,
  TRACKER_CREATE_TASK_TOOL_NAME,
  TRACKER_UPDATE_TASK_TOOL_NAME,
  ENTER_PLAN_MODE_TOOL_NAME,
  EXIT_PLAN_MODE_TOOL_NAME,
  AGENT_TOOL_NAME,
} from '../tools/tool-names.js';
import type { Kind } from '../tools/tools.js';
import { isSubpath, resolveToRealPath } from '../utils/paths.js';
import { debugLogger } from '../utils/debugLogger.js';
import {
  analyzeReadOnlyShellCommand,
  analyzeVerificationCommand,
  classifyToolCapability,
  parseShellSegments,
  type ToolCapability,
  type VerificationCategory,
} from './taskShellPolicy.js';

export type TaskIntent =
  | 'answer'
  | 'research'
  | 'implementation'
  | 'debugging'
  | 'review'
  | 'planning'
  | 'automation';

export type ExecutionPhase =
  | 'classification'
  | 'research'
  | 'strategy'
  | 'implementation'
  | 'verification'
  | 'completed'
  | 'blocked';

export type TaskComplexity = 'small' | 'moderate' | 'large';

export type AuthorizedWriteScope = 'none' | 'plan-only' | 'workspace';

export interface ResearchBudget {
  complexity: TaskComplexity;
  /** Soft discovery limit: nudge mutating tasks toward strategy/implementation. */
  softDiscoveryLimit: number;
  /** Hard discovery limit: block/force explicit reassessment if exhausted. */
  hardDiscoveryLimit: number;
  /** Consecutive unproductive discovery calls before stagnation triggers. */
  stagnationThreshold: number;
  /** Total discovery tool calls executed for this task. */
  discoveryCallsUsed: number;
  /** Consecutive discovery calls yielding no new task-relevant progress. */
  unproductiveDiscoveryStreak: number;
  /** Extra discovery extensions granted for documented unresolved questions. */
  justifiedExtensions: number;
  /** Maximum extensions allowed to keep research bounded. */
  maxJustifiedExtensions: number;
}

export interface FailedWriteAttempt {
  toolName: string;
  target?: string;
  error: string;
  count: number;
  lastAtMs: number;
}

export interface VerificationResultRecord {
  command: string;
  executable?: string;
  args?: string[];
  cwd?: string;
  exitCode?: number | null;
  categories?: VerificationCategory[];
  scope?: 'targeted' | 'full';
  mutationEpoch?: number;
  failureCount?: number;
  failureFingerprint?: string;
  qualifiesAsVerification?: boolean;
  stale?: boolean;
  passed: boolean;
  summary?: string;
  atMs: number;
}

export type OperationStatus =
  | 'succeeded'
  | 'failed'
  | 'rejected'
  | 'cancelled'
  | 'timeout'
  | 'pending'
  | 'indeterminate';

export interface OperationResultRecord {
  command: string;
  operationKey: string;
  toolName?: string;
  capability?: string;
  callId?: string;
  executable?: string;
  exitCode?: number | null;
  succeeded: boolean;
  status?: OperationStatus;
  error?: string;
  startedAtMs?: number;
  atMs: number;
}

export interface UnresolvedQuestionRecord {
  question: string;
  reason: string;
  recordedAtMs: number;
}

export interface DelegatedInvestigationRecord {
  agentName: string;
  status: 'running' | 'completed' | 'failed';
  summary?: string;
  startedAtMs: number;
  finishedAtMs?: number;
}

export interface PhaseTransitionRecord {
  from: ExecutionPhase;
  to: ExecutionPhase;
  reason: string;
  timestampMs: number;
}

export interface TaskContract {
  readonly taskId: string;
  readonly promptId: string;
  readonly objective: string;
  readonly intent: TaskIntent;
  phase: ExecutionPhase;
  /**
   * Authoritative projection of runtime write permissions. Cannot be widened
   * by model output or restored compression snapshots.
   */
  authorizedWriteScope: AuthorizedWriteScope;
  nonGoals: string[];
  acceptanceCriteria: string[];
  requiredVerification: string[];
  /** Canonical verification categories required after the final mutation. */
  requiredVerificationCategories: VerificationCategory[];
  researchBudget: ResearchBudget;
  discoveredFiles: string[];
  readRanges: Record<string, string[]>;
  seenSearchQueries: string[];
  modifiedFiles: string[];
  failedWriteAttempts: FailedWriteAttempt[];
  verificationResults: VerificationResultRecord[];
  /** Operational command outcomes (deploy, publish, release, etc.) for automation tasks. */
  operationResults: OperationResultRecord[];
  unresolvedQuestions: UnresolvedQuestionRecord[];
  delegatedInvestigations: DelegatedInvestigationRecord[];
  /** Timestamp of the most recent successful file mutation (invalidates earlier verification). */
  lastMutationAtMs?: number;
  /** Monotonic counter incremented on every workspace/shell mutation to catch late background completions. */
  mutationEpoch: number;
  /** Timestamp of the most recent passing verification run after the latest mutation. */
  lastSuccessfulVerificationAtMs?: number;
  lastMeaningfulProgressAtMs: number;
  lastMeaningfulProgressSummary: string;
  turnsSinceProgress: number;
  watchdogInterventions: number;
  maxWatchdogInterventions: number;
  blockerReason?: string;
  phaseHistory: PhaseTransitionRecord[];
  createdAtMs: number;
  updatedAtMs: number;
}

export type WatchdogAction =
  | { kind: 'none' }
  | { kind: 'nudge'; reason: string; message: string }
  | { kind: 'block'; reason: string; message: string };

export type TaskExecutionEvent =
  | { type: 'task_created'; contract: TaskContract }
  | {
      type: 'phase_transition';
      taskId: string;
      promptId: string;
      from: ExecutionPhase;
      to: ExecutionPhase;
      reason: string;
    }
  | {
      type: 'invalid_transition';
      taskId: string;
      promptId: string;
      from: ExecutionPhase;
      to: ExecutionPhase;
      reason: string;
    }
  | {
      type: 'research_extension';
      taskId: string;
      promptId: string;
      question: string;
      newSoftLimit: number;
      newHardLimit: number;
    }
  | {
      type: 'watchdog_intervention';
      taskId: string;
      promptId: string;
      phase: ExecutionPhase;
      action: 'nudge' | 'block';
      reason: string;
      interventionCount: number;
    }
  | {
      type: 'write_outcome';
      taskId: string;
      promptId: string;
      toolName: string;
      target?: string;
      success: boolean;
      error?: string;
    }
  | {
      type: 'verification_outcome';
      taskId: string;
      promptId: string;
      command: string;
      passed: boolean;
      categories?: VerificationCategory[];
      scope?: 'targeted' | 'full';
      mutationEpoch?: number;
      failureCount?: number;
      failureFingerprint?: string;
    };

export interface ToolOutcomeInput {
  callId?: string;
  toolName: string;
  args?: Record<string, unknown>;
  success: boolean;
  exitCode?: number | null;
  cwd?: string;
  error?: string;
  resultText?: string;
  verificationCommand?: string;
  verificationCategories?: VerificationCategory[];
  verificationScope?: 'targeted' | 'full';
  verificationMutationEpoch?: number;
  verificationFailureCount?: number;
  verificationFailureFingerprint?: string;
  /** Explicit capability supplied by the dispatch layer (trusted tool metadata). */
  capability?: string;
  toolKind?: Kind;
  toolAnnotations?: {
    readOnlyHint?: boolean;
    trustedReadOnly?: boolean;
  } | null;
  isMcpTool?: boolean;
  isDiscoveredTool?: boolean;
  trustedReadOnly?: boolean;
  /** Explicit lifecycle status; success is never inferred from display text. */
  status?: OperationStatus;
  /** Explicit correlation key for retries / subagent-delegated operations. */
  operationKey?: string;
  startedAtMs?: number;
}

export const TASK_STATE_OPEN_TAG = '<task_execution_state>';
export const TASK_STATE_CLOSE_TAG = '</task_execution_state>';

const MAX_TRACKED_FILES = 64;
const MAX_READ_RANGE_FILES = 64;
const MAX_RANGES_PER_FILE = 16;
const MAX_TRACKED_SEARCHES = 64;
const MAX_TRACKED_FAILURES = 20;
const MAX_TRACKED_VERIFICATIONS = 20;
const MAX_TRACKED_OPERATIONS = 32;
const MAX_PHASE_HISTORY = 32;
const DEFAULT_MAX_WATCHDOG_INTERVENTIONS = 2;

const ALLOWED_PHASE_TRANSITIONS: Record<
  ExecutionPhase,
  readonly ExecutionPhase[]
> = {
  classification: [
    'research',
    'strategy',
    'implementation',
    'completed',
    'blocked',
  ],
  research: [
    'strategy',
    'implementation',
    'verification',
    'completed',
    'blocked',
  ],
  strategy: [
    'research',
    'implementation',
    'verification',
    'completed',
    'blocked',
  ],
  implementation: [
    'research',
    'strategy',
    'verification',
    'completed',
    'blocked',
  ],
  verification: ['research', 'implementation', 'completed', 'blocked'],
  blocked: [
    'research',
    'strategy',
    'implementation',
    'verification',
    'completed',
  ],
  completed: [],
};

const READ_ONLY_INTENTS: ReadonlySet<TaskIntent> = new Set([
  'answer',
  'research',
  'review',
  'planning',
]);

const MUTATING_INTENTS: ReadonlySet<TaskIntent> = new Set([
  'implementation',
  'debugging',
  'automation',
]);

const DISCOVERY_TOOL_NAMES: ReadonlySet<string> = new Set([
  READ_FILE_TOOL_NAME,
  READ_MANY_FILES_TOOL_NAME,
  GREP_TOOL_NAME,
  GLOB_TOOL_NAME,
  LS_TOOL_NAME,
  IMPACT_ANALYSIS_TOOL_NAME,
  LSP_TOOL_NAME,
  GET_INTERNAL_DOCS_TOOL_NAME,
  LIST_MCP_RESOURCES_TOOL_NAME,
  READ_MCP_RESOURCE_TOOL_NAME,
  WEB_FETCH_TOOL_NAME,
  SESSION_SEARCH_TOOL_NAME,
  GIT_STATUS_TOOL_NAME,
  GIT_DIFF_TOOL_NAME,
]);

const WRITE_TOOL_NAMES: ReadonlySet<string> = new Set([
  EDIT_TOOL_NAME,
  WRITE_FILE_TOOL_NAME,
  APPLY_PATCH_TOOL_NAME,
]);

const PLANNING_TOOL_NAMES: ReadonlySet<string> = new Set([
  WRITE_TODOS_TOOL_NAME,
  TRACKER_CREATE_TASK_TOOL_NAME,
  TRACKER_UPDATE_TASK_TOOL_NAME,
  ENTER_PLAN_MODE_TOOL_NAME,
  EXIT_PLAN_MODE_TOOL_NAME,
]);

const EXPLICIT_READ_ONLY_PATTERN =
  /\b(don'?t|do\s+not|without|no)\s+(make|making|apply|applying|edit|editing|modify|modifying|write|writing|change|changing)\b|\bread[- ]?only\b|\bjust\s+(explain|analyze|investigate|review|answer|tell\s+me)\b|\bonly\s+(explain|analyze|investigate|review|answer)\b/i;

const PLANNING_PATTERN =
  /\b(create|write|draft|make|propose|prepare|produce)\s+(an?\s+)?(implementation\s+)?(plan|design\s+doc|rfc|proposal|roadmap|architecture\s+plan)\b|\bplan\s+out\b|\bwithout\s+implementing\b/i;

const REVIEW_PATTERN =
  /\b(?:review|critique|audit|inspect)\s+(?:(?:this|the|my|our)\s+)?(?:pr|pull\s+request|diff|commit|patch|code|changes|branch|file|module|implementation)\b/i;

const EXPLICIT_MUTATION_CLAUSE_PATTERN =
  /[;,.\n][ \t]*(?:(?:please|you)[ \t]+)?(?:implement|update|fix|edit|modify|add|remove|create|change|replace|refactor)\b/i;

const REVIEW_FIX_REQUEST_PATTERN =
  /\b(and\s+(fix|update|patch|apply|edit|implement)|also\s+fix|fix\s+(it|them|any|the\s+issues))\b/i;

const DEBUGGING_PATTERN =
  /\b(debug|fix|resolve|troubleshoot|diagnose\s+and\s+fix|patch)\b.*\b(bug|error|crash|fail|failing|failure|broken|issue|regression|exception|timeout|hang|stall|loop|leak)\b|\b(bug|error|crash|failing|broken|regression|exception|timeout|hang|stall)\b.*\b(fix|resolve|repair|solve)\b|\bfix\s+(this|the|a|my|our)\b/i;

const IMPLEMENTATION_PATTERN =
  /\b(implement|update|add|create|build|refactor|rename|replace|remove|delete|migrate|convert|wire\s+up|hook\s+up|integrate|enable|disable|support|change|modify|edit|rewrite|polish|redesign|upgrade|bump|apply|insert|append|fix|patch|write)\b/i;

const AUTOMATION_PATTERN =
  /\b(run|execute|deploy|publish|release|install|uninstall|start|stop|restart|trigger|sync|upload|download|push|commit|tag|format|lint)\b/i;

const RESEARCH_PATTERN =
  /\b(investigate|analyz[e]|analyse|explore|trace|find\s+out|research|map\s+out|understand\s+how|look\s+into|root\s+cause|compare|benchmark|measure)\b/i;

const ANSWER_PATTERN =
  /^\s*(what|how|why|where|when|who|which|can\s+you\s+explain|explain|describe|summarize|list|show\s+me\s+how|tell\s+me|is\s+there|does\s+|do\s+|are\s+)/i;

const LARGE_COMPLEXITY_PATTERN =
  /\b(architecture|architectural|migration|migrate|cross[- ]cutting|system[- ]wide|entire\s+(repo|codebase|app|project)|multiple\s+packages|monorepo|end[- ]to[- ]end|lifecycle|rewrite|overhaul|redesign|comprehensive|full[- ]stack)\b/i;

const SMALL_COMPLEXITY_PATTERN =
  /\b(typo|one[- ]line|single\s+file|comment|rename\s+\w+|logo|copy|wording|text|color|font|label|button|constant|version\s+bump|small\s+fix|minor\s+change|quick\s+update)\b/i;

/**
 * Computes whether a task intent is inherently read-only.
 */
export function isReadOnlyIntent(intent: TaskIntent): boolean {
  return READ_ONLY_INTENTS.has(intent);
}

/**
 * Computes whether a task intent authorizes mutations when runtime policy permits.
 */
export function isMutatingIntent(intent: TaskIntent): boolean {
  return MUTATING_INTENTS.has(intent);
}

/**
 * Deterministically classifies a user directive from authoritative user text.
 * Never consumes attached skill instructions.
 */
export function classifyTaskIntent(
  userText: string,
  approvalMode: ApprovalMode = ApprovalMode.DEFAULT,
): TaskIntent {
  const text = userText.trim();
  if (!text) return 'answer';

  // 1. Explicit read-only directives override action verbs.
  if (EXPLICIT_READ_ONLY_PATTERN.test(text)) {
    if (PLANNING_PATTERN.test(text)) return 'planning';
    if (REVIEW_PATTERN.test(text)) return 'review';
    if (RESEARCH_PATTERN.test(text)) return 'research';
    return 'answer';
  }

  // 2. Plan-only requests stay in planning mode unless implementation is requested.
  if (
    PLANNING_PATTERN.test(text) &&
    !/\b(and\s+implement|then\s+implement|also\s+implement|and\s+build)\b/i.test(
      text,
    )
  ) {
    return 'planning';
  }

  // 3. Review requests stay read-only unless fixes are explicitly requested.
  if (REVIEW_PATTERN.test(text) && !REVIEW_FIX_REQUEST_PATTERN.test(text)) {
    return 'review';
  }

  // 4. Question/inquiry prefix with no explicit mutation clause after a comma/semicolon.
  const isPureQuestion =
    ANSWER_PATTERN.test(text) &&
    !text.includes('\n') &&
    text.endsWith('?') &&
    !/\b(please\s+)?(implement|update|fix|edit|modify|add|remove|create|refactor)\b/i.test(
      text,
    );
  if (isPureQuestion) {
    if (RESEARCH_PATTERN.test(text)) return 'research';
    return 'answer';
  }

  // 5. Explicit Plan Mode does not erase the user's underlying intent if they
  // asked to implement — write scope will separately cap mutations to 'plan-only'.
  void approvalMode;

  // 6. Debugging directives (reproduce + isolate + fix).
  if (DEBUGGING_PATTERN.test(text)) {
    return 'debugging';
  }

  // 7. Implementation directives (including indirect lead-in like
  // "We have not updated X, you update X").
  if (IMPLEMENTATION_PATTERN.test(text)) {
    // Guard against "explain how to implement X" or "why did we update X".
    if (
      /^\s*(how\s+(do|can|should|would)\s+|explain\s+how|why\s+(did|does|is|was)|describe\s+how|can\s+you\s+explain)/i.test(
        text,
      ) &&
      !EXPLICIT_MUTATION_CLAUSE_PATTERN.test(text)
    ) {
      return 'answer';
    }
    // Guard against "investigate why X happened" without an implementation ask.
    if (
      /^\s*(investigate|analyze|analyse|research|trace|explore)\b/i.test(
        text,
      ) &&
      !/\b(and\s+(fix|implement|update|patch|change|edit|refactor)|then\s+(fix|implement|update))\b/i.test(
        text,
      )
    ) {
      return 'research';
    }
    return 'implementation';
  }

  // 8. Operational / automation directives.
  if (AUTOMATION_PATTERN.test(text)) {
    return 'automation';
  }

  // 9. Research / investigation inquiries.
  if (RESEARCH_PATTERN.test(text)) {
    return 'research';
  }

  // 10. Default fallback: answer (read-only).
  return 'answer';
}

/**
 * Estimates task complexity from the user's authoritative prompt text.
 */
export function estimateTaskComplexity(
  userText: string,
  intent: TaskIntent,
): TaskComplexity {
  const text = userText.trim();
  const hasMultipleClauses =
    (text.match(/^\s*(?:[-*]|\d+\.)\s+/gm) ?? []).length >= 3 ||
    text.length > 1200;

  if (LARGE_COMPLEXITY_PATTERN.test(text) || hasMultipleClauses) {
    return 'large';
  }
  if (
    SMALL_COMPLEXITY_PATTERN.test(text) &&
    text.length < 400 &&
    !hasMultipleClauses
  ) {
    return 'small';
  }
  if (intent === 'answer') {
    return 'small';
  }
  return 'moderate';
}

/**
 * Creates an adaptive research budget proportional to complexity and intent.
 * Read-only tasks receive generous limits and never get pushed to mutate files.
 */
export function createAdaptiveResearchBudget(
  complexity: TaskComplexity,
  intent: TaskIntent,
): ResearchBudget {
  if (isReadOnlyIntent(intent)) {
    switch (complexity) {
      case 'small':
        return {
          complexity,
          softDiscoveryLimit: 12,
          hardDiscoveryLimit: 24,
          stagnationThreshold: 4,
          discoveryCallsUsed: 0,
          unproductiveDiscoveryStreak: 0,
          justifiedExtensions: 0,
          maxJustifiedExtensions: 2,
        };
      case 'moderate':
        return {
          complexity,
          softDiscoveryLimit: 20,
          hardDiscoveryLimit: 40,
          stagnationThreshold: 5,
          discoveryCallsUsed: 0,
          unproductiveDiscoveryStreak: 0,
          justifiedExtensions: 0,
          maxJustifiedExtensions: 2,
        };
      case 'large':
        return {
          complexity,
          softDiscoveryLimit: 32,
          hardDiscoveryLimit: 60,
          stagnationThreshold: 6,
          discoveryCallsUsed: 0,
          unproductiveDiscoveryStreak: 0,
          justifiedExtensions: 0,
          maxJustifiedExtensions: 3,
        };
      default:
        return {
          complexity: 'moderate',
          softDiscoveryLimit: 20,
          hardDiscoveryLimit: 40,
          stagnationThreshold: 5,
          discoveryCallsUsed: 0,
          unproductiveDiscoveryStreak: 0,
          justifiedExtensions: 0,
          maxJustifiedExtensions: 2,
        };
    }
  }

  switch (complexity) {
    case 'small':
      return {
        complexity,
        softDiscoveryLimit: 6,
        hardDiscoveryLimit: 12,
        stagnationThreshold: 3,
        discoveryCallsUsed: 0,
        unproductiveDiscoveryStreak: 0,
        justifiedExtensions: 0,
        maxJustifiedExtensions: 2,
      };
    case 'moderate':
      return {
        complexity,
        softDiscoveryLimit: 12,
        hardDiscoveryLimit: 22,
        stagnationThreshold: 4,
        discoveryCallsUsed: 0,
        unproductiveDiscoveryStreak: 0,
        justifiedExtensions: 0,
        maxJustifiedExtensions: 2,
      };
    case 'large':
      return {
        complexity,
        softDiscoveryLimit: 20,
        hardDiscoveryLimit: 36,
        stagnationThreshold: 5,
        discoveryCallsUsed: 0,
        unproductiveDiscoveryStreak: 0,
        justifiedExtensions: 0,
        maxJustifiedExtensions: 3,
      };
    default:
      return {
        complexity: 'moderate',
        softDiscoveryLimit: 12,
        hardDiscoveryLimit: 22,
        stagnationThreshold: 4,
        discoveryCallsUsed: 0,
        unproductiveDiscoveryStreak: 0,
        justifiedExtensions: 0,
        maxJustifiedExtensions: 2,
      };
  }
}

/**
 * Computes runtime-authoritative write scope from approval mode + task intent.
 * A task contract can only narrow scope, never widen it beyond runtime policy.
 */
export function deriveAuthorizedWriteScope(
  intent: TaskIntent,
  approvalMode: ApprovalMode = ApprovalMode.DEFAULT,
): AuthorizedWriteScope {
  if (approvalMode === ApprovalMode.PLAN) {
    return 'plan-only';
  }
  if (isReadOnlyIntent(intent)) {
    return 'none';
  }
  return 'workspace';
}

function clampWriteScope(
  requested: AuthorizedWriteScope,
  runtimeAllowed: AuthorizedWriteScope,
): AuthorizedWriteScope {
  const rank: Record<AuthorizedWriteScope, number> = {
    none: 0,
    'plan-only': 1,
    workspace: 2,
  };
  return rank[requested] <= rank[runtimeAllowed] ? requested : runtimeAllowed;
}

function extractTargetPath(args?: Record<string, unknown>): string | undefined {
  if (!args) return undefined;
  for (const key of [
    'file_path',
    'absolute_path',
    'path',
    'dir_path',
    'target',
  ]) {
    const val = args[key];
    if (typeof val === 'string' && val.trim()) {
      return val.trim();
    }
  }
  return undefined;
}

function extractReadRangeKey(args?: Record<string, unknown>): string {
  if (!args) return 'full';
  const start = args['start_line'] ?? args['offset'];
  const end = args['end_line'] ?? args['limit'];
  if (start !== undefined || end !== undefined) {
    return `${String(start ?? '')}:${String(end ?? '')}`;
  }
  return 'full';
}

function readTrimmedLowerString(
  record: Record<string, unknown>,
  key: string,
): string | undefined {
  const val = record[key];
  return typeof val === 'string' ? val.trim().toLowerCase() : undefined;
}

function extractSearchSignature(
  toolName: string,
  args?: Record<string, unknown>,
): string {
  if (!args) return toolName;
  const pattern =
    readTrimmedLowerString(args, 'pattern') ??
    readTrimmedLowerString(args, 'query') ??
    '';
  const include =
    readTrimmedLowerString(args, 'include_pattern') ??
    readTrimmedLowerString(args, 'path') ??
    '';
  return `${toolName}:${pattern}:${include}`;
}

function extractDiscoveredFileHints(
  toolName: string,
  args?: Record<string, unknown>,
  resultText?: string,
): string[] {
  const found = new Set<string>();
  const direct = extractTargetPath(args);
  if (
    direct &&
    (toolName === READ_FILE_TOOL_NAME ||
      toolName === LS_TOOL_NAME ||
      toolName === IMPACT_ANALYSIS_TOOL_NAME ||
      toolName === LSP_TOOL_NAME)
  ) {
    found.add(direct);
  }
  if (Array.isArray(args?.['include'])) {
    for (const item of args['include']) {
      if (typeof item === 'string' && item.trim()) found.add(item.trim());
    }
  }
  if (
    resultText &&
    (toolName === GLOB_TOOL_NAME || toolName === GREP_TOOL_NAME)
  ) {
    const lines = resultText.split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('No files') || line.startsWith('Found ')) {
        continue;
      }
      // Match simple path prefixes from grep ("path/to/file.ts:12:...") or glob lines.
      const colonIdx = line.indexOf(':');
      const candidate =
        toolName === GREP_TOOL_NAME && colonIdx > 0
          ? line.slice(0, colonIdx).trim()
          : line;
      if (
        candidate.length > 0 &&
        candidate.length < 240 &&
        !candidate.includes('  ') &&
        (candidate.includes('/') ||
          candidate.includes('\\') ||
          /\.[a-z0-9]{1,8}$/i.test(candidate))
      ) {
        found.add(candidate);
        if (found.size >= 24) break;
      }
    }
  }
  return [...found];
}

function deriveRequiredVerificationCategories(
  objective: string,
  intent: TaskIntent,
): VerificationCategory[] {
  if (intent !== 'implementation' && intent !== 'debugging') {
    return [];
  }
  const cats = new Set<VerificationCategory>();
  if (/\b(build|compile|bundle)\b/i.test(objective)) {
    cats.add('build');
  }
  if (/\b(typecheck|type[- ]check|tsc|mypy|pyright)\b/i.test(objective)) {
    cats.add('typecheck');
  }
  if (/\b(lint|eslint|clippy|ruff|flake8)\b/i.test(objective)) {
    cats.add('lint');
  }
  if (
    /\b(test|tests|vitest|jest|pytest|mocha|cargo\s+test|go\s+test)\b/i.test(
      objective,
    )
  ) {
    cats.add('test');
  }
  if (cats.size === 0) {
    cats.add('test');
  }
  return [...cats];
}

function normalizeOperationKey(command: string, executable?: string): string {
  const normalized = command.trim().replace(/\s+/g, ' ').toLowerCase();
  if (normalized) return normalized.slice(0, 160);
  return (executable ?? 'unknown').toLowerCase();
}

const VALID_TOOL_CAPABILITIES: ReadonlySet<string> = new Set([
  'read_only',
  'tracker_state',
  'workspace_mutation',
  'external_mutation',
  'shell_execution',
]);

function resolveOutcomeCapability(input: ToolOutcomeInput): ToolCapability {
  if (input.capability && VALID_TOOL_CAPABILITIES.has(input.capability)) {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    return input.capability as ToolCapability;
  }
  return classifyToolCapability(
    input.toolName,
    input.toolKind,
    input.toolAnnotations,
    input.isMcpTool,
    {
      isDiscoveredTool: input.isDiscoveredTool,
      trustedReadOnly: input.trustedReadOnly,
    },
  );
}

/**
 * Derives a stable operation key for non-shell external tools so a retry of
 * the same operation (same explicit key, or same tool + target/title hint)
 * resolves the earlier failure, while a different operation does not.
 * Secret-bearing arguments are never included.
 */
function deriveGenericOperationKey(input: ToolOutcomeInput): string {
  if (input.operationKey && input.operationKey.trim()) {
    return normalizeOperationKey(input.operationKey);
  }
  const args = input.args ?? {};
  let hint = '';
  for (const key of [
    'title',
    'name',
    'operation',
    'action',
    'target',
    'id',
    'issue_number',
    'package',
    'service',
    'environment',
  ]) {
    const val = args[key];
    if (typeof val === 'string' && val.trim()) {
      hint = val.trim().toLowerCase().replace(/\s+/g, ' ');
      break;
    }
    if (typeof val === 'number' && Number.isFinite(val)) {
      hint = String(val);
      break;
    }
  }
  const target = extractTargetPath(args);
  const suffix = hint || (target ? target.toLowerCase() : '');
  return normalizeOperationKey(
    suffix ? `${input.toolName}:${suffix}` : input.toolName,
  );
}

function deriveOperationStatus(
  input: ToolOutcomeInput,
  succeeded: boolean,
): OperationStatus {
  if (input.status) return input.status;
  return succeeded ? 'succeeded' : 'failed';
}

function buildDefaultAcceptanceCriteria(intent: TaskIntent): string[] {
  switch (intent) {
    case 'implementation':
      return [
        'Requested changes implemented within authorized scope.',
        'Relevant verification executed and passed after the final mutation.',
      ];
    case 'debugging':
      return [
        'Root cause identified from observable evidence.',
        'Minimal fix applied within authorized scope.',
        'Relevant verification confirms the issue is resolved.',
      ];
    case 'automation':
      return ['Requested authorized operations executed and outcome reported.'];
    case 'planning':
      return [
        'Grounded implementation plan produced without unintended edits.',
      ];
    case 'review':
      return ['Evidence-grounded review findings reported without edits.'];
    case 'research':
      return [
        'Relevant evidence collected and conclusions with unknowns reported.',
      ];
    case 'answer':
      return ['Question answered accurately based on available evidence.'];
    default:
      return ['Task outcome verified against user request.'];
  }
}

function buildDefaultNonGoals(
  intent: TaskIntent,
  writeScope: AuthorizedWriteScope,
): string[] {
  if (writeScope === 'none' || isReadOnlyIntent(intent)) {
    return ['Do not modify source files unless explicitly requested.'];
  }
  if (writeScope === 'plan-only') {
    return [
      'Do not modify source files while in Plan Mode; plan documents only.',
    ];
  }
  return ['Do not make unrelated edits outside the user objective.'];
}

function buildDefaultRequiredVerification(intent: TaskIntent): string[] {
  if (isReadOnlyIntent(intent)) {
    return ['Ground claims in inspected file paths and observed output.'];
  }
  if (intent === 'automation') {
    return ['Verify exit status and observable output of executed operations.'];
  }
  return ['Run targeted tests, typecheck, or build proportionate to changes.'];
}

function truncateText(value: string, maxChars: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, Math.max(0, maxChars - 3))}...`;
}

/**
 * Coordinates structured per-task execution contracts, phase transitions,
 * adaptive research budgets, and semantic progress monitoring.
 */
export class TaskExecutionController {
  private readonly tasks = new Map<string, TaskContract>();
  private activePromptId: string | undefined;
  /** In-flight tool calls (exempts active long-running builds/tests from stall). */
  private readonly activeToolCalls = new Map<
    string,
    { toolName: string; startedAtMs: number }
  >();
  /** Maps callId -> request metadata so FunctionResponse turns correlate cleanly. */
  private readonly pendingToolCalls = new Map<
    string,
    {
      toolName: string;
      args?: Record<string, unknown>;
      startedAtMs: number;
      capability?: string;
      toolKind?: Kind;
      toolAnnotations?: {
        readOnlyHint?: boolean;
        trustedReadOnly?: boolean;
      } | null;
      isMcpTool?: boolean;
      isDiscoveredTool?: boolean;
      trustedReadOnly?: boolean;
      operationKey?: string;
      promptId?: string;
    }
  >();
  /** In-flight external/shell operations awaiting a final outcome. */
  private readonly pendingOperations = new Map<
    string,
    { operationKey: string; promptId?: string; startedAtMs: number }
  >();
  private readonly listeners = new Set<(event: TaskExecutionEvent) => void>();

  onEvent(listener: (event: TaskExecutionEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: TaskExecutionEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (err) {
        debugLogger.debug('TaskExecutionController listener error:', err);
      }
    }
  }

  /**
   * Starts or retrieves the task contract for a prompt.
   * Multiple distinct `promptId`s remain strictly isolated.
   */
  startTask(input: {
    promptId: string;
    objective: string;
    approvalMode?: ApprovalMode;
    complexityOverride?: TaskComplexity;
    intentOverride?: TaskIntent;
    nonGoals?: string[];
    acceptanceCriteria?: string[];
    requiredVerification?: string[];
    requiredVerificationCategories?: VerificationCategory[];
  }): TaskContract {
    const existing = this.tasks.get(input.promptId);
    if (existing) {
      this.activePromptId = input.promptId;
      // Always re-clamp write scope to current runtime approval mode.
      const runtimeScope = deriveAuthorizedWriteScope(
        existing.intent,
        input.approvalMode ?? ApprovalMode.DEFAULT,
      );
      existing.authorizedWriteScope = clampWriteScope(
        existing.authorizedWriteScope,
        runtimeScope,
      );
      return existing;
    }

    const now = Date.now();
    const approvalMode = input.approvalMode ?? ApprovalMode.DEFAULT;
    const objective = truncateText(input.objective, 4000);
    const intent =
      input.intentOverride ?? classifyTaskIntent(objective, approvalMode);
    const complexity =
      input.complexityOverride ?? estimateTaskComplexity(objective, intent);
    const authorizedWriteScope = deriveAuthorizedWriteScope(
      intent,
      approvalMode,
    );
    const initialPhase: ExecutionPhase =
      intent === 'answer' ? 'classification' : 'research';

    const contract: TaskContract = {
      taskId: `task_${randomUUID().slice(0, 12)}`,
      promptId: input.promptId,
      objective,
      intent,
      phase: initialPhase,
      authorizedWriteScope,
      nonGoals:
        input.nonGoals ?? buildDefaultNonGoals(intent, authorizedWriteScope),
      acceptanceCriteria:
        input.acceptanceCriteria ?? buildDefaultAcceptanceCriteria(intent),
      requiredVerification:
        input.requiredVerification ?? buildDefaultRequiredVerification(intent),
      requiredVerificationCategories:
        input.requiredVerificationCategories ??
        deriveRequiredVerificationCategories(objective, intent),
      researchBudget: createAdaptiveResearchBudget(complexity, intent),
      discoveredFiles: [],
      readRanges: {},
      seenSearchQueries: [],
      modifiedFiles: [],
      failedWriteAttempts: [],
      verificationResults: [],
      operationResults: [],
      unresolvedQuestions: [],
      delegatedInvestigations: [],
      mutationEpoch: 0,
      lastMeaningfulProgressAtMs: now,
      lastMeaningfulProgressSummary: `Task classified as ${intent} (${complexity} complexity, scope=${authorizedWriteScope}).`,
      turnsSinceProgress: 0,
      watchdogInterventions: 0,
      maxWatchdogInterventions: DEFAULT_MAX_WATCHDOG_INTERVENTIONS,
      phaseHistory: [
        {
          from: 'classification',
          to: initialPhase,
          reason: `Initial classification: ${intent} (${complexity})`,
          timestampMs: now,
        },
      ],
      createdAtMs: now,
      updatedAtMs: now,
    };

    this.tasks.set(input.promptId, contract);
    this.activePromptId = input.promptId;
    this.activeToolCalls.clear();
    this.pendingToolCalls.clear();

    debugLogger.debug(
      `[TaskExecution] created task=${contract.taskId} prompt=${contract.promptId} intent=${intent} complexity=${complexity} phase=${initialPhase} writeScope=${authorizedWriteScope}`,
    );
    this.emit({ type: 'task_created', contract: this.cloneContract(contract) });
    return contract;
  }

  getActiveTask(): TaskContract | undefined {
    return this.activePromptId
      ? this.tasks.get(this.activePromptId)
      : undefined;
  }

  getTask(promptId: string): TaskContract | undefined {
    return this.tasks.get(promptId);
  }

  hasActiveToolExecution(): boolean {
    return this.activeToolCalls.size > 0;
  }

  /**
   * Capability-aware runtime authorization evaluated against the intersection
   * of task-level `authorizedWriteScope` and current runtime `ApprovalMode`.
   *
   * Covers workspace mutations (`replace`, `write_file`, `apply_patch`, and
   * any `Kind.Edit`/`Delete`/`Move` tool), external mutations (unannotated MCP
   * tools, `kill_background_process`, opaque execute tools), and shell commands
   * (strict fail-closed read-only command analysis via M31A's shell parser).
   */
  checkToolAuthorization(
    toolName: string,
    args?: Record<string, unknown>,
    options?: {
      promptId?: string;
      approvalMode?: ApprovalMode;
      plansDir?: string;
      projectRoot?: string;
      toolKind?: Kind;
      toolAnnotations?: {
        readOnlyHint?: boolean;
        trustedReadOnly?: boolean;
      } | null;
      isMcpTool?: boolean;
      isDiscoveredTool?: boolean;
      trustedReadOnly?: boolean;
      /** Explicit runtime grant for this external operation (not intent alone). */
      externalOperationAuthorized?: boolean;
    },
  ): { allowed: true } | { allowed: false; reason: string } {
    const capability = classifyToolCapability(
      toolName,
      options?.toolKind,
      options?.toolAnnotations,
      options?.isMcpTool,
      {
        isDiscoveredTool: options?.isDiscoveredTool,
        trustedReadOnly: options?.trustedReadOnly,
      },
    );
    if (capability === 'read_only' || capability === 'tracker_state') {
      return { allowed: true };
    }

    const task = options?.promptId
      ? (this.tasks.get(options.promptId) ?? this.getActiveTask())
      : this.getActiveTask();
    if (!task) {
      return { allowed: true };
    }

    const approvalMode = options?.approvalMode ?? ApprovalMode.DEFAULT;
    const runtimeAllowed = deriveAuthorizedWriteScope(
      task.intent,
      approvalMode,
    );
    const effectiveScope = clampWriteScope(
      task.authorizedWriteScope,
      runtimeAllowed,
    );

    // External side effects are a separate capability from workspace
    // writes: workspace authorization alone never grants them. Only an
    // explicit automation task within workspace scope, or an explicit
    // runtime external-operation grant, may proceed (still subject to
    // policy-engine approval/confirmation downstream). Plan Mode and
    // read-only intents never qualify.
    if (capability === 'external_mutation') {
      const automationAuthorized =
        task.intent === 'automation' && effectiveScope === 'workspace';
      const explicitlyAuthorized =
        options?.externalOperationAuthorized === true &&
        effectiveScope !== 'plan-only';
      if (automationAuthorized || explicitlyAuthorized) {
        return { allowed: true };
      }
      return {
        allowed: false,
        reason: `Tool '${toolName}' has external side effects and requires explicit external-operation authorization (task intent='${task.intent}', authorized_write_scope=${effectiveScope}); workspace write permission and implementation intent alone do not authorize external operations.`,
      };
    }

    if (effectiveScope === 'workspace') {
      return { allowed: true };
    }

    if (capability === 'shell_execution') {
      const command =
        typeof args?.['command'] === 'string' ? args['command'] : '';
      const analysis = analyzeReadOnlyShellCommand(command);
      if (!analysis.allowed) {
        return {
          allowed: false,
          reason: `${analysis.reason ?? 'Shell command is not permitted.'} (task intent='${task.intent}', authorized_write_scope=${effectiveScope})`,
        };
      }
      return { allowed: true };
    }

    // workspace_mutation
    if (effectiveScope === 'none') {
      return {
        allowed: false,
        reason: `Write tool '${toolName}' is not permitted for read-only task intent '${task.intent}' (authorized_write_scope=none). Complete the request without modifying files, or ask the user to issue an explicit implementation directive.`,
      };
    }

    // plan-only: allow edits/writes ONLY to explicit paths that resolve strictly
    // inside plansDir relative to projectRoot (never auto-prefixing plansDir onto
    // relative source paths like `src/cache.ts`).
    const targetPath = extractTargetPath(args);
    if (
      targetPath &&
      options?.plansDir &&
      options?.projectRoot &&
      toolName !== APPLY_PATCH_TOOL_NAME
    ) {
      const candidatePath = path.isAbsolute(targetPath)
        ? targetPath
        : path.resolve(options.projectRoot, targetPath);
      try {
        const realPlansDir = resolveToRealPath(options.plansDir);
        const realTarget = resolveToRealPath(candidatePath);
        if (isSubpath(realPlansDir, realTarget)) {
          return { allowed: true };
        }
      } catch {
        // Fall through to deny on unresolvable/invalid paths (fail closed).
      }
      return {
        allowed: false,
        reason: `Write tool '${toolName}' on '${targetPath}' is blocked in Plan Mode (authorized_write_scope=plan-only). Only plan artifacts inside '${options.plansDir}' may be modified until approval occurs.`,
      };
    }

    return {
      allowed: false,
      reason: `Write tool '${toolName}' is blocked in Plan Mode (authorized_write_scope=plan-only). Ordinary source modifications remain prohibited until plan approval occurs.`,
    };
  }

  /**
   * Backward-compatible alias delegating to capability-aware `checkToolAuthorization`.
   */
  checkWriteAuthorization(
    toolName: string,
    args?: Record<string, unknown>,
    options?: {
      promptId?: string;
      approvalMode?: ApprovalMode;
      plansDir?: string;
      projectRoot?: string;
      toolKind?: Kind;
      toolAnnotations?: {
        readOnlyHint?: boolean;
        trustedReadOnly?: boolean;
      } | null;
      isMcpTool?: boolean;
      isDiscoveredTool?: boolean;
      trustedReadOnly?: boolean;
      externalOperationAuthorized?: boolean;
    },
  ): { allowed: true } | { allowed: false; reason: string } {
    return this.checkToolAuthorization(toolName, args, options);
  }

  /**
   * Transitions the task to `completed` only when its lifecycle completion
   * invariants are satisfied:
   * - `answer` / `research` / `review`: completes once a final response exists.
   * - `planning`: completes only without unauthorized source modifications.
   * - `implementation` / `debugging`: requires at least one modification AND
   *   a passing verification recorded after the latest mutation.
   * - `automation`: completes unless the latest verification failed.
   */
  completeTaskIfReady(
    promptId?: string,
    reason = 'Final response delivered with acceptance criteria satisfied.',
  ): { ok: boolean; reason: string } {
    const task = promptId ? this.tasks.get(promptId) : this.getActiveTask();
    if (!task) {
      return { ok: false, reason: 'No active task contract found.' };
    }
    if (task.phase === 'completed') {
      return { ok: true, reason: 'Task already completed.' };
    }
    if (task.phase === 'blocked') {
      return {
        ok: false,
        reason: task.blockerReason ?? 'Task is blocked and cannot complete.',
      };
    }

    if (
      task.intent === 'answer' ||
      task.intent === 'research' ||
      task.intent === 'review'
    ) {
      const res = this.transitionPhase('completed', reason, task.promptId);
      return { ok: res.ok, reason: res.reason ?? reason };
    }

    if (task.intent === 'planning') {
      if (
        task.authorizedWriteScope === 'none' &&
        task.modifiedFiles.length > 0
      ) {
        return {
          ok: false,
          reason:
            'Planning task recorded unexpected source modifications and cannot complete cleanly.',
        };
      }
      const res = this.transitionPhase('completed', reason, task.promptId);
      return { ok: res.ok, reason: res.reason ?? reason };
    }

    if (task.intent === 'automation') {
      // Every distinct operational command must succeed on its latest attempt.
      const latestByOp = new Map<string, OperationResultRecord>();
      for (const op of task.operationResults) {
        latestByOp.set(op.operationKey, op);
      }
      const failedOp = [...latestByOp.values()].find((op) => !op.succeeded);
      if (failedOp) {
        const status = failedOp.status ?? 'failed';
        const detail = `${failedOp.command}${failedOp.exitCode !== undefined && failedOp.exitCode !== null ? `, exit=${failedOp.exitCode}` : ''}`;
        if (status === 'pending') {
          return {
            ok: false,
            reason: `Operational command still pending (${detail}); wait for its outcome or report a blocker before completing.`,
          };
        }
        if (status === 'rejected') {
          return {
            ok: false,
            reason: `Operational command rejected (${detail}); obtain authorization or report a blocker before completing.`,
          };
        }
        return {
          ok: false,
          reason: `Operational command failed (${detail}); resolve via retry or report a blocker before completing.`,
        };
      }
      const latestVerification = task.verificationResults.at(-1);
      if (latestVerification && !latestVerification.passed) {
        return {
          ok: false,
          reason: `Latest verification failed (${latestVerification.command}); resolve failure or report a blocker before completing.`,
        };
      }
      const res = this.transitionPhase('completed', reason, task.promptId);
      return { ok: res.ok, reason: res.reason ?? reason };
    }

    // implementation / debugging
    if (
      task.modifiedFiles.length === 0 &&
      task.lastMutationAtMs === undefined
    ) {
      return {
        ok: false,
        reason: `Task intent '${task.intent}' has not modified any files yet.`,
      };
    }

    const requiredCats =
      task.requiredVerificationCategories.length > 0
        ? task.requiredVerificationCategories
        : (['test'] as VerificationCategory[]);
    const missingCategories: VerificationCategory[] = [];
    const failedCategories: VerificationCategory[] = [];
    const targetedOnlyCategories: VerificationCategory[] = [];

    for (const category of requiredCats) {
      const matchingPostMutation = task.verificationResults.filter(
        (v) =>
          v.qualifiesAsVerification !== false &&
          v.stale !== true &&
          (v.mutationEpoch === undefined ||
            v.mutationEpoch >= task.mutationEpoch) &&
          (v.categories?.includes(category) ?? false) &&
          (task.lastMutationAtMs === undefined ||
            v.atMs >= task.lastMutationAtMs),
      );
      const latestForCat = matchingPostMutation.at(-1);
      if (!latestForCat) {
        missingCategories.push(category);
      } else if (!latestForCat.passed) {
        failedCategories.push(category);
      } else if (latestForCat.scope === 'targeted') {
        const hasFreshFullPass = matchingPostMutation.some(
          (v) => v.passed && v.scope !== 'targeted',
        );
        if (!hasFreshFullPass) {
          targetedOnlyCategories.push(category);
        }
      }
    }

    if (failedCategories.length > 0) {
      return {
        ok: false,
        reason: `Required verification failed after the final mutation: ${failedCategories.join(', ')}.`,
      };
    }
    if (missingCategories.length > 0) {
      return {
        ok: false,
        reason: `Missing required post-mutation verification evidence for: ${missingCategories.join(', ')}.`,
      };
    }
    if (targetedOnlyCategories.length > 0) {
      return {
        ok: false,
        reason: `Only targeted verification passed after the final mutation for: ${targetedOnlyCategories.join(', ')}; run full verification before completing.`,
      };
    }

    const res = this.transitionPhase('completed', reason, task.promptId);
    return { ok: res.ok, reason: res.reason ?? reason };
  }

  /**
   * Synchronizes the active task's `authorizedWriteScope` with a runtime
   * approval mode change. Never grants permissions beyond runtime policy.
   */
  syncApprovalMode(approvalMode: ApprovalMode): void {
    const task = this.getActiveTask();
    if (!task) return;
    task.authorizedWriteScope = deriveAuthorizedWriteScope(
      task.intent,
      approvalMode,
    );
    task.updatedAtMs = Date.now();
  }

  /**
   * Attempts a validated phase transition on the active (or specified) task.
   */
  transitionPhase(
    to: ExecutionPhase,
    reason: string,
    promptId?: string,
  ): {
    ok: boolean;
    from?: ExecutionPhase;
    to?: ExecutionPhase;
    reason?: string;
  } {
    const task = promptId ? this.tasks.get(promptId) : this.getActiveTask();
    if (!task) {
      return { ok: false, reason: 'No active task contract found.' };
    }
    const from = task.phase;
    if (from === to) {
      return { ok: true, from, to, reason };
    }

    const allowed = ALLOWED_PHASE_TRANSITIONS[from];
    if (!allowed.includes(to)) {
      const rejectReason = `Invalid transition from '${from}' to '${to}': ${reason}`;
      debugLogger.warn(
        `[TaskExecution] rejected invalid transition task=${task.taskId} ${from}->${to}: ${reason}`,
      );
      this.emit({
        type: 'invalid_transition',
        taskId: task.taskId,
        promptId: task.promptId,
        from,
        to,
        reason: rejectReason,
      });
      return { ok: false, from, to, reason: rejectReason };
    }

    const now = Date.now();
    task.phase = to;
    task.updatedAtMs = now;
    if (to === 'blocked') {
      task.blockerReason = reason;
    } else if (from === 'blocked') {
      task.blockerReason = undefined;
    }
    task.phaseHistory.push({ from, to, reason, timestampMs: now });
    if (task.phaseHistory.length > MAX_PHASE_HISTORY) {
      task.phaseHistory = task.phaseHistory.slice(-MAX_PHASE_HISTORY);
    }

    debugLogger.debug(
      `[TaskExecution] phase task=${task.taskId} ${from}->${to}: ${reason}`,
    );
    this.emit({
      type: 'phase_transition',
      taskId: task.taskId,
      promptId: task.promptId,
      from,
      to,
      reason,
    });
    return { ok: true, from, to, reason };
  }

  /**
   * Records a genuine unresolved technical question and, if within bounds,
   * grants a bounded research budget extension.
   */
  recordUnresolvedQuestion(
    question: string,
    reason: string,
    promptId?: string,
  ): boolean {
    const task = promptId ? this.tasks.get(promptId) : this.getActiveTask();
    if (!task) return false;
    const now = Date.now();
    const cleanQ = truncateText(question, 300);
    const cleanR = truncateText(reason, 300);
    if (!cleanQ) return false;

    const alreadyRecorded = task.unresolvedQuestions.some(
      (q) => q.question.toLowerCase() === cleanQ.toLowerCase(),
    );
    if (!alreadyRecorded) {
      task.unresolvedQuestions.push({
        question: cleanQ,
        reason: cleanR,
        recordedAtMs: now,
      });
      this.markProgress(task, `Recorded unresolved question: ${cleanQ}`, now);
    }

    const budget = task.researchBudget;
    if (budget.justifiedExtensions < budget.maxJustifiedExtensions) {
      const extension = budget.complexity === 'small' ? 3 : 5;
      budget.justifiedExtensions++;
      budget.softDiscoveryLimit += extension;
      budget.hardDiscoveryLimit += extension;
      budget.unproductiveDiscoveryStreak = 0;
      task.updatedAtMs = now;
      this.emit({
        type: 'research_extension',
        taskId: task.taskId,
        promptId: task.promptId,
        question: cleanQ,
        newSoftLimit: budget.softDiscoveryLimit,
        newHardLimit: budget.hardDiscoveryLimit,
      });
      return true;
    }

    return false;
  }

  /**
   * Marks a tool call as started/in-flight so long-running commands, builds,
   * tests, or user approvals are never misclassified as stalled.
   */
  recordToolStart(
    callId: string,
    toolName: string,
    args?: Record<string, unknown>,
    options?: {
      promptId?: string;
      capability?: string;
      toolKind?: Kind;
      toolAnnotations?: {
        readOnlyHint?: boolean;
        trustedReadOnly?: boolean;
      } | null;
      isMcpTool?: boolean;
      isDiscoveredTool?: boolean;
      trustedReadOnly?: boolean;
      operationKey?: string;
    },
  ): void {
    const now = Date.now();
    this.activeToolCalls.set(callId, { toolName, startedAtMs: now });
    this.pendingToolCalls.set(callId, {
      toolName,
      args,
      startedAtMs: now,
      capability: options?.capability,
      toolKind: options?.toolKind,
      toolAnnotations: options?.toolAnnotations,
      isMcpTool: options?.isMcpTool,
      isDiscoveredTool: options?.isDiscoveredTool,
      trustedReadOnly: options?.trustedReadOnly,
      operationKey: options?.operationKey,
      promptId: options?.promptId,
    });

    // Track in-flight external/shell operations as pending so automation
    // completion cannot succeed while a required operation is outstanding.
    // The pending record is serialized with the task, so the invariant
    // survives compression/restoration; the final outcome supersedes it.
    const capability = resolveOutcomeCapability({
      toolName,
      args,
      success: true,
      capability: options?.capability,
      toolKind: options?.toolKind,
      toolAnnotations: options?.toolAnnotations,
      isMcpTool: options?.isMcpTool,
      isDiscoveredTool: options?.isDiscoveredTool,
      trustedReadOnly: options?.trustedReadOnly,
      operationKey: options?.operationKey,
    });
    if (
      capability === 'external_mutation' ||
      capability === 'shell_execution'
    ) {
      const task =
        (options?.promptId ? this.tasks.get(options.promptId) : undefined) ??
        this.getActiveTask();
      if (task) {
        const isShell =
          toolName === SHELL_TOOL_NAME || toolName === EXECUTE_TOOL_NAME;
        const commandLabel = isShell
          ? typeof args?.['command'] === 'string'
            ? args['command']
            : typeof args?.['code'] === 'string'
              ? args['code']
              : toolName
          : toolName;
        const parsedSegs = isShell ? parseShellSegments(commandLabel) : null;
        const operationKey =
          options?.operationKey?.trim() ||
          (isShell
            ? normalizeOperationKey(commandLabel, parsedSegs?.[0]?.executable)
            : deriveGenericOperationKey({
                toolName,
                args,
                success: true,
                operationKey: options?.operationKey,
              }));
        this.pendingOperations.set(callId, {
          operationKey,
          promptId: task.promptId,
          startedAtMs: now,
        });
        task.operationResults.push({
          command: truncateText(commandLabel, 200) || toolName,
          operationKey,
          toolName,
          capability,
          callId,
          executable: parsedSegs?.[0]?.executable,
          succeeded: false,
          status: 'pending',
          startedAtMs: now,
          atMs: now,
        });
        if (task.operationResults.length > MAX_TRACKED_OPERATIONS) {
          task.operationResults = task.operationResults.slice(
            -MAX_TRACKED_OPERATIONS,
          );
        }
        task.updatedAtMs = now;
      }
    }

    const task = this.getActiveTask();
    if (task && toolName === AGENT_TOOL_NAME) {
      const agentName =
        typeof args?.['agent_name'] === 'string'
          ? args['agent_name']
          : 'subagent';
      task.delegatedInvestigations.push({
        agentName,
        status: 'running',
        startedAtMs: now,
      });
      task.updatedAtMs = now;
    }
  }

  /**
   * Correlates a returning tool response by `callId` (used when `processTurn`
   * receives `functionResponse` parts).
   */
  consumePendingToolCall(callId: string) {
    const entry = this.pendingToolCalls.get(callId);
    if (entry) {
      this.pendingToolCalls.delete(callId);
    }
    this.activeToolCalls.delete(callId);
    return entry;
  }

  /**
   * Records a completed tool outcome and updates discovery budget, progress
   * state, write failures, verification results, and phase transitions.
   */
  recordToolOutcome(input: ToolOutcomeInput, promptId?: string): void {
    const now = Date.now();
    let pendingStartedAtMs = input.startedAtMs;
    if (input.callId) {
      const callId = input.callId;
      this.activeToolCalls.delete(callId);
      this.pendingToolCalls.delete(callId);
      const pendingOp = this.pendingOperations.get(callId);
      if (pendingOp) {
        pendingStartedAtMs = pendingStartedAtMs ?? pendingOp.startedAtMs;
        if (!input.operationKey) {
          input = { ...input, operationKey: pendingOp.operationKey };
        }
        this.pendingOperations.delete(callId);
      }
    }

    const task =
      (promptId ? this.tasks.get(promptId) : undefined) ?? this.getActiveTask();
    if (!task) return;

    const toolName = input.toolName;
    const args = input.args;

    // 1. Subagent delegation outcome.
    if (toolName === AGENT_TOOL_NAME) {
      const agentName =
        typeof args?.['agent_name'] === 'string'
          ? args['agent_name']
          : 'subagent';
      const entry = [...task.delegatedInvestigations]
        .reverse()
        .find((d) => d.status === 'running' && d.agentName === agentName);
      if (entry) {
        entry.status = input.success ? 'completed' : 'failed';
        entry.finishedAtMs = now;
        entry.summary = input.error
          ? truncateText(input.error, 240)
          : input.resultText
            ? truncateText(input.resultText, 240)
            : undefined;
      }
      if (input.success) {
        this.markProgress(
          task,
          `Subagent '${agentName}' completed investigation.`,
          now,
        );
        // Only validated structured investigator JSON reports qualify for
        // bounded research extensions; arbitrary prose is never parsed.
        const findings = extractStructuredInvestigatorFindings(
          input.resultText,
        );
        if (findings && findings.unresolvedQuestions.length > 0) {
          for (const question of findings.unresolvedQuestions) {
            const alreadyRecorded = task.unresolvedQuestions.some(
              (q) => q.question.toLowerCase() === question.toLowerCase(),
            );
            if (!alreadyRecorded) {
              this.recordUnresolvedQuestion(
                question,
                findings.scopeNote ??
                  `Reported by '${agentName}' structured investigation output.`,
                task.promptId,
              );
            }
          }
        }
      }
      // Explicitly correlated subagent external operations are recorded on
      // the parent task; success is never inferred from result text.
      if (input.operationKey) {
        const status = deriveOperationStatus(input, input.success);
        const succeeded = input.success && status === 'succeeded';
        task.operationResults.push({
          command: truncateText(`${toolName}:${agentName}`, 200),
          operationKey: normalizeOperationKey(input.operationKey),
          toolName,
          capability: input.capability ?? 'external_mutation',
          callId: input.callId,
          succeeded,
          status,
          error: succeeded
            ? undefined
            : truncateText(input.error ?? 'Subagent operation failed', 200),
          startedAtMs: pendingStartedAtMs,
          atMs: now,
        });
        if (task.operationResults.length > MAX_TRACKED_OPERATIONS) {
          task.operationResults = task.operationResults.slice(
            -MAX_TRACKED_OPERATIONS,
          );
        }
      }
      return;
    }

    // 2. Write / edit tool outcomes.
    if (WRITE_TOOL_NAMES.has(toolName)) {
      const target = extractTargetPath(args);
      this.emit({
        type: 'write_outcome',
        taskId: task.taskId,
        promptId: task.promptId,
        toolName,
        target,
        success: input.success,
        error: input.error,
      });

      if (input.success) {
        if (target && !task.modifiedFiles.includes(target)) {
          task.modifiedFiles.push(target);
          if (task.modifiedFiles.length > MAX_TRACKED_FILES) {
            task.modifiedFiles = task.modifiedFiles.slice(-MAX_TRACKED_FILES);
          }
        }
        // Any mutation invalidates earlier verification evidence (flag explicitly
        // and advance monotonic mutationEpoch to block late-arriving pre-edit runs).
        task.lastMutationAtMs = now;
        task.mutationEpoch = (task.mutationEpoch ?? 0) + 1;
        task.lastSuccessfulVerificationAtMs = undefined;
        for (const record of task.verificationResults) {
          record.stale = true;
        }
        task.researchBudget.unproductiveDiscoveryStreak = 0;
        if (
          task.phase === 'classification' ||
          task.phase === 'research' ||
          task.phase === 'strategy' ||
          task.phase === 'verification'
        ) {
          this.transitionPhase(
            'implementation',
            `Applied edit via ${toolName}${target ? ` on ${target}` : ''}.`,
            task.promptId,
          );
        }
        this.markProgress(
          task,
          `Modified ${target ?? 'file'} via ${toolName}.`,
          now,
        );
      } else {
        const errorText = truncateText(input.error ?? 'Write failed', 240);
        const existingFailure = task.failedWriteAttempts.find(
          (f) =>
            f.toolName === toolName &&
            f.target === target &&
            f.error === errorText,
        );
        if (existingFailure) {
          existingFailure.count++;
          existingFailure.lastAtMs = now;
        } else {
          task.failedWriteAttempts.push({
            toolName,
            target,
            error: errorText,
            count: 1,
            lastAtMs: now,
          });
          if (task.failedWriteAttempts.length > MAX_TRACKED_FAILURES) {
            task.failedWriteAttempts =
              task.failedWriteAttempts.slice(-MAX_TRACKED_FAILURES);
          }
        }
        task.turnsSinceProgress++;
        task.updatedAtMs = now;
      }
      return;
    }

    // 3. Planning tool outcomes.
    if (PLANNING_TOOL_NAMES.has(toolName) && input.success) {
      if (task.phase === 'classification' || task.phase === 'research') {
        this.transitionPhase(
          'strategy',
          `Plan/todos updated via ${toolName}.`,
          task.promptId,
        );
      }
      this.markProgress(task, `Updated plan/state via ${toolName}.`, now);
      return;
    }

    // 4. Shell / execution / verify tools (evidence-based verification, automation
    //    outcome tracking, and shell-mutation invalidation).
    if (
      toolName === SHELL_TOOL_NAME ||
      toolName === EXECUTE_TOOL_NAME ||
      toolName === VERIFY_TOOL_NAME
    ) {
      const command =
        toolName === VERIFY_TOOL_NAME && input.verificationCommand
          ? input.verificationCommand
          : typeof args?.['command'] === 'string'
            ? args['command']
            : typeof args?.['command_override'] === 'string'
              ? args['command_override']
              : typeof args?.['code'] === 'string'
                ? args['code']
                : toolName;
      const exitCode = input.exitCode;
      const isBackground =
        args?.['is_background'] === true || input.status === 'pending';
      const status: OperationStatus = isBackground
        ? 'pending'
        : deriveOperationStatus(
            input,
            input.success &&
              (exitCode === undefined || exitCode === null || exitCode === 0),
          );
      const succeeded =
        !isBackground &&
        status === 'succeeded' &&
        input.success &&
        (exitCode === undefined || exitCode === null || exitCode === 0);

      const parsedSegs = parseShellSegments(command);
      const primaryExec = parsedSegs?.[0]?.executable;
      // Explicit (or start-time-injected) keys win for retry correlation;
      // otherwise the normalized command makes retries of the same command
      // correlate deterministically.
      const opKey = input.operationKey?.trim()
        ? normalizeOperationKey(input.operationKey)
        : normalizeOperationKey(command, primaryExec);

      // Record structured operational outcome for every shell/execute command.
      task.operationResults.push({
        command: truncateText(command, 200),
        operationKey: opKey,
        toolName,
        capability:
          toolName === SHELL_TOOL_NAME || toolName === VERIFY_TOOL_NAME
            ? 'shell_execution'
            : resolveOutcomeCapability(input),
        callId: input.callId,
        executable: primaryExec,
        exitCode,
        succeeded,
        status,
        error: succeeded
          ? undefined
          : isBackground
            ? undefined
            : truncateText(
                input.error ??
                  (exitCode !== undefined && exitCode !== null
                    ? `Exited with code ${exitCode}`
                    : 'Command failed'),
                200,
              ),
        startedAtMs: pendingStartedAtMs,
        atMs: now,
      });
      if (task.operationResults.length > MAX_TRACKED_OPERATIONS) {
        task.operationResults = task.operationResults.slice(
          -MAX_TRACKED_OPERATIONS,
        );
      }

      const verification =
        toolName === VERIFY_TOOL_NAME &&
        input.verificationCategories &&
        input.verificationCategories.length > 0
          ? {
              qualifiesAsVerification: true,
              categories: input.verificationCategories,
              executable: primaryExec,
              args: parsedSegs?.[0]?.args,
            }
          : toolName === SHELL_TOOL_NAME || toolName === VERIFY_TOOL_NAME
            ? analyzeVerificationCommand(command)
            : {
                qualifiesAsVerification: false,
                categories: [] as VerificationCategory[],
              };

      if (verification.qualifiesAsVerification && !isBackground) {
        const passed = succeeded;
        const recordedEpoch =
          input.verificationMutationEpoch ?? task.mutationEpoch ?? 0;
        const isStaleFromPriorEpoch = recordedEpoch < (task.mutationEpoch ?? 0);
        const scope = input.verificationScope;
        const summaryLimit = toolName === VERIFY_TOOL_NAME ? 900 : 200;
        const boundedCommand = truncateText(command, 200);
        task.verificationResults.push({
          command: boundedCommand,
          executable: verification.executable,
          args: verification.args,
          cwd: input.cwd,
          exitCode,
          categories: verification.categories,
          scope,
          mutationEpoch: recordedEpoch,
          failureCount: input.verificationFailureCount,
          failureFingerprint: input.verificationFailureFingerprint,
          qualifiesAsVerification: true,
          stale: isStaleFromPriorEpoch ? true : undefined,
          passed,
          summary: input.error
            ? truncateText(input.error, summaryLimit)
            : input.resultText
              ? truncateText(input.resultText, summaryLimit)
              : undefined,
          atMs: now,
        });
        if (task.verificationResults.length > MAX_TRACKED_VERIFICATIONS) {
          task.verificationResults = task.verificationResults.slice(
            -MAX_TRACKED_VERIFICATIONS,
          );
        }
        this.emit({
          type: 'verification_outcome',
          taskId: task.taskId,
          promptId: task.promptId,
          command: boundedCommand,
          passed,
          categories: verification.categories,
          scope,
          mutationEpoch: recordedEpoch,
          failureCount: input.verificationFailureCount,
          failureFingerprint: input.verificationFailureFingerprint,
        });
        if (!isStaleFromPriorEpoch) {
          if (passed) {
            task.lastSuccessfulVerificationAtMs = now;
          } else {
            task.lastSuccessfulVerificationAtMs = undefined;
          }
        }
        if (
          (task.modifiedFiles.length > 0 ||
            task.lastMutationAtMs !== undefined) &&
          task.phase === 'implementation'
        ) {
          this.transitionPhase(
            'verification',
            `Running verification: ${truncateText(command, 80)}.`,
            task.promptId,
          );
        }
        this.markProgress(
          task,
          `Verification ${passed ? 'passed' : 'failed'} (${verification.categories.join(', ')}${scope ? `, ${scope}` : ''}${isStaleFromPriorEpoch ? ', stale' : ''}): ${truncateText(command, 80)}.`,
          now,
        );
        return;
      }

      // Non-verification shell command: check if it could have mutated workspace state.
      const readOnlyCheck =
        toolName === SHELL_TOOL_NAME
          ? analyzeReadOnlyShellCommand(command)
          : { allowed: true, segments: [] };

      if (succeeded) {
        if (!readOnlyCheck.allowed && isMutatingIntent(task.intent)) {
          // Shell mutation invalidates any prior verification evidence (flag
          // explicitly and advance monotonic mutationEpoch).
          task.lastMutationAtMs = now;
          task.mutationEpoch = (task.mutationEpoch ?? 0) + 1;
          task.lastSuccessfulVerificationAtMs = undefined;
          for (const record of task.verificationResults) {
            record.stale = true;
          }
          if (task.phase === 'verification') {
            this.transitionPhase(
              'implementation',
              `Shell mutation invalidated prior verification: ${truncateText(command, 80)}.`,
              task.promptId,
            );
          }
          this.markProgress(
            task,
            `Shell command executed (may mutate state): ${truncateText(command, 80)}.`,
            now,
          );
        } else {
          this.markProgress(
            task,
            `Executed command: ${truncateText(command, 80)}.`,
            now,
          );
        }
      } else {
        task.turnsSinceProgress++;
        task.updatedAtMs = now;
      }
      return;
    }

    // 4b. External side-effecting tools (MCP mutations, project-discovered
    //     subprocess tools, other execute-capable tools): record the actual
    //     execution outcome so automation completion can enforce it. Read-only
    //     lookups classify as read_only and never enter this branch, so an
    //     incidental failed lookup does not block completion.
    {
      const capability = resolveOutcomeCapability(input);
      if (capability === 'external_mutation') {
        const status = deriveOperationStatus(input, input.success);
        const succeeded =
          input.success &&
          status === 'succeeded' &&
          (input.exitCode === undefined ||
            input.exitCode === null ||
            input.exitCode === 0);
        const operationKey = deriveGenericOperationKey(input);
        task.operationResults.push({
          command: truncateText(toolName, 200),
          operationKey,
          toolName,
          capability,
          callId: input.callId,
          exitCode: input.exitCode,
          succeeded,
          status,
          error: succeeded
            ? undefined
            : truncateText(
                input.error ??
                  (status === 'pending'
                    ? 'Operation pending'
                    : 'External operation failed'),
                200,
              ),
          startedAtMs: pendingStartedAtMs,
          atMs: now,
        });
        if (task.operationResults.length > MAX_TRACKED_OPERATIONS) {
          task.operationResults = task.operationResults.slice(
            -MAX_TRACKED_OPERATIONS,
          );
        }
        if (succeeded) {
          this.markProgress(
            task,
            `External operation succeeded via ${toolName}.`,
            now,
          );
        } else {
          task.turnsSinceProgress++;
          task.updatedAtMs = now;
        }
        return;
      }
    }

    // 5. Discovery tools (bounded adaptive research tracking).
    if (DISCOVERY_TOOL_NAMES.has(toolName)) {
      task.researchBudget.discoveryCallsUsed++;

      if (!input.success) {
        task.researchBudget.unproductiveDiscoveryStreak++;
        task.turnsSinceProgress++;
        task.updatedAtMs = now;
        return;
      }

      const fileHints = extractDiscoveredFileHints(
        toolName,
        args,
        input.resultText,
      );
      const newlyDiscovered = fileHints.filter(
        (f) => !task.discoveredFiles.includes(f),
      );
      for (const f of newlyDiscovered) {
        task.discoveredFiles.push(f);
        if (task.discoveredFiles.length > MAX_TRACKED_FILES) {
          task.discoveredFiles.shift();
        }
      }

      // Operation-level progress tracking (independent of newly discovered paths):
      // - First-time read of a known file or unseen range counts as progress.
      // - Repeated reads of an already-read range (or sub-range after 'full') do not.
      // - read_many_files tracks each individual file header (or include entry).
      // - New search queries count as progress; repeated identical queries without
      //   new discovered files do not.
      let newReadCount = 0;
      let duplicateReadCount = 0;
      const recordFileRead = (filePath: string, rangeKey: string) => {
        const existing = task.readRanges[filePath] ?? [];
        const alreadyCovered =
          existing.includes(rangeKey) ||
          (existing.includes('full') && rangeKey !== 'full');
        if (alreadyCovered) {
          duplicateReadCount++;
          return;
        }
        const nextRanges = [...existing, rangeKey].slice(-MAX_RANGES_PER_FILE);
        task.readRanges[filePath] = nextRanges;
        // Evict oldest file key if readRanges grows beyond cap.
        const keys = Object.keys(task.readRanges);
        if (keys.length > MAX_READ_RANGE_FILES) {
          delete task.readRanges[keys[0]];
        }
        newReadCount++;
      };

      const targetPath = extractTargetPath(args);
      if (toolName === READ_FILE_TOOL_NAME && targetPath) {
        recordFileRead(targetPath, extractReadRangeKey(args));
      } else if (toolName === READ_MANY_FILES_TOOL_NAME) {
        const manyFiles = extractReadManyFilePaths(args, input.resultText);
        if (manyFiles.length > 0) {
          for (const filePath of manyFiles) {
            recordFileRead(filePath, 'full');
          }
        }
      }

      let isNewSearchQuery = false;
      let isDuplicateSearch = false;
      if (
        toolName === GREP_TOOL_NAME ||
        toolName === GLOB_TOOL_NAME ||
        toolName === SESSION_SEARCH_TOOL_NAME
      ) {
        const sig = extractSearchSignature(toolName, args);
        if (task.seenSearchQueries.includes(sig)) {
          isDuplicateSearch = true;
        } else {
          isNewSearchQuery = true;
          task.seenSearchQueries.push(sig);
          if (task.seenSearchQueries.length > MAX_TRACKED_SEARCHES) {
            task.seenSearchQueries.shift();
          }
        }
      }

      const madeNewReadProgress = newReadCount > 0;
      const madeNewSearchProgress =
        isNewSearchQuery &&
        (newlyDiscovered.length > 0 || fileHints.length > 0);
      const madeMeaningfulDiscovery =
        (madeNewReadProgress && duplicateReadCount === 0) ||
        madeNewReadProgress ||
        newlyDiscovered.length > 0 ||
        (madeNewSearchProgress && !isDuplicateSearch);

      if (madeMeaningfulDiscovery) {
        // After a mutating task already has sufficient discovered context and is
        // past its soft budget, additional discovery still advances budget
        // saturation rather than deferring implementation indefinitely.
        if (
          isMutatingIntent(task.intent) &&
          task.modifiedFiles.length === 0 &&
          task.researchBudget.discoveryCallsUsed >
            task.researchBudget.softDiscoveryLimit
        ) {
          task.researchBudget.unproductiveDiscoveryStreak++;
        } else {
          task.researchBudget.unproductiveDiscoveryStreak = 0;
        }
        const summary = madeNewReadProgress
          ? `Read ${newReadCount} unseen file/range(s) via ${toolName}${targetPath ? `: ${targetPath}` : ''}.`
          : `Discovered ${newlyDiscovered.length} new file(s) via ${toolName}: ${newlyDiscovered.slice(0, 3).join(', ')}.`;
        this.markProgress(task, summary, now);
      } else {
        task.researchBudget.unproductiveDiscoveryStreak++;
        task.turnsSinceProgress++;
        task.updatedAtMs = now;
      }
    }
  }

  /**
   * Records a turn that ended with no tool calls (e.g., model continuation).
   */
  recordContinuationWithoutProgress(promptId?: string): void {
    const task = promptId ? this.tasks.get(promptId) : this.getActiveTask();
    if (!task) return;
    if (this.hasActiveToolExecution()) return;
    task.turnsSinceProgress++;
    task.updatedAtMs = Date.now();
  }

  /**
   * Evaluates whether the active task is experiencing semantic stagnation or
   * has exhausted its adaptive research budget.
   *
   * Safety guarantees:
   * - Never triggers while an active tool execution (build/test/shell) or
   *   approval wait is in flight.
   * - Never pushes read-only tasks (`answer`, `research`, `review`, `planning`)
   *   or Plan Mode tasks to edit source files.
   * - Never executes a write operation automatically.
   */
  evaluateProgress(promptId?: string): WatchdogAction {
    const task = promptId ? this.tasks.get(promptId) : this.getActiveTask();
    if (!task) return { kind: 'none' };

    if (task.phase === 'completed' || task.phase === 'blocked') {
      return { kind: 'none' };
    }

    // Never flag legitimate in-flight builds, tests, shells, or approvals.
    if (this.hasActiveToolExecution()) {
      return { kind: 'none' };
    }

    const budget = task.researchBudget;
    const isMutating = isMutatingIntent(task.intent);
    const canEditWorkspace =
      isMutating && task.authorizedWriteScope === 'workspace';
    const hasModifiedFiles = task.modifiedFiles.length > 0;

    // 1. Repeated identical write failure detection (exact-retry guard).
    const repeatedWriteFailure = task.failedWriteAttempts.find(
      (f) => f.count >= 2,
    );
    if (repeatedWriteFailure) {
      const reason = `Repeated failed write via ${repeatedWriteFailure.toolName}${repeatedWriteFailure.target ? ` on ${repeatedWriteFailure.target}` : ''} (${repeatedWriteFailure.count}x): ${repeatedWriteFailure.error}`;
      return this.buildWatchdogAction(
        task,
        reason,
        `Do not retry the same failing write unchanged. Diagnose the error (${repeatedWriteFailure.error}), choose a materially different approach, or report a clear blocker.`,
      );
    }

    // 2. Hard research budget exhausted without entering implementation / completing.
    if (
      budget.discoveryCallsUsed >= budget.hardDiscoveryLimit &&
      !hasModifiedFiles
    ) {
      const reason = canEditWorkspace
        ? `Research budget exhausted (${budget.discoveryCallsUsed}/${budget.hardDiscoveryLimit} discovery calls) without beginning implementation.`
        : `Research budget exhausted (${budget.discoveryCallsUsed}/${budget.hardDiscoveryLimit} discovery calls) without concluding.`;
      const message = this.formatBlockerMessage(task, reason);
      this.transitionPhase('blocked', reason, task.promptId);
      task.watchdogInterventions++;
      this.emit({
        type: 'watchdog_intervention',
        taskId: task.taskId,
        promptId: task.promptId,
        phase: task.phase,
        action: 'block',
        reason,
        interventionCount: task.watchdogInterventions,
      });
      return { kind: 'block', reason, message };
    }

    // 3. Semantic research stagnation (repeated reads/searches/soft-budget drift).
    const stagnatedDiscovery =
      budget.unproductiveDiscoveryStreak >= budget.stagnationThreshold;
    const pastSoftBudgetWithoutEdit =
      canEditWorkspace &&
      !hasModifiedFiles &&
      (task.phase === 'research' || task.phase === 'strategy') &&
      budget.discoveryCallsUsed >= budget.softDiscoveryLimit;

    if (stagnatedDiscovery || pastSoftBudgetWithoutEdit) {
      const reason = pastSoftBudgetWithoutEdit
        ? `Adaptive research budget reached (${budget.discoveryCallsUsed}/${budget.softDiscoveryLimit} soft discovery calls) for an implementation task with ${task.discoveredFiles.length} file(s) discovered and no edits yet.`
        : `Semantic research stagnation detected (${budget.unproductiveDiscoveryStreak} consecutive discovery operations without new task-relevant findings).`;

      const guidance = canEditWorkspace
        ? `Transition out of '${task.phase}' into strategy/implementation using the files already discovered (${task.discoveredFiles.slice(0, 8).join(', ') || 'none listed'}), OR explicitly state the single unresolved technical question/blocker that prevents editing.`
        : `Synthesize your findings and answer the user's request based on observed evidence (${task.discoveredFiles.slice(0, 8).join(', ') || 'none listed'}), OR state the exact blocker and remaining unknown.`;

      return this.buildWatchdogAction(task, reason, guidance);
    }

    // 4. Repeated model continuations without measurable progress.
    if (task.turnsSinceProgress >= 4 && !hasModifiedFiles) {
      const reason = `No meaningful progress recorded for ${task.turnsSinceProgress} consecutive turn(s) in phase '${task.phase}'.`;
      const guidance = canEditWorkspace
        ? `Stop expanding read-only context. Either make the requested change within authorized scope or report the concrete blocker preventing progress.`
        : `Stop looping without new findings. Summarize observed evidence and conclude, or report the concrete blocker.`;
      return this.buildWatchdogAction(task, reason, guidance);
    }

    return { kind: 'none' };
  }

  private buildWatchdogAction(
    task: TaskContract,
    reason: string,
    guidance: string,
  ): WatchdogAction {
    task.watchdogInterventions++;
    task.updatedAtMs = Date.now();

    if (task.watchdogInterventions > task.maxWatchdogInterventions) {
      const blockReason = `${reason} Recovery exhausted after ${task.watchdogInterventions - 1} corrective intervention(s).`;
      this.transitionPhase('blocked', blockReason, task.promptId);
      this.emit({
        type: 'watchdog_intervention',
        taskId: task.taskId,
        promptId: task.promptId,
        phase: task.phase,
        action: 'block',
        reason: blockReason,
        interventionCount: task.watchdogInterventions,
      });
      return {
        kind: 'block',
        reason: blockReason,
        message: this.formatBlockerMessage(task, blockReason),
      };
    }

    // Reset streak slightly after nudging so the model gets one clean turn to act.
    task.researchBudget.unproductiveDiscoveryStreak = Math.max(
      0,
      task.researchBudget.unproductiveDiscoveryStreak - 2,
    );
    task.turnsSinceProgress = 0;

    this.emit({
      type: 'watchdog_intervention',
      taskId: task.taskId,
      promptId: task.promptId,
      phase: task.phase,
      action: 'nudge',
      reason,
      interventionCount: task.watchdogInterventions,
    });

    const message = [
      `System [Execution Watchdog]: ${reason}`,
      `- Task intent: ${task.intent} | Phase: ${task.phase} | Authorized write scope: ${task.authorizedWriteScope}`,
      `- Objective: ${truncateText(task.objective, 240)}`,
      `- Last meaningful progress: ${task.lastMeaningfulProgressSummary}`,
      `- Required next step: ${guidance}`,
    ].join('\n');

    return { kind: 'nudge', reason, message };
  }

  private formatBlockerMessage(task: TaskContract, reason: string): string {
    return [
      `Task execution stopped in phase 'blocked'.`,
      `Reason: ${reason}`,
      `Objective: ${truncateText(task.objective, 240)}`,
      `Intent: ${task.intent} | Authorized write scope: ${task.authorizedWriteScope}`,
      `Discovered files (${task.discoveredFiles.length}): ${task.discoveredFiles.slice(0, 10).join(', ') || 'none'}`,
      `Modified files (${task.modifiedFiles.length}): ${task.modifiedFiles.slice(0, 10).join(', ') || 'none'}`,
      `Last meaningful progress: ${task.lastMeaningfulProgressSummary}`,
    ].join('\n');
  }

  private markProgress(
    task: TaskContract,
    summary: string,
    nowMs: number,
  ): void {
    task.lastMeaningfulProgressAtMs = nowMs;
    task.lastMeaningfulProgressSummary = truncateText(summary, 280);
    task.turnsSinceProgress = 0;
    task.updatedAtMs = nowMs;
  }

  /**
   * Produces a concise prompt context summary for `PromptProvider` (no private
   * chain-of-thought, safe for model context).
   */
  formatContextSummary(promptId?: string): string {
    const task = promptId ? this.tasks.get(promptId) : this.getActiveTask();
    if (!task) return '';

    const budget = task.researchBudget;
    let verificationStatus: string;
    const latestRun = task.verificationResults.at(-1);
    const freshRuns = task.verificationResults.filter(
      (v) =>
        v.qualifiesAsVerification !== false &&
        v.stale !== true &&
        (v.mutationEpoch === undefined ||
          v.mutationEpoch >= (task.mutationEpoch ?? 0)) &&
        (task.lastMutationAtMs === undefined ||
          v.atMs >= task.lastMutationAtMs),
    );
    const requiredCats =
      task.requiredVerificationCategories.length > 0
        ? task.requiredVerificationCategories
        : [];
    if (requiredCats.length > 0 && isMutatingIntent(task.intent)) {
      const failedCats: string[] = [];
      const missingCats: string[] = [];
      const targetedCats: string[] = [];
      for (const cat of requiredCats) {
        const matches = freshRuns.filter((v) => v.categories?.includes(cat));
        const latest = matches.at(-1);
        if (!latest) {
          missingCats.push(cat);
        } else if (!latest.passed) {
          failedCats.push(cat);
        } else if (
          latest.scope === 'targeted' &&
          !matches.some((v) => v.passed && v.scope !== 'targeted')
        ) {
          targetedCats.push(cat);
        }
      }
      if (failedCats.length > 0) {
        verificationStatus = `failed (${failedCats.join(', ')})`;
      } else if (targetedCats.length > 0) {
        verificationStatus = `targeted only (full required: ${targetedCats.join(', ')})`;
      } else if (missingCats.length > 0) {
        verificationStatus =
          task.modifiedFiles.length > 0 || task.lastMutationAtMs !== undefined
            ? `pending post-mutation verification (${missingCats.join(', ')})`
            : 'not yet run';
      } else {
        verificationStatus = 'passed (current)';
      }
    } else if (freshRuns.at(-1)?.passed === false) {
      verificationStatus = `failed (${freshRuns.at(-1)!.command})`;
    } else if (freshRuns.at(-1)?.passed === true) {
      verificationStatus =
        freshRuns.at(-1)!.scope === 'targeted'
          ? 'passed (targeted)'
          : 'passed (current)';
    } else if (latestRun?.passed === false) {
      verificationStatus = `failed (stale: ${latestRun.command})`;
    } else if (task.modifiedFiles.length > 0) {
      verificationStatus = 'pending post-mutation verification';
    } else {
      verificationStatus = 'not yet run';
    }

    const lines = [
      `task_id: ${task.taskId}`,
      `intent: ${task.intent}`,
      `phase: ${task.phase}`,
      `authorized_write_scope: ${task.authorizedWriteScope}`,
      `complexity: ${budget.complexity}`,
      `research_budget: ${budget.discoveryCallsUsed}/${budget.softDiscoveryLimit} soft (${budget.hardDiscoveryLimit} hard)`,
      `objective: ${truncateText(task.objective, 320)}`,
      `acceptance_criteria: ${task.acceptanceCriteria.slice(0, 4).join(' | ')}`,
      `required_verification: ${task.requiredVerification.slice(0, 3).join(' | ')}`,
      ...(task.requiredVerificationCategories.length > 0
        ? [
            `required_verification_categories: ${task.requiredVerificationCategories.join(', ')}`,
          ]
        : []),
      `verification_status: ${verificationStatus}`,
      `last_progress: ${task.lastMeaningfulProgressSummary}`,
    ];
    if (task.discoveredFiles.length > 0) {
      lines.push(
        `discovered_files: ${task.discoveredFiles.slice(0, 12).join(', ')}`,
      );
    }
    if (task.modifiedFiles.length > 0) {
      lines.push(
        `modified_files: ${task.modifiedFiles.slice(0, 12).join(', ')}`,
      );
    }
    if (task.unresolvedQuestions.length > 0) {
      lines.push(
        `unresolved_questions: ${task.unresolvedQuestions
          .slice(-3)
          .map((q) => q.question)
          .join(' | ')}`,
      );
    }
    if (task.blockerReason) {
      lines.push(`blocker: ${task.blockerReason}`);
    }
    return lines.join('\n');
  }

  /**
   * Serializes the active task contract into a deterministic XML envelope for
   * context compression and session continuation.
   */
  serializeStateBlock(promptId?: string): string {
    const task = promptId ? this.tasks.get(promptId) : this.getActiveTask();
    if (!task) return '';
    return serializeTaskContractBlock(task);
  }

  /**
   * Restores a serialized `<task_execution_state>` block from compressed history
   * or resumed session data while strictly clamping `authorizedWriteScope` to
   * the current runtime approval mode.
   */
  restoreFromText(
    text: string,
    currentApprovalMode: ApprovalMode = ApprovalMode.DEFAULT,
  ): TaskContract | undefined {
    const parsed = parseTaskContractBlock(text);
    if (!parsed) return undefined;

    const runtimeAllowed = deriveAuthorizedWriteScope(
      parsed.intent,
      currentApprovalMode,
    );
    parsed.authorizedWriteScope = clampWriteScope(
      parsed.authorizedWriteScope,
      runtimeAllowed,
    );
    parsed.updatedAtMs = Date.now();

    this.tasks.set(parsed.promptId, parsed);
    this.activePromptId = parsed.promptId;
    return parsed;
  }

  /**
   * Clears in-memory tasks (e.g., on full chat reset).
   */
  reset(): void {
    this.tasks.clear();
    this.activePromptId = undefined;
    this.activeToolCalls.clear();
    this.pendingToolCalls.clear();
    this.pendingOperations.clear();
  }

  private cloneContract(contract: TaskContract): TaskContract {
    return {
      ...contract,
      nonGoals: [...contract.nonGoals],
      acceptanceCriteria: [...contract.acceptanceCriteria],
      requiredVerification: [...contract.requiredVerification],
      requiredVerificationCategories: [
        ...contract.requiredVerificationCategories,
      ],
      researchBudget: { ...contract.researchBudget },
      discoveredFiles: [...contract.discoveredFiles],
      readRanges: Object.fromEntries(
        Object.entries(contract.readRanges).map(([k, v]) => [k, [...v]]),
      ),
      seenSearchQueries: [...contract.seenSearchQueries],
      modifiedFiles: [...contract.modifiedFiles],
      failedWriteAttempts: contract.failedWriteAttempts.map((f) => ({ ...f })),
      verificationResults: contract.verificationResults.map((v) => ({
        ...v,
        ...(v.args ? { args: [...v.args] } : {}),
        ...(v.categories ? { categories: [...v.categories] } : {}),
      })),
      operationResults: contract.operationResults.map((o) => ({ ...o })),
      unresolvedQuestions: contract.unresolvedQuestions.map((q) => ({ ...q })),
      delegatedInvestigations: contract.delegatedInvestigations.map((d) => ({
        ...d,
      })),
      phaseHistory: contract.phaseHistory.map((p) => ({ ...p })),
    };
  }
}

/**
 * Serializes a TaskContract into a `<task_execution_state>` block.
 */
export function serializeTaskContractBlock(contract: TaskContract): string {
  const boundedReadRanges: Record<string, string[]> = {};
  const rangeKeys = Object.keys(contract.readRanges).slice(
    -MAX_READ_RANGE_FILES,
  );
  for (const key of rangeKeys) {
    const ranges = contract.readRanges[key];
    if (Array.isArray(ranges) && ranges.length > 0) {
      boundedReadRanges[key] = ranges.slice(-MAX_RANGES_PER_FILE);
    }
  }

  const payload = {
    version: 2,
    taskId: contract.taskId,
    promptId: contract.promptId,
    objective: truncateText(contract.objective, 1000),
    intent: contract.intent,
    phase: contract.phase,
    authorizedWriteScope: contract.authorizedWriteScope,
    nonGoals: contract.nonGoals,
    acceptanceCriteria: contract.acceptanceCriteria,
    requiredVerification: contract.requiredVerification,
    requiredVerificationCategories: contract.requiredVerificationCategories,
    researchBudget: contract.researchBudget,
    discoveredFiles: contract.discoveredFiles.slice(-MAX_TRACKED_FILES),
    readRanges: boundedReadRanges,
    seenSearchQueries: contract.seenSearchQueries.slice(-MAX_TRACKED_SEARCHES),
    modifiedFiles: contract.modifiedFiles.slice(-24),
    failedWriteAttempts: contract.failedWriteAttempts.slice(-10),
    verificationResults: contract.verificationResults.slice(-10),
    operationResults: contract.operationResults.slice(-MAX_TRACKED_OPERATIONS),
    unresolvedQuestions: contract.unresolvedQuestions.slice(-10),
    delegatedInvestigations: contract.delegatedInvestigations.slice(-10),
    lastMutationAtMs: contract.lastMutationAtMs,
    mutationEpoch: contract.mutationEpoch ?? 0,
    lastSuccessfulVerificationAtMs: contract.lastSuccessfulVerificationAtMs,
    lastMeaningfulProgressAtMs: contract.lastMeaningfulProgressAtMs,
    lastMeaningfulProgressSummary: contract.lastMeaningfulProgressSummary,
    turnsSinceProgress: contract.turnsSinceProgress,
    watchdogInterventions: contract.watchdogInterventions,
    maxWatchdogInterventions: contract.maxWatchdogInterventions,
    blockerReason: contract.blockerReason,
    phaseHistory: contract.phaseHistory.slice(-12),
    createdAtMs: contract.createdAtMs,
    updatedAtMs: contract.updatedAtMs,
  };
  return `${TASK_STATE_OPEN_TAG}\n${JSON.stringify(payload)}\n${TASK_STATE_CLOSE_TAG}`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseTaskIntent(value: unknown): TaskIntent | undefined {
  switch (value) {
    case 'answer':
    case 'research':
    case 'implementation':
    case 'debugging':
    case 'review':
    case 'planning':
    case 'automation':
      return value;
    default:
      return undefined;
  }
}

function parseExecutionPhase(value: unknown): ExecutionPhase | undefined {
  switch (value) {
    case 'classification':
    case 'research':
    case 'strategy':
    case 'implementation':
    case 'verification':
    case 'completed':
    case 'blocked':
      return value;
    default:
      return undefined;
  }
}

function parseAuthorizedWriteScope(
  value: unknown,
): AuthorizedWriteScope | undefined {
  switch (value) {
    case 'none':
    case 'plan-only':
    case 'workspace':
      return value;
    default:
      return undefined;
  }
}

function readOptionalString(
  record: Record<string, unknown>,
  key: string,
): string | undefined {
  const val = record[key];
  return typeof val === 'string' ? val : undefined;
}

function readFiniteNumber(
  record: Record<string, unknown>,
  key: string,
  fallback: number,
): number {
  const val = record[key];
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function parseFailedWriteAttempts(value: unknown): FailedWriteAttempt[] {
  if (!Array.isArray(value)) return [];
  const items: FailedWriteAttempt[] = [];
  for (const entry of value) {
    if (!isPlainRecord(entry)) continue;
    const toolName = readOptionalString(entry, 'toolName');
    const error = readOptionalString(entry, 'error');
    const count = entry['count'];
    const lastAtMs = entry['lastAtMs'];
    if (
      toolName &&
      error &&
      typeof count === 'number' &&
      Number.isFinite(count) &&
      typeof lastAtMs === 'number' &&
      Number.isFinite(lastAtMs)
    ) {
      items.push({
        toolName,
        target: readOptionalString(entry, 'target'),
        error,
        count,
        lastAtMs,
      });
    }
  }
  return items;
}

function parseVerificationCategories(value: unknown): VerificationCategory[] {
  if (!Array.isArray(value)) return [];
  const valid: VerificationCategory[] = [];
  for (const item of value) {
    if (
      item === 'test' ||
      item === 'build' ||
      item === 'typecheck' ||
      item === 'lint' ||
      item === 'check'
    ) {
      valid.push(item);
    }
  }
  return valid;
}

function parseVerificationResults(value: unknown): VerificationResultRecord[] {
  if (!Array.isArray(value)) return [];
  const items: VerificationResultRecord[] = [];
  for (const entry of value) {
    if (!isPlainRecord(entry)) continue;
    const command = readOptionalString(entry, 'command');
    const passed = entry['passed'];
    const atMs = entry['atMs'];
    if (
      command &&
      typeof passed === 'boolean' &&
      typeof atMs === 'number' &&
      Number.isFinite(atMs)
    ) {
      const categories = parseVerificationCategories(entry['categories']);
      const exitCode = entry['exitCode'];
      const rawArgs = entry['args'];
      const qualifies = entry['qualifiesAsVerification'];
      const stale = entry['stale'];
      const rawScope = entry['scope'];
      const rawEpoch = entry['mutationEpoch'];
      const rawFailureCount = entry['failureCount'];
      items.push({
        command,
        executable: readOptionalString(entry, 'executable'),
        args: Array.isArray(rawArgs)
          ? rawArgs.filter((a): a is string => typeof a === 'string')
          : undefined,
        cwd: readOptionalString(entry, 'cwd'),
        exitCode:
          exitCode === null ||
          (typeof exitCode === 'number' && Number.isFinite(exitCode))
            ? exitCode
            : undefined,
        categories: categories.length > 0 ? categories : undefined,
        scope:
          rawScope === 'targeted' || rawScope === 'full' ? rawScope : undefined,
        mutationEpoch:
          typeof rawEpoch === 'number' && Number.isFinite(rawEpoch)
            ? rawEpoch
            : undefined,
        failureCount:
          typeof rawFailureCount === 'number' &&
          Number.isFinite(rawFailureCount)
            ? rawFailureCount
            : undefined,
        failureFingerprint: readOptionalString(entry, 'failureFingerprint'),
        qualifiesAsVerification:
          typeof qualifies === 'boolean' ? qualifies : undefined,
        stale: typeof stale === 'boolean' ? stale : undefined,
        passed,
        summary: readOptionalString(entry, 'summary'),
        atMs,
      });
    }
  }
  return items;
}

const VALID_OPERATION_STATUSES: ReadonlySet<string> = new Set([
  'succeeded',
  'failed',
  'rejected',
  'cancelled',
  'timeout',
  'pending',
  'indeterminate',
]);

function parseOperationResults(value: unknown): OperationResultRecord[] {
  if (!Array.isArray(value)) return [];
  const items: OperationResultRecord[] = [];
  for (const entry of value) {
    if (!isPlainRecord(entry)) continue;
    const toolName = readOptionalString(entry, 'toolName');
    // Legacy (v1/v2 shell) records carry `command`; generalized records may
    // carry only toolName+operationKey. Never trust a record without both a
    // label and a key.
    const command =
      readOptionalString(entry, 'command') ?? toolName ?? undefined;
    const operationKey = readOptionalString(entry, 'operationKey');
    const succeededRaw = entry['succeeded'];
    const atMs = entry['atMs'];
    if (
      command &&
      operationKey &&
      typeof succeededRaw === 'boolean' &&
      typeof atMs === 'number' &&
      Number.isFinite(atMs)
    ) {
      const exitCode = entry['exitCode'];
      const statusRaw = entry['status'];
      const status =
        typeof statusRaw === 'string' && VALID_OPERATION_STATUSES.has(statusRaw)
          ? // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
            (statusRaw as OperationStatus)
          : undefined;
      // Corrupted/model-supplied records cannot manufacture success: a
      // non-succeeded status (pending/rejected/failed/...) forces failure.
      const succeeded =
        status !== undefined && status !== 'succeeded' ? false : succeededRaw;
      const capabilityRaw = readOptionalString(entry, 'capability');
      items.push({
        command: command.slice(0, 200),
        operationKey: operationKey.slice(0, 160),
        toolName: toolName?.slice(0, 120),
        capability:
          capabilityRaw && VALID_TOOL_CAPABILITIES.has(capabilityRaw)
            ? capabilityRaw
            : undefined,
        callId: readOptionalString(entry, 'callId')?.slice(0, 120),
        executable: readOptionalString(entry, 'executable'),
        exitCode:
          exitCode === null ||
          (typeof exitCode === 'number' && Number.isFinite(exitCode))
            ? exitCode
            : undefined,
        succeeded,
        status,
        error: readOptionalString(entry, 'error')?.slice(0, 200),
        startedAtMs: readOptionalFiniteNumber(entry, 'startedAtMs'),
        atMs,
      });
    }
  }
  return items.slice(-MAX_TRACKED_OPERATIONS);
}

function parseUnresolvedQuestions(value: unknown): UnresolvedQuestionRecord[] {
  if (!Array.isArray(value)) return [];
  const items: UnresolvedQuestionRecord[] = [];
  for (const entry of value) {
    if (!isPlainRecord(entry)) continue;
    const question = readOptionalString(entry, 'question');
    const reason = readOptionalString(entry, 'reason');
    const recordedAtMs = entry['recordedAtMs'];
    if (
      question &&
      reason &&
      typeof recordedAtMs === 'number' &&
      Number.isFinite(recordedAtMs)
    ) {
      items.push({ question, reason, recordedAtMs });
    }
  }
  return items;
}

function parseDelegatedInvestigations(
  value: unknown,
): DelegatedInvestigationRecord[] {
  if (!Array.isArray(value)) return [];
  const items: DelegatedInvestigationRecord[] = [];
  for (const entry of value) {
    if (!isPlainRecord(entry)) continue;
    const agentName = readOptionalString(entry, 'agentName');
    const status = entry['status'];
    const startedAtMs = entry['startedAtMs'];
    if (
      agentName &&
      (status === 'running' || status === 'completed' || status === 'failed') &&
      typeof startedAtMs === 'number' &&
      Number.isFinite(startedAtMs)
    ) {
      const finishedAtMs = entry['finishedAtMs'];
      items.push({
        agentName,
        status,
        summary: readOptionalString(entry, 'summary'),
        startedAtMs,
        finishedAtMs:
          typeof finishedAtMs === 'number' && Number.isFinite(finishedAtMs)
            ? finishedAtMs
            : undefined,
      });
    }
  }
  return items;
}

function extractReadManyFilePaths(
  args?: Record<string, unknown>,
  resultText?: string,
): string[] {
  const found = new Set<string>();
  if (resultText) {
    const lines = resultText.split(/\r?\n/);
    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      if (
        trimmed.startsWith('--- ') &&
        trimmed.endsWith(' ---') &&
        trimmed.length > 8
      ) {
        const candidate = trimmed.slice(4, -4).trim();
        if (candidate && candidate.length < 300) {
          found.add(candidate);
        }
      }
    }
  }
  if (found.size === 0 && Array.isArray(args?.['include'])) {
    for (const item of args['include']) {
      if (typeof item === 'string' && item.trim()) {
        found.add(item.trim());
      }
    }
  }
  return [...found];
}

export interface StructuredInvestigatorFindings {
  summaryOfFindings: string;
  unresolvedQuestions: string[];
  scopeNote?: string;
}

/**
 * Strictly extracts validated `UnresolvedQuestions` from a completed
 * `codebase_investigator` JSON report. Rejects failed, blocked, or
 * non-JSON natural-language outputs so prose can never trigger extensions.
 */
export function extractStructuredInvestigatorFindings(
  resultText: string | undefined,
): StructuredInvestigatorFindings | undefined {
  if (!resultText) return undefined;
  const trimmed = resultText.trim();
  if (!trimmed) return undefined;

  // Reject failed, blocked, or incomplete subagent envelopes explicitly.
  if (
    trimmed.includes('did not complete successfully.') ||
    trimmed.includes('failed. Error:') ||
    trimmed.includes('BLOCKED pending user clarification')
  ) {
    return undefined;
  }

  let jsonCandidate: string | undefined;
  const resultMarker = '\nResult:\n';
  const markerIdx = trimmed.indexOf(resultMarker);
  if (trimmed.includes('completed successfully.') && markerIdx !== -1) {
    jsonCandidate = trimmed.slice(markerIdx + resultMarker.length).trim();
  } else if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    jsonCandidate = trimmed;
  }
  if (!jsonCandidate) return undefined;

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonCandidate);
  } catch {
    return undefined;
  }
  if (!isPlainRecord(parsed)) return undefined;

  const summaryOfFindings = readOptionalString(parsed, 'SummaryOfFindings');
  const relevantLocations = parsed['RelevantLocations'];
  if (!summaryOfFindings || !Array.isArray(relevantLocations)) {
    return undefined;
  }

  const rawQuestions = parsed['UnresolvedQuestions'];
  const unresolvedQuestions = Array.isArray(rawQuestions)
    ? rawQuestions
        .filter((q): q is string => typeof q === 'string' && Boolean(q.trim()))
        .map((q) => truncateText(q, 300))
        .slice(0, 8)
    : [];

  return {
    summaryOfFindings: truncateText(summaryOfFindings, 300),
    unresolvedQuestions,
    scopeNote: readOptionalString(parsed, 'ScopeNote'),
  };
}

function parseReadRanges(value: unknown): Record<string, string[]> {
  if (!isPlainRecord(value)) return {};
  const result: Record<string, string[]> = {};
  let fileCount = 0;
  for (const [filePath, rawRanges] of Object.entries(value)) {
    if (fileCount >= MAX_READ_RANGE_FILES) break;
    if (!filePath.trim() || !Array.isArray(rawRanges)) continue;
    const validRanges = rawRanges
      .filter(
        (item): item is string =>
          typeof item === 'string' &&
          item.trim().length > 0 &&
          item.length <= 64,
      )
      .slice(-MAX_RANGES_PER_FILE);
    if (validRanges.length > 0) {
      result[filePath] = validRanges;
      fileCount++;
    }
  }
  return result;
}

function parseSeenSearchQueries(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (item): item is string =>
        typeof item === 'string' &&
        item.trim().length > 0 &&
        item.length <= 300,
    )
    .slice(-MAX_TRACKED_SEARCHES);
}

function readOptionalFiniteNumber(
  record: Record<string, unknown>,
  key: string,
): number | undefined {
  const val = record[key];
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
}

function parsePhaseHistory(value: unknown): PhaseTransitionRecord[] {
  if (!Array.isArray(value)) return [];
  const items: PhaseTransitionRecord[] = [];
  for (const entry of value) {
    if (!isPlainRecord(entry)) continue;
    const from = parseExecutionPhase(entry['from']);
    const to = parseExecutionPhase(entry['to']);
    const reason = readOptionalString(entry, 'reason');
    const timestampMs = entry['timestampMs'];
    if (
      from &&
      to &&
      reason &&
      typeof timestampMs === 'number' &&
      Number.isFinite(timestampMs)
    ) {
      items.push({ from, to, reason, timestampMs });
    }
  }
  return items;
}

/**
 * Parses a `<task_execution_state>` block produced by `serializeTaskContractBlock`.
 */
export function parseTaskContractBlock(text: string): TaskContract | undefined {
  const startIdx = text.lastIndexOf(TASK_STATE_OPEN_TAG);
  if (startIdx === -1) return undefined;
  const bodyStart = startIdx + TASK_STATE_OPEN_TAG.length;
  const endIdx = text.indexOf(TASK_STATE_CLOSE_TAG, bodyStart);
  if (endIdx === -1) return undefined;

  const jsonText = text.slice(bodyStart, endIdx).trim();
  if (!jsonText) return undefined;

  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch {
    return undefined;
  }
  if (!isPlainRecord(raw)) {
    return undefined;
  }

  const intent = parseTaskIntent(raw['intent']);
  const phase = parseExecutionPhase(raw['phase']);
  const scope = parseAuthorizedWriteScope(raw['authorizedWriteScope']);
  const taskId = readOptionalString(raw, 'taskId');
  const promptId = readOptionalString(raw, 'promptId');
  const objective = readOptionalString(raw, 'objective');

  if (!taskId || !promptId || !objective || !intent || !phase || !scope) {
    return undefined;
  }

  const budgetRaw = isPlainRecord(raw['researchBudget'])
    ? raw['researchBudget']
    : {};
  const complexity: TaskComplexity =
    budgetRaw['complexity'] === 'small' || budgetRaw['complexity'] === 'large'
      ? budgetRaw['complexity']
      : 'moderate';
  const defaultBudget = createAdaptiveResearchBudget(complexity, intent);

  const strArr = (v: unknown) =>
    Array.isArray(v)
      ? v.filter((item): item is string => typeof item === 'string')
      : [];

  return {
    taskId,
    promptId,
    objective,
    intent,
    phase,
    authorizedWriteScope: scope,
    nonGoals: strArr(raw['nonGoals']),
    acceptanceCriteria: strArr(raw['acceptanceCriteria']),
    requiredVerification: strArr(raw['requiredVerification']),
    requiredVerificationCategories:
      Array.isArray(raw['requiredVerificationCategories']) &&
      parseVerificationCategories(raw['requiredVerificationCategories'])
        .length > 0
        ? parseVerificationCategories(raw['requiredVerificationCategories'])
        : deriveRequiredVerificationCategories(objective, intent),
    researchBudget: {
      complexity,
      softDiscoveryLimit: readFiniteNumber(
        budgetRaw,
        'softDiscoveryLimit',
        defaultBudget.softDiscoveryLimit,
      ),
      hardDiscoveryLimit: readFiniteNumber(
        budgetRaw,
        'hardDiscoveryLimit',
        defaultBudget.hardDiscoveryLimit,
      ),
      stagnationThreshold: readFiniteNumber(
        budgetRaw,
        'stagnationThreshold',
        defaultBudget.stagnationThreshold,
      ),
      discoveryCallsUsed: readFiniteNumber(budgetRaw, 'discoveryCallsUsed', 0),
      unproductiveDiscoveryStreak: readFiniteNumber(
        budgetRaw,
        'unproductiveDiscoveryStreak',
        0,
      ),
      justifiedExtensions: readFiniteNumber(
        budgetRaw,
        'justifiedExtensions',
        0,
      ),
      maxJustifiedExtensions: readFiniteNumber(
        budgetRaw,
        'maxJustifiedExtensions',
        defaultBudget.maxJustifiedExtensions,
      ),
    },
    discoveredFiles: strArr(raw['discoveredFiles']).slice(-MAX_TRACKED_FILES),
    readRanges: parseReadRanges(raw['readRanges']),
    seenSearchQueries: parseSeenSearchQueries(raw['seenSearchQueries']),
    modifiedFiles: strArr(raw['modifiedFiles']),
    failedWriteAttempts: parseFailedWriteAttempts(raw['failedWriteAttempts']),
    verificationResults: parseVerificationResults(raw['verificationResults']),
    operationResults: parseOperationResults(raw['operationResults']),
    unresolvedQuestions: parseUnresolvedQuestions(raw['unresolvedQuestions']),
    delegatedInvestigations: parseDelegatedInvestigations(
      raw['delegatedInvestigations'],
    ),
    lastMutationAtMs: readOptionalFiniteNumber(raw, 'lastMutationAtMs'),
    mutationEpoch: readFiniteNumber(raw, 'mutationEpoch', 0),
    lastSuccessfulVerificationAtMs: readOptionalFiniteNumber(
      raw,
      'lastSuccessfulVerificationAtMs',
    ),
    lastMeaningfulProgressAtMs: readFiniteNumber(
      raw,
      'lastMeaningfulProgressAtMs',
      Date.now(),
    ),
    lastMeaningfulProgressSummary:
      readOptionalString(raw, 'lastMeaningfulProgressSummary') ??
      'Restored from compressed task state.',
    turnsSinceProgress: readFiniteNumber(raw, 'turnsSinceProgress', 0),
    watchdogInterventions: readFiniteNumber(raw, 'watchdogInterventions', 0),
    maxWatchdogInterventions: readFiniteNumber(
      raw,
      'maxWatchdogInterventions',
      DEFAULT_MAX_WATCHDOG_INTERVENTIONS,
    ),
    blockerReason: readOptionalString(raw, 'blockerReason'),
    phaseHistory: parsePhaseHistory(raw['phaseHistory']),
    createdAtMs: readFiniteNumber(raw, 'createdAtMs', Date.now()),
    updatedAtMs: readFiniteNumber(raw, 'updatedAtMs', Date.now()),
  };
}

/**
 * Appends a deterministic `<task_execution_state>` block to a compression
 * summary unless one is already present.
 */
export function appendTaskStatePreservation(
  summary: string,
  stateBlock?: string,
): string {
  const block = stateBlock?.trim();
  if (!block) return summary;
  if (summary.includes(TASK_STATE_OPEN_TAG)) return summary;
  return summary.trim() ? `${summary.trim()}\n\n${block}` : block;
}

/**
 * Finds the most recent `<task_execution_state>...</task_execution_state>`
 * block in a conversation history slice so compression/truncation paths can
 * re-attach it deterministically regardless of summarizer fidelity.
 */
export function extractLatestTaskStateBlockFromHistory(
  history: ReadonlyArray<{ parts?: Array<{ text?: string }> }>,
): string | undefined {
  for (let i = history.length - 1; i >= 0; i--) {
    const parts = history[i]?.parts;
    if (!parts) continue;
    for (let j = parts.length - 1; j >= 0; j--) {
      const text = parts[j]?.text;
      if (!text) continue;
      const startIdx = text.lastIndexOf(TASK_STATE_OPEN_TAG);
      if (startIdx === -1) continue;
      const endIdx = text.indexOf(
        TASK_STATE_CLOSE_TAG,
        startIdx + TASK_STATE_OPEN_TAG.length,
      );
      if (endIdx !== -1) {
        return text.slice(startIdx, endIdx + TASK_STATE_CLOSE_TAG.length);
      }
    }
  }
  return undefined;
}
