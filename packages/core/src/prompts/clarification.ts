/**
 * Universal Clarification Protocol — shared runtime types, wire format, and
 * the single authoritative prompt policy inherited by every user-facing
 * agent (primary, specialists, local and remote subagents).
 *
 * Design constraints (see docs/content/en/2.concepts/agent-loop.md):
 * - Reuses the existing `ask_user` tool and `Question` types; no second
 *   question tool or interaction system is introduced.
 * - Only the primary agent talks to the user. Delegated agents escalate a
 *   structured request through their normal result (`complete_task` output
 *   for local agents, final text for remote agents).
 * - No extra LLM call is made to decide whether to ask; the executing agent
 *   applies this policy as part of its normal reasoning.
 * - Clarification is not authorization: shell/destructive/filesystem
 *   approval stays with the runtime policy engine.
 */
import {
  QuestionType,
  type Question,
  type QuestionOption,
} from '../confirmation-bus/types.js';

export type ClarificationImpact = 'low' | 'medium' | 'high';

export type ClarificationKind =
  | 'clarification-request'
  | 'clarification-blocker';

export type ClarificationStatus =
  | 'not-needed'
  | 'pending'
  | 'asked'
  | 'answered'
  | 'blocked';

/**
 * Smallest runtime representation of an unresolved material decision.
 * Answers to a request are requirements: they are preserved verbatim in the
 * active task context (the `ask_user` result is exempt from tool-output
 * masking) and must never be re-asked or silently strengthened.
 */
export interface StructuredClarificationRequest {
  kind: ClarificationKind;
  /** Questions suitable for the existing `ask_user` tool, verbatim. */
  questions: Question[];
  /** Why the answer matters / what goes wrong without it. */
  whyItMatters: string;
  /** Dependent work that must remain blocked until the answer arrives. */
  blockedWork: string;
  /** Label of the recommended option, when the agent has justification. */
  recommendedOptionLabel?: string;
  /** Why that option is recommended. A recommendation is not a decision. */
  recommendationReason?: string;
  impact: ClarificationImpact;
  reversible: boolean;
  blocksImplementation: boolean;
  /** Originating agent (specialist escalation), when known. */
  agentName?: string;
  /** Delegation/task identity this request belongs to, when known. */
  delegationId?: string;
  status: ClarificationStatus;
}

/** Marker prefixing the one-line JSON payload in an agent result. */
export const CLARIFICATION_PAYLOAD_MARKER = 'M31A_CLARIFICATION_';

export function formatClarificationPayload(
  request: StructuredClarificationRequest,
): string {
  return `${CLARIFICATION_PAYLOAD_MARKER}${request.kind === 'clarification-blocker' ? 'BLOCKER' : 'REQUEST'}: ${JSON.stringify(request)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeOption(value: unknown): QuestionOption | null {
  if (!isRecord(value)) return null;
  const label = value['label'];
  const description = value['description'];
  if (typeof label !== 'string' || !label.trim()) return null;
  return {
    label,
    description: typeof description === 'string' ? description : '',
  };
}

function normalizeQuestion(value: unknown): Question | null {
  if (!isRecord(value)) return null;
  const question = value['question'];
  const header = value['header'];
  if (typeof question !== 'string' || !question.trim()) return null;
  if (typeof header !== 'string' || !header.trim()) return null;
  const rawType = value['type'];
  const type =
    rawType === QuestionType.TEXT || rawType === QuestionType.YESNO
      ? rawType
      : QuestionType.CHOICE;
  const questionObj: Question = { question, header, type };
  const rawOptions = value['options'];
  if (Array.isArray(rawOptions)) {
    const options = rawOptions
      .map(normalizeOption)
      .filter((o): o is QuestionOption => o !== null);
    if (options.length > 0) questionObj.options = options;
  }
  if (type === QuestionType.CHOICE && !questionObj.options) return null;
  if (value['multiSelect'] === true) questionObj.multiSelect = true;
  const placeholder = value['placeholder'];
  if (typeof placeholder === 'string') {
    questionObj.placeholder = placeholder;
  }
  return questionObj;
}

/**
 * Parses a structured clarification request/blocker embedded in an agent
 * result. Returns null (never throws) when no valid payload is present.
 */
export function parseClarificationPayload(
  text: string | null | undefined,
): StructuredClarificationRequest | null {
  if (!text) return null;
  const markerIdx = text.indexOf(CLARIFICATION_PAYLOAD_MARKER);
  if (markerIdx === -1) return null;
  const afterMarker = text.slice(markerIdx);
  const jsonStart = afterMarker.indexOf('{');
  if (jsonStart === -1) return null;
  let jsonText = afterMarker.slice(jsonStart).trim();
  if (jsonText.startsWith('```')) {
    jsonText = jsonText.replace(/^```(?:json)?\s*/, '').replace(/```\s*$/, '');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    // The payload may be followed by prose; try up to the last closing brace.
    const lastBrace = jsonText.lastIndexOf('}');
    if (lastBrace === -1) return null;
    try {
      parsed = JSON.parse(jsonText.slice(0, lastBrace + 1));
    } catch {
      return null;
    }
  }
  if (!isRecord(parsed)) return null;

  const rawQuestions = parsed['questions'];
  if (!Array.isArray(rawQuestions) || rawQuestions.length === 0) return null;
  const questions = rawQuestions
    .map(normalizeQuestion)
    .filter((q): q is Question => q !== null);
  if (questions.length === 0) return null;

  const kind: ClarificationKind =
    parsed['kind'] === 'clarification-blocker'
      ? 'clarification-blocker'
      : 'clarification-request';
  const impact: ClarificationImpact =
    parsed['impact'] === 'low' || parsed['impact'] === 'high'
      ? parsed['impact']
      : 'medium';

  const whyItMatters = parsed['whyItMatters'];
  const blockedWork = parsed['blockedWork'];
  const rawStatus = parsed['status'];
  const request: StructuredClarificationRequest = {
    kind,
    questions,
    whyItMatters:
      typeof whyItMatters === 'string'
        ? whyItMatters
        : 'An unresolved decision could materially change the result.',
    blockedWork:
      typeof blockedWork === 'string'
        ? blockedWork
        : 'Dependent implementation must wait for the answer.',
    impact,
    reversible: parsed['reversible'] === true,
    blocksImplementation: parsed['blocksImplementation'] !== false,
    status:
      rawStatus === 'answered' ||
      rawStatus === 'asked' ||
      rawStatus === 'not-needed'
        ? rawStatus
        : kind === 'clarification-blocker'
          ? 'blocked'
          : 'pending',
  };
  const recommendedOptionLabel = parsed['recommendedOptionLabel'];
  if (typeof recommendedOptionLabel === 'string') {
    request.recommendedOptionLabel = recommendedOptionLabel;
  }
  const recommendationReason = parsed['recommendationReason'];
  if (typeof recommendationReason === 'string') {
    request.recommendationReason = recommendationReason;
  }
  const agentName = parsed['agentName'];
  if (typeof agentName === 'string') {
    request.agentName = agentName;
  }
  const delegationId = parsed['delegationId'];
  if (typeof delegationId === 'string') {
    request.delegationId = delegationId;
  }
  return request;
}

