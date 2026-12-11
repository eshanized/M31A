import { describe, expect, it } from 'vitest';
import {
  appendClarificationPreservation,
  buildClarificationPreservationBlock,
  clarificationRequestToQuestions,
  CLARIFICATION_PROTOCOL_VERSION,
  describeClarificationEscalation,
  ensureClarificationIdentity,
  formatClarificationPayload,
  isPendingClarification,
  modelSupportsToolCalling,
  parseClarificationPayload,
  renderClarificationContinuationContext,
  renderClarificationProtocol,
  requiresClarification,
  resolveToolCallingCapability,
  resolveToolCallingCapabilityForModel,
  stripClarificationProtocol,
  toolCallingCapabilityAllowsAskUser,
  type StructuredClarificationRequest,
} from './clarification.js';
import { renderCoreAgentContract } from './prompt-contract.js';
import { composeSpecialistPrompt } from './specialist-contract.js';
import { renderTaskIntelligence } from './task-intelligence.js';
import { getCompressionPrompt, renderCoreMandates } from './snippets.js';
import { QuestionType } from '../confirmation-bus/types.js';

const sampleRequest: StructuredClarificationRequest = {
  kind: 'clarification-request',
  questions: [
    {
      question: 'How should automatic power-profile switching work?',
      header: 'Power policy',
      type: QuestionType.CHOICE,
      options: [
        {
          label: 'Fully automatic (Recommended)',
          description:
            'Switch using power source, battery, and workload; hands-off.',
        },
        {
          label: 'Automatic with overrides',
          description: 'Automatic switching plus user-configured rules.',
        },
        {
          label: 'User-controlled',
          description: 'Detect state, but users choose when to switch.',
        },
      ],
    },
  ],
  whyItMatters: 'The switching policy defines the entire UX.',
  blockedWork: 'Power daemon implementation.',
  recommendedOptionLabel: 'Fully automatic (Recommended)',
  recommendationReason: 'Matches the requested hands-off Snigdha OS default.',
  impact: 'high',
  reversible: false,
  blocksImplementation: true,
  agentName: 'engineering_researcher',
  status: 'pending',
};

