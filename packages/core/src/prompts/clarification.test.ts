import { describe, expect, it } from 'vitest';
import {
  clarificationRequestToQuestions,
  describeClarificationEscalation,
  formatClarificationPayload,
  modelSupportsToolCalling,
  parseClarificationPayload,
  renderClarificationProtocol,
  requiresClarification,
  type StructuredClarificationRequest,
} from './clarification.js';
import { renderCoreAgentContract } from './prompt-contract.js';
import { composeSpecialistPrompt } from './specialist-contract.js';
import {
  deriveClarificationRequirement,
  renderTaskIntelligence,
  type TaskProfile,
} from './task-intelligence.js';
import { getCompressionPrompt } from './snippets.js';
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
  });
});

describe('requiresClarification / TaskProfile integration', () => {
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

  const baseProfile: TaskProfile = {
    kind: 'implementation',
    mutatesWorkspace: true,
    mutatesExternalState: false,
    complexity: 'large',
    risk: 'high',
    ambiguity: 'high',
    verificationDepth: 'regression',
    escalationRequired: false,
  };

  it('deriveClarificationRequirement reflects answered vs pending profiles', () => {
    expect(deriveClarificationRequirement(baseProfile).required).toBe(false);
    expect(
      deriveClarificationRequirement({
        ...baseProfile,
        clarification: {
          materialDecision: 'power switching policy',
          impact: 'high',
          reversible: false,
          blocksImplementation: true,
          status: 'answered',
        },
      }),
    ).toEqual({
      required: false,
      reason: 'clarification already answered',
    });
    expect(
      deriveClarificationRequirement({
        ...baseProfile,
        clarification: {
          materialDecision: 'power switching policy',
          impact: 'high',
          reversible: false,
          blocksImplementation: true,
          status: 'pending',
        },
      }).required,
    ).toBe(true);
  });

  it('renderTaskIntelligence surfaces the assessment only when a profile decision is recorded', () => {
    expect(renderTaskIntelligence()).not.toContain(
      'Active task clarification assessment',
    );
    const pending = renderTaskIntelligence({
      ...baseProfile,
      clarification: {
        materialDecision: 'power switching policy',
        impact: 'high',
        reversible: false,
        blocksImplementation: true,
        status: 'pending',
      },
    });
    expect(pending).toContain('REQUIRED before dependent implementation');
    expect(pending).toContain('power switching policy');
    const answered = renderTaskIntelligence({
      ...baseProfile,
      clarification: {
        materialDecision: 'power switching policy',
        impact: 'high',
        reversible: false,
        blocksImplementation: true,
        status: 'answered',
      },
    });
    expect(answered).toContain('not required');
    expect(answered).toContain('already answered');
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