/** Questions from a structured request, ready for the `ask_user` tool. */
export function clarificationRequestToQuestions(
  request: StructuredClarificationRequest,
): Question[] {
  return request.questions;
}

/**
 * Instruction for the primary agent when a delegated agent escalated a
 * clarification request through its normal result channel.
 */
export function describeClarificationEscalation(
  request: StructuredClarificationRequest,
  agentName?: string,
): string {
  const who = agentName ?? request.agentName ?? 'Subagent';
  const recommendation = request.recommendedOptionLabel
    ? `\nRecommended option: ${request.recommendedOptionLabel}${request.recommendationReason ? ` — ${request.recommendationReason}` : ''}`
    : '';
  return (
    `${who} requires user clarification before it can continue safely.\n` +
    `Why it matters: ${request.whyItMatters}\n` +
    `Blocked work: ${request.blockedWork}${recommendation}\n` +
    'Call `ask_user` once with the questions below, then re-invoke the same ' +
    "agent forwarding the user's answer verbatim. Do not invent an answer, " +
    'do not ask the same question twice, and remember a recommendation is ' +
    "not the user's decision."
  );
}

/**
 * A model can participate in the `ask_user` flow unless its discovered
 * catalogue metadata explicitly says tool calling is unsupported. Unknown
 * capability (`undefined`) keeps the historical assumption of support so
 * models without catalogue metadata are unaffected; providers that require
 * explicit support already gate tool transport themselves.
 */
export function modelSupportsToolCalling(
  capabilities: { toolCalling?: boolean } | null | undefined,
): boolean {
  return capabilities?.toolCalling !== false;
}

export interface ClarificationNeedInput {
  ambiguity: 'low' | 'medium' | 'high';
  impact?: ClarificationImpact;
  reversible?: boolean;
  blocksImplementation?: boolean;
  status?: ClarificationStatus;
}

/**
 * Deterministic core of the policy test: clarification is required only
 * when an unresolved decision blocks implementation, is not trivially
 * reversible/low-impact, and repository evidence cannot resolve it
 * (ambiguity above low). Answered decisions are never required again.
 */
export function requiresClarification(input: ClarificationNeedInput): boolean {
  if (input.status === 'answered' || input.status === 'not-needed') {
    return false;
  }
  if (input.blocksImplementation !== true) return false;
  if (input.impact === 'low' && input.reversible !== false) return false;
  if (input.ambiguity === 'low') return false;
  return true;
}

export type ClarificationRole = 'primary' | 'specialist';

export interface ClarificationPromptOptions {
  interactive: boolean;
  role?: ClarificationRole;
  /** False when the active model explicitly lacks tool-calling support. */
  askUserAvailable?: boolean;
}

