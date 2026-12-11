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
import { randomUUID } from 'node:crypto';
import {
  QuestionType,
  type Question,
  type QuestionOption,
} from '../confirmation-bus/types.js';

/** Wire-protocol version for structured clarification payloads. */
export const CLARIFICATION_PROTOCOL_VERSION = 1;

/** Tri-state tool-calling capability for the exact model being executed. */
export type ToolCallingCapability = 'supported' | 'unsupported' | 'unknown';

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
  /** Wire-protocol version (`CLARIFICATION_PROTOCOL_VERSION`). */
  protocolVersion?: number;
  /**
   * Stable identity of this single request. A second clarification from the
   * same delegation always carries a different `requestId`; answers are
   * matched by requestId + delegationId, never by position or agent name.
   */
  requestId?: string;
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
  /** Parent (primary) session that owns answering this request. */
  parentSessionId?: string;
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
  // A choice without a consequence/trade-off description is not a meaningful
  // choice (same rule `ask_user` enforces); reject the whole payload rather
  // than presenting a degraded question, especially for untrusted remotes.
  if (typeof description !== 'string' || !description.trim()) return null;
  return { label, description };
}

function hasDistinctLabels(options: QuestionOption[]): boolean {
  const seen = new Set<string>();
  for (const option of options) {
    const key = option.label.trim().toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return true;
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
    // Any malformed option invalidates the question: never present a
    // silently-pruned option set the originating agent did not author.
    if (options.length !== rawOptions.length || options.length === 0) {
      return null;
    }
    if (!hasDistinctLabels(options)) return null;
    questionObj.options = options;
  }
  if (type === QuestionType.CHOICE && !questionObj.options) return null;
  if (questionObj.options && questionObj.options.length > 4) return null;
  if (
    type === QuestionType.CHOICE &&
    (questionObj.options!.length < 2 || questionObj.options!.length > 4)
  ) {
    return null;
  }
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

  // Protocol negotiation: a payload from a newer wire version is
  // unsupported, not guessed at. (Remote agents are untrusted input.)
  const rawProtocolVersion = parsed['protocolVersion'];
  let protocolVersion: number | undefined;
  if (rawProtocolVersion !== undefined) {
    const version =
      typeof rawProtocolVersion === 'number'
        ? rawProtocolVersion
        : typeof rawProtocolVersion === 'string'
          ? Number(rawProtocolVersion)
          : NaN;
    if (!Number.isFinite(version) || version > CLARIFICATION_PROTOCOL_VERSION) {
      return null;
    }
    protocolVersion = version;
  }

  const rawKind = parsed['kind'];
  if (
    rawKind !== undefined &&
    rawKind !== 'clarification-request' &&
    rawKind !== 'clarification-blocker'
  ) {
    return null;
  }
  const kind: ClarificationKind =
    rawKind === 'clarification-blocker'
      ? 'clarification-blocker'
      : 'clarification-request';

  const rawQuestions = parsed['questions'];
  if (!Array.isArray(rawQuestions) || rawQuestions.length === 0) return null;
  if (rawQuestions.length > 10) return null;
  const questions = rawQuestions
    .map(normalizeQuestion)
    .filter((q): q is Question => q !== null);
  // Never silently drop a malformed question from the set to be presented.
  if (questions.length !== rawQuestions.length) return null;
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
  if (typeof delegationId === 'string' && delegationId.trim()) {
    request.delegationId = delegationId;
  }
  const parentSessionId = parsed['parentSessionId'];
  if (typeof parentSessionId === 'string' && parentSessionId.trim()) {
    request.parentSessionId = parentSessionId;
  }
  const requestId = parsed['requestId'];
  if (typeof requestId === 'string' && requestId.trim()) {
    request.requestId = requestId;
  }
  if (protocolVersion !== undefined) {
    request.protocolVersion = protocolVersion;
  }
  return request;
}

/** True when a clarification marker is present (valid payload or not). */
export function containsClarificationMarker(
  text: string | null | undefined,
): boolean {
  return !!text && text.includes(CLARIFICATION_PAYLOAD_MARKER);
}

/** Pending = user decision still required (asked but unanswered counts). */
export function isPendingClarification(
  request: StructuredClarificationRequest | null | undefined,
): boolean {
  return (
    !!request &&
    (request.status === 'pending' ||
      request.status === 'asked' ||
      request.status === 'blocked')
  );
}

export interface ClarificationIdentityFallback {
  agentName?: string;
  delegationId?: string;
  parentSessionId?: string;
}