describe('Universal Clarification Protocol prompt', () => {
  it('primary interactive: requires asking on material decisions, investigating first, and deciding minor details alone', () => {
    const prompt = renderClarificationProtocol({ interactive: true });
    expect(prompt).toContain('# Universal Clarification Protocol');
    expect(prompt).toContain('architecture or implementation strategy');
    expect(prompt).toContain('acceptance criteria');
    expect(prompt).toContain(
      'would choosing incorrectly cause meaningful rework',
    );
    expect(prompt).toContain('inspect what the repository');
    expect(prompt).toContain('choose the simplest maintainable default');
    expect(prompt).toContain('Use the `ask_user` tool');
    expect(prompt).toContain('2-4 meaningful options');
    expect(prompt).toContain('(Recommended)');
    expect(prompt).toContain("not the user's decision");
    expect(prompt).toContain('never re-ask an answered question');
    expect(prompt).toContain('only you (the primary agent) talk to the user');
    expect(prompt).toContain('forwarding the answer verbatim');
  });

  it('primary interactive: states clarification is not authorization', () => {
    const prompt = renderClarificationProtocol({ interactive: true });
    expect(prompt).toContain('Clarification is not authorization');
    expect(prompt).toContain('never be used to confirm tool execution');
  });

  it('specialist: escalates structurally and never asks directly', () => {
    const prompt = renderClarificationProtocol({
      interactive: true,
      role: 'specialist',
    });
    expect(prompt).toContain('M31A_CLARIFICATION_REQUEST: {json}');
    expect(prompt).toContain('withheld from delegated agents');
    expect(prompt).toContain('only the primary agent may question the user');
    expect(prompt).toContain('recommendedOptionLabel');
    expect(prompt).not.toContain('Use the `ask_user` tool');
  });

  it('non-interactive primary: structured blocker, no ask_user instruction, minor details still defaulted', () => {
    const prompt = renderClarificationProtocol({ interactive: false });
    expect(prompt).toContain('M31A_CLARIFICATION_BLOCKER: {json}');
    expect(prompt).toContain('blockedWork');
    expect(prompt).toContain('what the user must provide');
    expect(prompt).toContain('default-and-record rule');
    expect(prompt).not.toContain('Use the `ask_user` tool');
  });

  it('interactive but tool-calling unsupported: limitation is explicit with blocker fallback', () => {
    const prompt = renderClarificationProtocol({
      interactive: true,
      askUserAvailable: false,
    });
    expect(prompt).toContain('cannot invoke tools');
    expect(prompt).toContain('instead of pretending a question was asked');
    expect(prompt).toContain('M31A_CLARIFICATION_BLOCKER: {json}');
  });

  it('core contract embeds the protocol exactly once for each role', () => {
    const primary = renderCoreAgentContract(true);
    expect(primary.match(/# Universal Clarification Protocol/g)).toHaveLength(
      1,
    );
    expect(primary).toContain('Use the `ask_user` tool');

    const specialist = renderCoreAgentContract(true, { role: 'specialist' });
    expect(
      specialist.match(/# Universal Clarification Protocol/g),
    ).toHaveLength(1);
    expect(specialist).toContain('M31A_CLARIFICATION_REQUEST: {json}');
  });

  it('specialist prompt composition includes the escalation protocol', () => {
    const prompt = composeSpecialistPrompt({
      contract: {
        name: 'researcher',
        expertise: 'codebase research',
        allowedMutations: 'none',
        allowedTools: ['read_file'],
        interaction: 'non-interactive',
        completion: 'structured-output',
        failureProtocol: 'return-blocker',
        evidenceRequirements: ['cite files'],
      },
      operatingInstructions: 'Research the subsystem.',
      outputRequirements: 'Return findings.',
      failureProtocol: 'Return a blocker.',
    });
    expect(prompt).toContain('# Universal Clarification Protocol');
    expect(prompt).toContain('M31A_CLARIFICATION_REQUEST: {json}');
  });

  it('compression prompt preserves clarification answers as requirements', () => {
    const prompt = getCompressionPrompt();
    expect(prompt).toContain('authoritative requirements');
    expect(prompt).toContain('never re-asked');
  });

  it('unknown capability is explicit in the interactive protocol, not claimed as verified', () => {
    const unknown = renderClarificationProtocol({
      interactive: true,
      toolCallingCapability: 'unknown',
    });
    expect(unknown).toContain('unverified (unknown)');
    expect(unknown).toContain('Use the `ask_user` tool');
    const supported = renderClarificationProtocol({
      interactive: true,
      toolCallingCapability: 'supported',
    });
    expect(supported).not.toContain('unverified (unknown)');
    const unsupported = renderClarificationProtocol({
      interactive: true,
      toolCallingCapability: 'unsupported',
    });
    expect(unsupported).toContain('cannot invoke tools');
    expect(unsupported).toContain('M31A_CLARIFICATION_BLOCKER: {json}');
  });

  it('core mandates no longer carry conflicting clarification rules', () => {
    for (const interactive of [true, false]) {
      const mandates = renderCoreMandates({
        interactive,
        hasSkills: false,
        hasHierarchicalMemory: false,
        topicUpdateNarration: false,
      });
      expect(mandates).not.toContain(
        'only clarify if critically underspecified',
      );
      expect(mandates).not.toContain('exhausted all possible routes');
      expect(mandates).toContain('Universal Clarification Protocol');
    }
  });

  it('stripClarificationProtocol removes a primary-form section for role replacement', () => {
    const primary = renderClarificationProtocol({ interactive: true });
    const prompt = `# Core\n\n${primary}\n\n# Next Section\nkeep me`;
    const stripped = stripClarificationProtocol(prompt);
    expect(stripped).not.toContain('# Universal Clarification Protocol');
    expect(stripped).toContain('# Next Section');
    expect(stripped).toContain('keep me');
  });
});

describe('clarification wire format', () => {
  it('round-trips a structured request through format/parse', () => {
    const text = `I stopped before changing the daemon.\n${formatClarificationPayload(sampleRequest)}`;
    const parsed = parseClarificationPayload(text);
    expect(parsed).toEqual(sampleRequest);
    expect(clarificationRequestToQuestions(parsed!)).toEqual(
      sampleRequest.questions,
    );
  });

  it('parses a blocker payload with blocked status', () => {
    const blocker: StructuredClarificationRequest = {
      ...sampleRequest,
      kind: 'clarification-blocker',
      status: 'blocked',
    };
    const parsed = parseClarificationPayload(
      formatClarificationPayload(blocker),
    );
    expect(parsed?.kind).toBe('clarification-blocker');
    expect(parsed?.status).toBe('blocked');
  });

  it('returns null for ordinary text and malformed payloads', () => {
    expect(parseClarificationPayload('ordinary result')).toBeNull();
    expect(parseClarificationPayload('')).toBeNull();
    expect(parseClarificationPayload(null)).toBeNull();
    expect(parseClarificationPayload(undefined)).toBeNull();
    expect(
      parseClarificationPayload('M31A_CLARIFICATION_REQUEST: {not json'),
    ).toBeNull();
    expect(
      parseClarificationPayload(
        'M31A_CLARIFICATION_REQUEST: {"kind":"clarification-request"}',
      ),
    ).toBeNull();
  });

  it('rejects choice questions without usable options', () => {
    const payload = JSON.stringify({
      kind: 'clarification-request',
      questions: [{ question: 'Pick?', header: 'Pick', type: 'choice' }],
      whyItMatters: 'x',
      blockedWork: 'y',
    });
    expect(
      parseClarificationPayload(`M31A_CLARIFICATION_REQUEST: ${payload}`),
    ).toBeNull();
  });

  it('rejects duplicate labels, >4 options, empty descriptions, and unsupported protocol versions', () => {
    const base = {
      kind: 'clarification-request',
      protocolVersion: CLARIFICATION_PROTOCOL_VERSION,
      questions: [
        {
          question: 'Pick?',
          header: 'Pick',
          type: 'choice',
          options: [
            { label: 'A', description: 'first' },
            { label: 'B', description: 'second' },
          ],
        },
      ],
      whyItMatters: 'x',
      blockedWork: 'y',
    };
    const wrap = (o: unknown) =>
      `M31A_CLARIFICATION_REQUEST: ${JSON.stringify(o)}`;
    expect(parseClarificationPayload(wrap(base))?.questions).toHaveLength(1);
    expect(
      parseClarificationPayload(
        wrap({
          ...base,
          questions: [
            {
              ...base.questions[0],
              options: [
                { label: 'Same', description: 'one' },
                { label: 'same', description: 'two' },
              ],
            },
          ],
        }),
      ),
    ).toBeNull();
    expect(
      parseClarificationPayload(
        wrap({
          ...base,
          questions: [
            {
              ...base.questions[0],
              options: [
                { label: '1', description: 'd' },
                { label: '2', description: 'd' },
                { label: '3', description: 'd' },
                { label: '4', description: 'd' },
                { label: '5', description: 'd' },
              ],
            },
          ],
        }),
      ),
    ).toBeNull();
    expect(
      parseClarificationPayload(
        wrap({
          ...base,
          questions: [
            {
              ...base.questions[0],
              options: [
                { label: 'A', description: '' },
                { label: 'B', description: 'second' },
              ],
            },
          ],
        }),
      ),
    ).toBeNull();
    expect(
      parseClarificationPayload(
        wrap({ ...base, protocolVersion: CLARIFICATION_PROTOCOL_VERSION + 1 }),
      ),
    ).toBeNull();
    expect(
      parseClarificationPayload(wrap({ ...base, kind: 'something-else' })),
    ).toBeNull();
  });

  it('ensureClarificationIdentity assigns request/delegation identity without overwriting supplied ids', () => {
    const ensured = ensureClarificationIdentity(sampleRequest, {
      agentName: 'fallback_agent',
      delegationId: 'dlg-1',
      parentSessionId: 'sess-1',
    });
    expect(ensured.requestId).toBeTruthy();
    expect(ensured.delegationId).toBe('dlg-1');
    expect(ensured.parentSessionId).toBe('sess-1');
    expect(ensured.agentName).toBe('engineering_researcher');
    expect(ensured.protocolVersion).toBe(CLARIFICATION_PROTOCOL_VERSION);
    const again = ensureClarificationIdentity(
      { ...ensured, requestId: 'req-fixed', delegationId: 'dlg-fixed' },
      { delegationId: 'dlg-other' },
    );
    expect(again.requestId).toBe('req-fixed');
    expect(again.delegationId).toBe('dlg-fixed');
    expect(isPendingClarification(again)).toBe(true);
    expect(isPendingClarification({ ...again, status: 'answered' })).toBe(
      false,
    );
  });

  it('continuation context carries ids and the verbatim answer', () => {
    const text = renderClarificationContinuationContext({
      delegationId: 'dlg-9',
      requestId: 'req-9',
      answer: 'Use PostgreSQL.',
      questions: sampleRequest.questions,
    });
    expect(text).toContain('dlg-9');
    expect(text).toContain('req-9');
    expect(text).toContain('Use PostgreSQL.');
    expect(text).toContain('do not re-ask');
  });

  it('preservation block carries answered Q&A and pending requests from history shapes', () => {
    const history = [
      {
        parts: [
          {
            functionResponse: {
              name: 'ask_user',
              response: {
                output: JSON.stringify({
                  answers: { '0': 'SQLite (Recommended)' },
                  questions: ['Which database?'],
                }),
              },
            },
          },
        ],
      },
      {
        parts: [
          {
            text: formatClarificationPayload({
              ...sampleRequest,
              requestId: 'req-pending',
              delegationId: 'dlg-pending',
            }),
          },
        ],
      },
    ];
    const block = buildClarificationPreservationBlock(history);
    expect(block).toContain('Which database?');
    expect(block).toContain('SQLite (Recommended)');
    expect(block).toContain('req-pending');
    expect(block).toContain('dlg-pending');
    expect(block).toContain('PENDING');
    const appended = appendClarificationPreservation('summary', history);
    expect(appended).toContain('<clarification_state>');
    // Already-preserved summaries are not duplicated.
    expect(appendClarificationPreservation(appended, history)).toBe(appended);
  });

  it('describes the escalation for the primary agent without treating the recommendation as decided', () => {
    const text = describeClarificationEscalation(
      sampleRequest,
      'engineering_researcher',
    );
    expect(text).toContain(
      'engineering_researcher requires user clarification',
    );
    expect(text).toContain('Recommended option: Fully automatic (Recommended)');
    expect(text).toContain('Do not invent an answer');
    expect(text).toContain("not the user's decision");

    const nonInteractive = describeClarificationEscalation(
      sampleRequest,
      'engineering_researcher',
      false,
    );
    expect(nonInteractive).toContain('do NOT call `ask_user`');
    expect(nonInteractive).toContain('structured blocker');
    expect(nonInteractive).toContain('has not completed');
  });
});

describe('requiresClarification policy predicate', () => {
  it('requires clarification only for blocking, non-trivial, unresolved ambiguity', () => {
    expect(
      requiresClarification({
        ambiguity: 'high',
        impact: 'high',
        reversible: false,
        blocksImplementation: true,
      }),
    ).toBe(true);
    expect(
      requiresClarification({
        ambiguity: 'low',
        impact: 'high',
        reversible: false,
        blocksImplementation: true,
      }),
    ).toBe(false);
    expect(
      requiresClarification({
        ambiguity: 'high',
        impact: 'low',
        reversible: true,
        blocksImplementation: true,
      }),
    ).toBe(false);
    expect(
      requiresClarification({
        ambiguity: 'high',
        impact: 'high',
        reversible: false,
        blocksImplementation: false,
      }),
    ).toBe(false);
  });

  it('never requires re-asking an answered decision', () => {
    expect(
      requiresClarification({
        ambiguity: 'high',
        impact: 'high',
        reversible: false,
        blocksImplementation: true,
        status: 'answered',
      }),
    ).toBe(false);
  });

  it('renderTaskIntelligence is profile-free (no dead TaskProfile wiring)', () => {
    const rendered = renderTaskIntelligence();
    expect(rendered).toContain('# Task Intelligence');
    expect(rendered).not.toContain('Active task clarification assessment');
  });

  it('blocked status still requires clarification; answered does not', () => {
    expect(
      requiresClarification({
        ambiguity: 'medium',
        impact: 'medium',
        blocksImplementation: true,
        status: 'blocked',
      }),
    ).toBe(true);
  });
});

describe('modelSupportsToolCalling', () => {
  it('is false only on explicit toolCalling=false', () => {
    expect(modelSupportsToolCalling({ toolCalling: false })).toBe(false);
    expect(modelSupportsToolCalling({ toolCalling: true })).toBe(true);
    expect(modelSupportsToolCalling({})).toBe(true);
    expect(modelSupportsToolCalling(undefined)).toBe(true);
    expect(modelSupportsToolCalling(null)).toBe(true);
  });
});

describe('tool-calling capability tri-state', () => {
  it('resolves supported / unsupported / unknown explicitly', () => {
    expect(resolveToolCallingCapability({ toolCalling: true })).toBe(
      'supported',
    );
    expect(resolveToolCallingCapability({ toolCalling: false })).toBe(
      'unsupported',
    );
    expect(resolveToolCallingCapability({})).toBe('unknown');
    expect(resolveToolCallingCapability(undefined)).toBe('unknown');
    expect(resolveToolCallingCapability(null)).toBe('unknown');
    // Declaration policy: only explicit unsupported withholds ask_user.
    expect(toolCallingCapabilityAllowsAskUser('supported')).toBe(true);
    expect(toolCallingCapabilityAllowsAskUser('unknown')).toBe(true);
    expect(toolCallingCapabilityAllowsAskUser('unsupported')).toBe(false);
  });

  it('resolves for the exact model: a switch alone is never proof', () => {
    // Configured caps recorded for the active model must not leak to a
    // different routed model with no catalogue evidence.
    expect(
      resolveToolCallingCapabilityForModel({
        effectiveModel: 'routed-model',
        configuredModel: 'active-model',
        configuredCapabilities: { toolCalling: true },
      }),
    ).toBe('unknown');
    expect(
      resolveToolCallingCapabilityForModel({
        effectiveModel: 'routed-model',
        configuredModel: 'active-model',
        configuredCapabilities: { toolCalling: false },
        catalogueCapabilities: { toolCalling: true },
      }),
    ).toBe('supported');
    expect(
      resolveToolCallingCapabilityForModel({
        effectiveModel: 'active-model',
        configuredModel: 'active-model',
        configuredCapabilities: { toolCalling: false },
      }),
    ).toBe('unsupported');
  });
});