const WHEN_TO_ASK = `## When clarification is required
Ask before dependent, consequential work when unresolved information could materially affect: architecture or implementation strategy; user-visible behaviour or UX; data models, ownership, or semantics; public APIs or compatibility; security, privacy, or trust boundaries; destructive or irreversible actions; performance, resource use, or operational cost; platform/hardware compatibility; acceptance criteria; or a major product/design decision. Ask when several plausible interpretations would produce materially different results and repository evidence cannot resolve them.
Test: would choosing incorrectly cause meaningful rework, unexpected behaviour, a broken contract, a safety issue, or a result the user may reasonably reject? If yes, clarify first.`;

const INVESTIGATE_AND_DECIDE = `## Investigate first; decide small things yourself
- Before asking, inspect what the repository, configuration, documentation, tests, and runtime state can establish. Never ask the user for information that is discoverable there.
- For low-impact, reversible details, follow project conventions, choose the simplest maintainable default, briefly record the assumption, and continue. Do not interrupt over trivia: the goal is better decisions, not more questions.`;

const HOW_TO_ASK = `## How to ask
- Use the \`ask_user\` tool. Batch related decisions into one interaction and ask only the questions that block the next consequential decision.
- For choice questions provide 2-4 meaningful options whose descriptions explain consequences and trade-offs; never use vague labels such as "Option A". Use \`multiSelect\` only when options can genuinely coexist. The tool's free-form "Other" alternative applies to choice/yesno questions.
- When you have justification, mark one option as recommended (e.g. append "(Recommended)" to its label and explain why in its description or the question text). State clearly that it is a recommendation, not the user's decision.
- Treat the answer as an authoritative requirement: preserve it verbatim in the active task context, apply it exactly as stated (never strengthen it into a stronger requirement), never re-ask an answered question, and surface — don't silently merge — any later conflicting answer.
- If you delegated work: only you (the primary agent) talk to the user. When a subagent result contains a \`M31A_CLARIFICATION_REQUEST:\` payload, call \`ask_user\` once with its questions preserving the options and recommendation, then re-invoke that same agent forwarding the answer verbatim. Never let several subagents question the user at once.`;

const BLOCKER_FIELDS =
  'Return a single line `M31A_CLARIFICATION_BLOCKER: {json}` where the JSON has `kind:"clarification-blocker"`, the `questions` you would have asked (with concrete options and any recommendation), `whyItMatters`, `blockedWork` (the dependent work that must not proceed), `impact`, `reversible`, `blocksImplementation`, and what the user must provide for execution to continue. Minor reversible assumptions still follow the default-and-record rule above — only material blockers use this format.';

const NOT_AUTHORIZATION = `## Clarification is not authorization
\`ask_user\` clarifies intent and requirements only. It never authorizes a shell command, destructive operation, filesystem access, or external action, and it must never be used to confirm tool execution — runtime approval and policy mechanisms remain authoritative for those.`;

/**
 * The single authoritative clarification policy. Rendered into the shared
 * Core Agent Contract (primary), specialist contracts, and local-subagent
 * prompts so every user-facing agent inherits identical rules; wording
 * varies only by role/interactivity/capability, never by provider.
 */
export function renderClarificationProtocol(
  options: ClarificationPromptOptions,
): string {
  const role = options.role ?? 'primary';
  const askUserAvailable = options.askUserAvailable !== false;
  const heading = '# Universal Clarification Protocol';

  if (role === 'specialist') {
    return `${heading}

${WHEN_TO_ASK}

${INVESTIGATE_AND_DECIDE}

## Escalate — specialists never ask the user directly
\`ask_user\` is withheld from delegated agents; only the primary agent may question the user. When a material decision blocks your dependent work, stop that work and finish via your completion result containing a single line \`M31A_CLARIFICATION_REQUEST: {json}\` where the JSON has \`kind:"clarification-request"\`, the \`questions\` (2-4 meaningful options with trade-offs each, plus \`recommendedOptionLabel\`/\`recommendationReason\` when justified), \`whyItMatters\`, \`blockedWork\`, \`impact\`, \`reversible\`, and \`blocksImplementation\`. The primary agent will ask the user once and forward the answer; continue only with that answer. If the answer was already supplied in your task inputs, it is authoritative — proceed and do not re-escalate it.

${NOT_AUTHORIZATION}`.trim();
  }

  if (!options.interactive || !askUserAvailable) {
    const limitation = !options.interactive
      ? 'Interactive clarification is unavailable in this execution mode.'
      : 'The active model cannot invoke tools (its discovered capability metadata reports no tool calling), so `ask_user` is unavailable; say so explicitly in the blocker instead of pretending a question was asked.';
    return `${heading}

${limitation} Do not wait for input, silently guess a material decision, or pretend clarification occurred.

${WHEN_TO_ASK}

${INVESTIGATE_AND_DECIDE}

## Structured blocker for material decisions
When a material decision blocks safe or correct execution, stop the dependent work and report it as a blocker instead of proceeding on an invented assumption. ${BLOCKER_FIELDS}

${NOT_AUTHORIZATION}`.trim();
  }

  return `${heading}

${WHEN_TO_ASK}

${INVESTIGATE_AND_DECIDE}

${HOW_TO_ASK}

${NOT_AUTHORIZATION}`.trim();
}