/**
 * Fills protocolVersion/requestId/delegationId/agentName on a request parsed
 * from an agent result, without overwriting identities the agent supplied.
 * The runtime (not the model) guarantees every escalated request is
 * addressable for answer association and continuation.
 */
export function ensureClarificationIdentity(
  request: StructuredClarificationRequest,
  fallback: ClarificationIdentityFallback = {},
): StructuredClarificationRequest & {
  requestId: string;
  delegationId: string;
  protocolVersion: number;
} {
  const ensured: StructuredClarificationRequest & {
    requestId: string;
    delegationId: string;
    protocolVersion: number;
  } = {
    ...request,
    protocolVersion: request.protocolVersion ?? CLARIFICATION_PROTOCOL_VERSION,
    requestId: request.requestId?.trim() ? request.requestId : randomUUID(),
    delegationId: '',
  };
  const delegationId = request.delegationId?.trim()
    ? request.delegationId
    : fallback.delegationId?.trim()
      ? fallback.delegationId.trim()
      : ensured.requestId;
  ensured.delegationId = delegationId;
  if (fallback.agentName && !ensured.agentName) {
    ensured.agentName = fallback.agentName;
  }
  if (fallback.parentSessionId) {
    ensured.parentSessionId = fallback.parentSessionId;
  }
  return ensured;
}

/**
 * Authoritative continuation context injected into a resumed child: the
 * original request identity plus the user's answer verbatim. Never a bare
 * option index, never the child's recommendation dressed as the decision.
 */
export function renderClarificationContinuationContext(input: {
  delegationId?: string;
  requestId?: string;
  answer: string;
  questions?: Question[];
}): string {
  const lines = [
    '# Clarification Answer (authoritative user decision)',
    `Delegation ID: ${input.delegationId ?? '(unknown)'}`,
    `Clarification Request ID: ${input.requestId ?? '(unknown)'}`,
  ];
  if (input.questions && input.questions.length > 0) {
    lines.push(
      `Question(s): ${input.questions.map((q) => q.question).join(' | ')}`,
    );
  }
  lines.push(
    `User answer (verbatim): ${input.answer}`,
    'This answer is authoritative for the decision above. Continue the original task below; do not re-ask this question, do not repeat completed work, and do not strengthen the answer into a broader requirement. Clarification is not authorization for any tool execution.',
  );
  return lines.join('\n');
}

/**
 * Structural history slice scanned for durable clarification preservation.
 * Deliberately loose: compression paths store ask_user results in several
 * shapes ({output: json}, direct answers object, nested parts).
 */
export interface ClarificationHistoryContentLike {
  parts?: Array<{
    text?: string;
    functionResponse?: {
      name?: string;
      response?: unknown;
      parts?: Array<{ text?: string }>;
    };
  }>;
}

