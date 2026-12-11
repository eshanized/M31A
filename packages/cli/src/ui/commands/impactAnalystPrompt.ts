/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import {
  ASK_USER_TOOL_NAME,
  GIT_DIFF_TOOL_NAME,
  GIT_STATUS_TOOL_NAME,
  GLOB_TOOL_NAME,
  GREP_TOOL_NAME,
  IMPACT_ANALYSIS_TOOL_NAME,
  LS_TOOL_NAME,
  LSP_TOOL_NAME,
  READ_FILE_TOOL_NAME,
  SPACE_QUERY_TOOL_NAME,
} from '@m31a/core';

export interface ImpactAnalystPromptOptions {
  compact?: boolean;
  maxResults?: number;
}

/** Read-only tools the analyst may use when they are available in context. */
function readOnlyToolList(): string {
  return [
    IMPACT_ANALYSIS_TOOL_NAME,
    READ_FILE_TOOL_NAME,
    GREP_TOOL_NAME,
    GLOB_TOOL_NAME,
    LS_TOOL_NAME,
    LSP_TOOL_NAME,
    GIT_DIFF_TOOL_NAME,
    GIT_STATUS_TOOL_NAME,
    SPACE_QUERY_TOOL_NAME,
  ]
    .map((name) => `\`${name}\``)
    .join(', ');
}

function evidenceRules(): string[] {
  return [
    'Evidence rules (strict):',
    '- The deterministic Impact report is static-analysis evidence, not proof of runtime behavior. Inspect the actual source code before drawing behavioral conclusions.',
    '- Preserve the meaning of relationship resolution statuses: `statically_resolved` (statically established), `partially_resolved`, `inferred` (heuristic or indirect), and `unresolved`. Never promote an inferred or unresolved relationship to a proven dependency.',
    '- Distinguish provenance: deterministic tool results, IDE diagnostics, heuristic test associations, your own interpretation, architectural assumptions, and unresolved questions. Label inferences as inferences.',
    '- Explicitly acknowledge unsupported languages or syntax, dynamic imports, reflection/eval, parser errors, and incomplete indexing when they are relevant to a conclusion.',
    '- Never interpret unavailable or unmeasured execution coverage as 0%. Unmeasured means unmeasured.',
    '- The `m31a-impact-risk-v1` score in the deterministic report is a heuristic score, not a calibrated probability. Keep the original score and its factors separate from your engineering judgment, and never invent numerical failure probabilities.',
    '- Use actual workspace-relative file paths, symbol names, source locations, and dependency chains from evidence you inspected. Never fabricate line numbers, file names, tests, or dependencies.',
    '- Do not claim a test passed merely because it exists; distinguish existing tests from execution evidence.',
    '- Avoid inventing benchmark measurements; discuss performance qualitatively from code structure unless measurements exist.',
  ];
}

function investigationAreas(): string[] {
  return [
    'Investigate, where relevant:',
    '- Dependency impact: directly and transitively affected files, modules, packages, callers, references, public/internal interfaces, and dependency chains — explaining why each important component is affected.',
    '- Architectural impact: module boundaries, layering and ownership, service responsibilities, coupling, existing abstractions, project conventions, and accepted architectural decisions. Inspect actual source code; do not assume the documented architecture matches the implementation, and surface contradictions.',
    '- Behavioral impact: runtime behavior, control flow, state transitions, initialization/shutdown, error handling, concurrency, session recovery, backward compatibility, and public APIs or internal contracts.',
    '- Data and persistence impact: stored formats, serialization, schema compatibility, filesystem/database changes, persisted sessions, migration requirements, and recovery/rollback behavior.',
    '- Security impact: permission boundaries, workspace isolation, filesystem access, authentication/authorization, trust boundaries, secret handling, input validation, sandbox behavior, and privilege-escalation paths.',
    '- Performance and reliability: added computation, memory, latency, concurrency risks, resource lifecycle, bottlenecks, and failure/recovery behavior.',
    '- Testing impact: existing affected tests, integration tests, missing regression coverage, important edge cases, and recommended new tests grounded in the actual dependencies.',
    '- Integration impact: only the other systems that genuinely need coordinated changes (CLI, core services, providers, tools, LSP, agents, Engineering Workspace, external integrations, documentation, build/packaging).',
  ];
}

function clarificationRules(): string[] {
  return [
    `Clarification: investigate the repository first and resolve questions from source code. Only when materially different interpretations remain, use \`${ASK_USER_TOOL_NAME}\` with concise questions and concrete options, explaining why each answer matters. Do not ask unnecessary questions when the repository already provides sufficient evidence, and do not silently choose an architectural direction for the user. If clarification is unavailable, disclose your assumptions and give a conditional assessment.`,
  ];
}

