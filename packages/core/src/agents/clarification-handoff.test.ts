import { describe, expect, it, beforeEach } from 'vitest';
import { ClarificationHandoffRegistry } from './clarification-handoff.js';
import type { StructuredClarificationRequest } from '../prompts/clarification.js';
import { QuestionType } from '../confirmation-bus/types.js';

function makeRequest(
  overrides: Partial<StructuredClarificationRequest> = {},
): StructuredClarificationRequest {
  return {
    kind: 'clarification-request',
    protocolVersion: 1,
    requestId: 'req-1',
    delegationId: 'dlg-1',
    agentName: 'researcher',
    questions: [
      {
        question: 'Which database?',
        header: 'Database',
        type: QuestionType.CHOICE,
        options: [
          { label: 'PostgreSQL', description: 'Server-based relational' },
          { label: 'SQLite', description: 'Embedded single-file' },
        ],
      },
    ],
    whyItMatters: 'Storage semantics differ.',
    blockedWork: 'Schema implementation.',
    impact: 'high',
    reversible: false,
    blocksImplementation: true,
    status: 'pending',
    ...overrides,
  };
}

describe('ClarificationHandoffRegistry', () => {
  let registry: ClarificationHandoffRegistry;

  beforeEach(() => {
    registry = new ClarificationHandoffRegistry();
    registry.registerPending({
      delegationId: 'dlg-1',
      requestId: 'req-1',
      agentName: 'researcher',
      request: makeRequest(),
      originalPrompt: 'Implement the storage layer for the notes app.',
    });
  });

  it('answers the correct request and marks it answered exactly once', () => {
    const entry = registry.answerPending({
      delegationId: 'dlg-1',
      requestId: 'req-1',
      answer: 'PostgreSQL',
    });
    expect(entry.status).toBe('answered');
    expect(entry.answer).toBe('PostgreSQL');
    expect(entry.request.status).toBe('answered');
    expect(registry.listPending()).toHaveLength(0);
    // Idempotent redelivery of the identical answer is allowed.
    expect(
      registry.answerPending({
        delegationId: 'dlg-1',
        requestId: 'req-1',
        answer: 'PostgreSQL',
      }).status,
    ).toBe('answered');
  });

  it('refuses to overwrite an answered decision with a different answer', () => {
    registry.answerPending({
      delegationId: 'dlg-1',
      requestId: 'req-1',
      answer: 'PostgreSQL',
    });
    expect(() =>
      registry.answerPending({
        delegationId: 'dlg-1',
        requestId: 'req-1',
        answer: 'SQLite',
      }),
    ).toThrow(/already answered/);
  });

  it('rejects the right requestId under the wrong delegation (no cross-delivery)', () => {
    expect(() =>
      registry.answerPending({
        delegationId: 'dlg-other',
        requestId: 'req-1',
        answer: 'PostgreSQL',
      }),
    ).toThrow(/belongs to delegation dlg-1/);
    expect(registry.get('dlg-1', 'req-1')?.status).toBe('pending');
  });

  it('rejects empty answers (dismissal is not an answer)', () => {
    expect(() =>
      registry.answerPending({
        delegationId: 'dlg-1',
        requestId: 'req-1',
        answer: '  ',
      }),
    ).toThrow(/non-empty/);
  });

  it('isolates multiple pending delegations and allows a second request on a new id', () => {
    registry.registerPending({
      delegationId: 'dlg-2',
      requestId: 'req-2',
      agentName: 'generalist',
      request: makeRequest({ requestId: 'req-2', delegationId: 'dlg-2' }),
      originalPrompt: 'Second delegated task.',
    });
    expect(registry.listPending()).toHaveLength(2);

    registry.answerPending({
      delegationId: 'dlg-1',
      requestId: 'req-1',
      answer: 'PostgreSQL',
    });
    // dlg-2 remains pending, untouched by dlg-1's answer.
    expect(registry.get('dlg-2', 'req-2')?.status).toBe('pending');

    // A second clarification on dlg-1 is a new request identity.
    registry.registerPending({
      delegationId: 'dlg-1',
      requestId: 'req-3',
      agentName: 'researcher',
      request: makeRequest({ requestId: 'req-3', delegationId: 'dlg-1' }),
      originalPrompt: 'Implement the storage layer for the notes app.',
    });
    expect(registry.listForDelegation('dlg-1')).toHaveLength(2);
    // The old answer cannot satisfy the new request.
    expect(() =>
      registry.answerPending({
        delegationId: 'dlg-1',
        requestId: 'req-unknown',
        answer: 'PostgreSQL',
      }),
    ).toThrow(/Unknown clarification request/);
    expect(registry.get('dlg-1', 'req-3')?.status).toBe('pending');
  });

  it('builds a continuation prompt from the original task plus verbatim Q&A', () => {
    const entry = registry.answerPending({
      delegationId: 'dlg-1',
      requestId: 'req-1',
      answer: 'PostgreSQL',
    });
    const prompt = registry.buildContinuationPrompt(
      entry,
      'Proceed with schema now.',
    );
    expect(prompt).toContain('Implement the storage layer');
    expect(prompt).toContain('Which database?');
    expect(prompt).toContain('PostgreSQL');
    expect(prompt).toContain('dlg-1');
    expect(prompt).toContain('req-1');
    expect(prompt).toContain('Proceed with schema now.');
  });
});