function findAnswersObject(
  value: unknown,
  depth: number,
): { answers: Record<string, string>; questions?: string[] } | null {
  if (depth > 4 || value === null || value === undefined) return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.startsWith('{')) {
      try {
        return findAnswersObject(JSON.parse(trimmed) as unknown, depth + 1);
      } catch {
        return null;
      }
    }
    return null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findAnswersObject(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  if (isRecord(value)) {
    const rawAnswers = value['answers'];
    if (isRecord(rawAnswers)) {
      const answers: Record<string, string> = {};
      for (const [k, v] of Object.entries(rawAnswers)) {
        if (typeof v === 'string' && v.trim()) answers[k] = v;
        else if (typeof v === 'string') answers[k] = v;
      }
      const rawQuestions = value['questions'];
      const questions = Array.isArray(rawQuestions)
        ? rawQuestions.filter(
            (q): q is string => typeof q === 'string' && !!q.trim(),
          )
        : undefined;
      if (Object.keys(answers).length > 0) return { answers, questions };
    }
    for (const item of Object.values(value)) {
      const found = findAnswersObject(item, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Deterministic preservation block for compression: every answered
 * clarification (full question + verbatim answer) and every still-pending
 * structured request found in history, independent of summarizer fidelity.
 */
export function buildClarificationPreservationBlock(
  history: readonly ClarificationHistoryContentLike[],
): string {
  const answered: Array<{ question: string; answer: string }> = [];
  const seenAnswered = new Set<string>();
  const pending: StructuredClarificationRequest[] = [];
  const seenPending = new Set<string>();

  const considerText = (text: string | undefined): void => {
    if (!text) return;
    const parsed = parseClarificationPayload(text);
    if (parsed && isPendingClarification(parsed)) {
      const key = parsed.requestId ?? parsed.questions[0]?.question ?? '';
      if (key && !seenPending.has(key)) {
        seenPending.add(key);
        pending.push(parsed);
      }
    }
  };

  for (const content of history) {
    for (const part of content.parts ?? []) {
      considerText(part.text);
      const fr = part.functionResponse;
      if (!fr) continue;
      for (const nested of fr.parts ?? []) considerText(nested.text);
      const name = (fr.name ?? '').trim().toLowerCase();
      if (name === 'ask_user' || name === 'ask user') {
        const found = findAnswersObject(fr.response, 0);
        if (found) {
          for (const [index, answer] of Object.entries(found.answers)) {
            const question =
              found.questions?.[Number(index)] ?? `Question ${index}`;
            const key = `${question}\n${answer}`;
            if (!seenAnswered.has(key)) {
              seenAnswered.add(key);
              answered.push({ question, answer });
            }
          }
        }
      } else if (fr.response !== undefined) {
        considerText(typeof fr.response === 'string' ? fr.response : undefined);
      }
    }
  }

  if (answered.length === 0 && pending.length === 0) return '';
  const lines = ['<clarification_state>'];
  for (const item of answered) {
    lines.push(
      `- ANSWERED clarification. Question: ${item.question}`,
      `  User answer (authoritative, verbatim): ${item.answer}`,
    );
  }
  for (const req of pending) {
    lines.push(
      `- PENDING clarification request${req.requestId ? ` (requestId: ${req.requestId})` : ''}${req.delegationId ? ` (delegationId: ${req.delegationId})` : ''}. Question(s): ${req.questions.map((q) => q.question).join(' | ')}. Blocked work: ${req.blockedWork}. This decision is NOT yet answered; do not treat the task as complete.`,
    );
  }
  lines.push('</clarification_state>');
  return lines.join('\n');
}

/**
 * Appends the deterministic clarification preservation block to a summary
 * unless summaries already carry the same answers verbatim.
 */
export function appendClarificationPreservation(
  summary: string,
  history: readonly ClarificationHistoryContentLike[],
): string {
  const block = buildClarificationPreservationBlock(history);
  if (!block) return summary;
  if (summary.includes('<clarification_state>')) return summary;
  return summary.trim() ? `${summary.trim()}\n\n${block}` : block;
}

/**
 * Removes any existing Universal Clarification Protocol section from a
 * prompt so the executor can render exactly one delegated (specialist)
 * copy for the actual execution role. Headings are `\n# ` title lines;
 * protocol subsections use `##`, so the section ends at the next title.
 */
export function stripClarificationProtocol(prompt: string): string {
  const heading = '# Universal Clarification Protocol';
  let result = prompt;
  for (;;) {
    const idx = result.indexOf(heading);
    if (idx === -1) break;
    const after = result.slice(idx + heading.length);
    const nextHeading = after.search(/\n#{1}\s/);
    const end =
      nextHeading === -1 ? result.length : idx + heading.length + nextHeading;
    result = (result.slice(0, idx) + result.slice(end)).replace(
      /\n{3,}/g,
      '\n\n',
    );
  }
  return result.trim();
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
  interactive: boolean = true,
): string {
  const who = agentName ?? request.agentName ?? 'Subagent';
  const recommendation = request.recommendedOptionLabel
    ? `\nRecommended option: ${request.recommendedOptionLabel}${request.recommendationReason ? ` — ${request.recommendationReason}` : ''}`
    : '';
  const identityLines = [
    request.delegationId
      ? `Delegation ID (pass as delegation_id when re-invoking): ${request.delegationId}`
      : null,
    request.requestId
      ? `Clarification Request ID (pass as clarification_request_id): ${request.requestId}`
      : null,
  ].filter((l): l is string => !!l);
  const instruction = interactive
    ? 'Call `ask_user` once with the questions below, then re-invoke the same ' +
      "agent forwarding the user's answer verbatim via clarification_answer " +
      '(together with delegation_id and clarification_request_id above). Do not invent an answer, ' +
      'do not ask the same question twice, and remember a recommendation is ' +
      "not the user's decision. Handle one pending clarification at a time."
    : 'Interactive clarification is unavailable in this execution mode: do NOT call `ask_user` and do not invent an answer. Report this as a structured blocker (preserving the delegation/request identity and questions above) and leave the task blocked — it has not completed.';
  return (
    `${who} requires user clarification before it can continue safely. The subagent is BLOCKED pending clarification — it has not completed.\n` +
    `Why it matters: ${request.whyItMatters}\n` +
    `Blocked work: ${request.blockedWork}${recommendation}\n` +
    (identityLines.length > 0 ? `${identityLines.join('\n')}\n` : '') +
    instruction
  );
}

/**
 * Resolves a capability record to the explicit tri-state. Missing metadata
 * is `unknown` — never silently upgraded to confirmed `supported`.
 */
export function resolveToolCallingCapability(
  capabilities: { toolCalling?: boolean } | null | undefined,
): ToolCallingCapability {
  if (capabilities?.toolCalling === true) return 'supported';
  if (capabilities?.toolCalling === false) return 'unsupported';
  return 'unknown';
}

/**
 * Declaration policy for `unknown` capability (explicit, documented):
 * `ask_user` stays declared — many providers publish no catalogue metadata
 * at all, and their transports gate tool execution themselves — but the
 * capability is reported as `unknown`, never as verified `supported`, and
 * prompts say so. Only an explicit `unsupported` withholds `ask_user`.
 */
export function toolCallingCapabilityAllowsAskUser(
  capability: ToolCallingCapability,
): boolean {
  return capability !== 'unsupported';
}

/**
 * @deprecated Use {@link resolveToolCallingCapability} (tri-state) plus
 * {@link toolCallingCapabilityAllowsAskUser} (declaration policy). Kept for
 * existing callers: false only on an explicit `toolCalling: false`.
 */
export function modelSupportsToolCalling(
  capabilities: { toolCalling?: boolean } | null | undefined,
): boolean {
  return capabilities?.toolCalling !== false;
}

/**
 * Resolves tool-calling capability for the exact model about to receive a
 * declaration/request. The configured (active-generator) capability record
 * is trusted only when it was recorded for that same model; a different
 * model must be evidenced by catalogue metadata for that model — a bare
 * model switch is never proof of capability.
 */
export function resolveToolCallingCapabilityForModel(input: {
  effectiveModel?: string;
  configuredModel?: string;
  configuredCapabilities?: { toolCalling?: boolean } | null;
  catalogueCapabilities?: { toolCalling?: boolean } | null;
}): ToolCallingCapability {
  const effective = input.effectiveModel?.trim();
  if (effective) {
    const configuredForEffective =
      !input.configuredModel?.trim() ||
      input.configuredModel.trim() === effective;
    if (configuredForEffective && input.configuredCapabilities) {
      const resolved = resolveToolCallingCapability(
        input.configuredCapabilities,
      );
      if (resolved !== 'unknown') return resolved;
    }
    return resolveToolCallingCapability(
      input.catalogueCapabilities ?? undefined,
    );
  }
  return resolveToolCallingCapability(
    input.configuredCapabilities ?? undefined,
  );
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
  /**
   * Tri-state capability for the exact executing model. Takes precedence
   * over `askUserAvailable`: 'unsupported' renders the blocker form,
   * 'unknown' renders the interactive form with an explicit unverified
   * capability note, 'supported' renders the interactive form plainly.
   */
  toolCallingCapability?: ToolCallingCapability;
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
- If you delegated work: only you (the primary agent) talk to the user. When a subagent result contains a \`M31A_CLARIFICATION_REQUEST:\` payload, call \`ask_user\` once with its questions preserving the options and recommendation, then re-invoke that same agent forwarding the answer verbatim together with the payload's delegation_id and clarification_request_id (via the invoke_agent parameters), so the runtime associates the answer with exactly that request. Never let several subagents question the user at once; handle pending clarifications one at a time.`;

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
  const capability: ToolCallingCapability =
    options.toolCallingCapability ??
    (options.askUserAvailable === false ? 'unsupported' : 'unknown');
  const askUserAvailable = capability !== 'unsupported';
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
      : 'The active model cannot invoke tools (its resolved capability for this exact model is unsupported), so `ask_user` is unavailable; say so explicitly in the blocker instead of pretending a question was asked.';
    return `${heading}

${limitation} Do not wait for input, silently guess a material decision, or pretend clarification occurred.

${WHEN_TO_ASK}

${INVESTIGATE_AND_DECIDE}

## Structured blocker for material decisions
When a material decision blocks safe or correct execution, stop the dependent work and report it as a blocker instead of proceeding on an invented assumption. ${BLOCKER_FIELDS}

${NOT_AUTHORIZATION}`.trim();
  }

  const capabilityNote =
    capability === 'unknown'
      ? '\nTool-calling capability for the active model is unverified (unknown): `ask_user` is declared because the provider has not reported it unsupported. If the tool is unavailable or its call fails, report a structured blocker instead of pretending a question was asked.\n'
      : '';
  return `${heading}
${capabilityNote}
${WHEN_TO_ASK}

${INVESTIGATE_AND_DECIDE}

${HOW_TO_ASK}

${NOT_AUTHORIZATION}`.trim();
}