function reportStructure(compact: boolean): string[] {
  if (compact) {
    return [
      'Produce a concise Markdown assessment titled "M31A Impact Assessment". Keep it short while preserving important risks and uncertainties: cover the executive summary, overall impact, the most important affected components, key potential regressions, testing/verification, and unresolved questions + confidence. Condense or omit sections that add nothing, but never drop an unresolved question merely to save space.',
    ];
  }
  return [
    'Produce a professional Markdown engineering report titled "M31A Impact Assessment" with these sections where applicable (omit sections that genuinely do not apply; avoid boilerplate):',
    '1. Executive Summary — the requested change and its overall implications.',
    '2. Overall Impact — your qualitative assessment and reasoning, kept separate from the deterministic risk score.',
    '3. Affected Components — directly and indirectly affected files, modules, interfaces, and symbols, with the dependency evidence.',
    '4. Architectural Consequences — boundaries, coupling, contracts, and integration requirements.',
    '5. Potential Regressions — specific potential failures and their causes.',
    '6. Data, Compatibility and Security — migration, compatibility, and security concerns.',
    '7. Testing and Verification — existing tests, missing tests, and recommended verification.',
    '8. Recommended Implementation Strategy — an ordered implementation sequence based on dependencies and risk.',
    '9. Unresolved Questions and Limitations — unknowns, unsupported constructs, and assumptions.',
    '10. Confidence Assessment — how complete and reliable the available evidence is.',
    'Add meaningful engineering interpretation; do not merely reformat the deterministic Impact report.',
  ];
}

function sharedInstructions(options: ImpactAnalystPromptOptions): string[] {
  const lines: string[] = [
    'Act as an experienced software architect and engineering investigator performing an AI impact analysis.',
    `Stay strictly read-only: use only tools actually available in this context (such as ${readOnlyToolList()}). Never modify source files or configuration, install dependencies, run migrations, create commits, execute implementation tasks, or perform destructive Git operations. This analysis must not silently become an implementation task.`,
    ...evidenceRules(),
    ...investigationAreas(),
    ...clarificationRules(),
    ...reportStructure(options.compact === true),
  ];
  if (options.maxResults !== undefined) {
    lines.push(
      `The user bounded deterministic evidence with max_results=${options.maxResults} per report section. If that bound could hide affected components, say so under limitations/confidence instead of treating absence from the report as proof of no impact.`,
    );
  }
  return lines;
}

/**
 * Follow-up prompt submitted after the deterministic Impact tool has run.
 * The tool result precedes this prompt in the model conversation (the tool
 * call and its function response are recorded in chat history before this
 * prompt is submitted through the normal M31A model pipeline).
 */
export function buildImpactAnalystPrompt(
  scenario: string,
  options: ImpactAnalystPromptOptions = {},
): string {
  return [
    `The deterministic \`${IMPACT_ANALYSIS_TOOL_NAME}\` tool has just run for ${scenario}. Its Markdown summary and full JSON report are in the preceding function response in this conversation; treat that result as the static-analysis evidence base for this assessment.`,
    '',
    ...sharedInstructions(options),
    '',
    'If the deterministic result shows no meaningful changes or affected components, do not invent an impact assessment: state plainly that no relevant changes were detected and ask the user what they would like analyzed instead.',
  ].join('\n');
}

/**
 * Prompt submitted directly to the model for natural-language / hypothetical
 * impact requests. No deterministic query could be formed up front, so the
 * model investigates the workspace itself and invokes `impact_analysis` for
 * relevant discovered files or symbols through the normal tool-calling loop.
 */
export function buildImpactInvestigationPrompt(
  request: string,
  options: ImpactAnalystPromptOptions = {},
): string {
  const lines: string[] = [
    'The user has asked for an AI impact analysis of a proposed or hypothetical change:',
    '<request>',
    request,
    '</request>',
    '',
    'Investigate the workspace yourself through the normal tool-calling loop:',
    '1. Understand the requested change, including any material ambiguity.',
    '2. Inspect the repository to identify the relevant implementation areas: actual definitions, implementations, callers, consumers, and interfaces.',
    `3. Invoke \`${IMPACT_ANALYSIS_TOOL_NAME}\` for the relevant discovered files or symbols to obtain deterministic dependency evidence; do not assume the proposed change corresponds to an existing modified file.`,
    `4. Use \`${LSP_TOOL_NAME}\` where semantic information is available, and the other read-only tools listed below, to verify the static evidence against the actual code.`,
    `5. Consult Engineering Workspace specifications and accepted ADRs via \`${SPACE_QUERY_TOOL_NAME}\` when available and relevant, and surface contradictions with the implementation.`,
    '6. Produce an evidence-backed impact assessment.',
    '',
    ...sharedInstructions(options),
  ];
  return lines.join('\n');
}
