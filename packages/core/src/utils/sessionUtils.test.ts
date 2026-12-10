import { describe, it, expect } from 'vitest';
import { convertSessionToClientHistory } from './sessionUtils.js';
import { INTERRUPTED_RESPONSE_PLACEHOLDER } from './historyHardening.js';
import { type ConversationRecord } from '../services/chatRecordingService.js';
import { CoreToolCallStatus } from '../scheduler/types.js';

describe('convertSessionToClientHistory', () => {
  it('should convert a simple conversation without tool calls', () => {
    const messages: ConversationRecord['messages'] = [
      {
        id: '1',
        type: 'user',
        timestamp: '2024-01-01T10:00:00Z',
        content: 'Hello',
      },
      {
        id: '2',
        type: 'm31a',
        timestamp: '2024-01-01T10:01:00Z',
        content: 'Hi there',
      },
    ];

    const history = convertSessionToClientHistory(messages);

    expect(history.map((h) => h.content)).toEqual([
      { role: 'user', parts: [{ text: 'Hello' }] },
      { role: 'model', parts: [{ text: 'Hi there' }] },
    ]);
  });

  it('should convert thinking tokens (thoughts) to model parts', () => {
    const messages: ConversationRecord['messages'] = [
      {
        id: '1',
        type: 'user',
        timestamp: '2024-01-01T10:00:00Z',
        content: 'Hello',
      },
      {
        id: '2',
        type: 'm31a',
        timestamp: '2024-01-01T10:01:00Z',
        content: 'Hi there',
        thoughts: [
          {
            subject: 'Thinking',
            description: 'I should be polite.',
            timestamp: '2024-01-01T10:00:50Z',
          },
        ],
      },
    ];

    const history = convertSessionToClientHistory(messages);

    expect(history.map((h) => h.content)).toEqual([
      { role: 'user', parts: [{ text: 'Hello' }] },
      {
        role: 'model',
        parts: [
          { text: '**Thinking** I should be polite.', thought: true },
          { text: 'Hi there' },
        ],
      },
    ]);
  });

  it('should ignore info, error, and slash commands', () => {
    const messages: ConversationRecord['messages'] = [
      {
        id: '1',
        type: 'info',
        timestamp: '2024-01-01T10:00:00Z',
        content: 'System info',
      },
      {
        id: '2',
        type: 'user',
        timestamp: '2024-01-01T10:01:00Z',
        content: '/clear',
      },
      {
        id: '3',
        type: 'user',
        timestamp: '2024-01-01T10:02:00Z',
        content: '?help',
      },
      {
        id: '4',
        type: 'user',
        timestamp: '2024-01-01T10:03:00Z',
        content: 'Actual query',
      },
    ];

    const history = convertSessionToClientHistory(messages);

    expect(history.map((h) => h.content)).toEqual([
      { role: 'user', parts: [{ text: 'Actual query' }] },
    ]);
  });

  it('should ignore <session_context> and <hook_context>', () => {
    const messages: ConversationRecord['messages'] = [
      {
        id: '1',
        type: 'user',
        timestamp: '2024-01-01T10:00:00Z',
        content: '<session_context>\nOld context\n</session_context>',
      },
      {
        id: '2',
        type: 'user',
        timestamp: '2024-01-01T10:01:00Z',
        content: '<hook_context>\nOld hook context\n</hook_context>',
      },
      {
        id: '3',
        type: 'user',
        timestamp: '2024-01-01T10:02:00Z',
        content: 'Actual query',
      },
    ];

    const history = convertSessionToClientHistory(messages);

    expect(history.map((h) => h.content)).toEqual([
      { role: 'user', parts: [{ text: 'Actual query' }] },
    ]);
  });

  it('should correctly map tool calls and their responses', () => {
    const messages: ConversationRecord['messages'] = [
      {
        id: 'msg1',
        type: 'user',
        timestamp: '2024-01-01T10:00:00Z',
        content: 'List files',
      },
      {
        id: 'msg2',
        type: 'm31a',
        timestamp: '2024-01-01T10:01:00Z',
        content: 'Let me check.',
        toolCalls: [
          {
            id: 'call123',
            name: 'ls',
            args: { dir: '.' },
            status: CoreToolCallStatus.Success,
            timestamp: '2024-01-01T10:01:05Z',
            result: 'file.txt',
          },
        ],
      },
    ];

    const history = convertSessionToClientHistory(messages);

    expect(history).toEqual([
      {
        id: 'msg1',
        content: { role: 'user', parts: [{ text: 'List files' }] },
      },
      {
        id: 'msg2',
        content: {
          role: 'model',
          parts: [
            { text: 'Let me check.' },
            { functionCall: { name: 'ls', args: { dir: '.' }, id: 'call123' } },
          ],
        },
      },
      {
        id: 'msg2_response',
        content: {
          role: 'user',
          parts: [
            {
              functionResponse: {
                id: 'call123',
                name: 'ls',
                response: { output: 'file.txt' },
              },
            },
          ],
        },
      },
    ]);
  });

  it('should not synthesize duplicate tool response turns when a recorded user functionResponse turn follows', () => {
    const messages: ConversationRecord['messages'] = [
      {
        id: 'msg1',
        type: 'user',
        timestamp: '2024-01-01T10:00:00Z',
        content: 'List files',
      },
      {
        id: 'msg2',
        type: 'm31a',
        timestamp: '2024-01-01T10:01:00Z',
        content: [
          { text: 'Let me check.' },
          { functionCall: { id: 'call123', name: 'ls', args: { dir: '.' } } },
        ],
        toolCalls: [
          {
            id: 'call123',
            name: 'ls',
            args: { dir: '.' },
            status: CoreToolCallStatus.Success,
            timestamp: '2024-01-01T10:01:05Z',
            result: [
              {
                functionResponse: {
                  id: 'call123',
                  name: 'ls',
                  response: { output: 'file.txt' },
                },
              },
            ],
          },
        ],
      },
      {
        id: 'msg3',
        type: 'user',
        timestamp: '2024-01-01T10:01:06Z',
        content: [
          {
            functionResponse: {
              id: 'call123',
              name: 'ls',
              response: { output: 'file.txt' },
            },
          },
        ],
      },
    ];

    const history = convertSessionToClientHistory(messages);

    expect(history).toEqual([
      {
        id: 'msg1',
        content: { role: 'user', parts: [{ text: 'List files' }] },
      },
      {
        id: 'msg2',
        content: {
          role: 'model',
          parts: [
            { text: 'Let me check.' },
            { functionCall: { id: 'call123', name: 'ls', args: { dir: '.' } } },
          ],
        },
      },
      {
        id: 'msg3',
        content: {
          role: 'user',
          parts: [
            {
              functionResponse: {
                id: 'call123',
                name: 'ls',
                response: { output: 'file.txt' },
              },
            },
          ],
        },
      },
    ]);
  });

  it('should handle parallel tool calls in a single turn without duplicating responses', () => {
    const respA = {
      functionResponse: {
        id: 'callA',
        name: 'read_file',
        response: { output: 'contents A' },
      },
    };
    const respB = {
      functionResponse: {
        id: 'callB',
        name: 'read_file',
        response: { output: 'contents B' },
      },
    };

    const messages: ConversationRecord['messages'] = [
      {
        id: 'msg1',
        type: 'user',
        timestamp: '2024-01-01T10:00:00Z',
        content: 'Read both files',
      },
      {
        id: 'msg2',
        type: 'm31a',
        timestamp: '2024-01-01T10:01:00Z',
        content: [
          {
            functionCall: {
              id: 'callA',
              name: 'read_file',
              args: { path: 'a.txt' },
            },
          },
          {
            functionCall: {
              id: 'callB',
              name: 'read_file',
              args: { path: 'b.txt' },
            },
          },
        ],
        toolCalls: [
          {
            id: 'callA',
            name: 'read_file',
            args: { path: 'a.txt' },
            status: CoreToolCallStatus.Success,
            timestamp: '2024-01-01T10:01:05Z',
            result: [respA, respB],
          },
          {
            id: 'callB',
            name: 'read_file',
            args: { path: 'b.txt' },
            status: CoreToolCallStatus.Success,
            timestamp: '2024-01-01T10:01:05Z',
            result: [respA, respB],
          },
        ],
      },
      {
        id: 'msg3',
        type: 'user',
        timestamp: '2024-01-01T10:01:06Z',
        content: [respA, respB],
      },
    ];

    const history = convertSessionToClientHistory(messages);

    expect(history).toEqual([
      {
        id: 'msg1',
        content: { role: 'user', parts: [{ text: 'Read both files' }] },
      },
      {
        id: 'msg2',
        content: {
          role: 'model',
          parts: [
            {
              functionCall: {
                id: 'callA',
                name: 'read_file',
                args: { path: 'a.txt' },
              },
            },
            {
              functionCall: {
                id: 'callB',
                name: 'read_file',
                args: { path: 'b.txt' },
              },
            },
          ],
        },
      },
      {
        id: 'msg3',
        content: {
          role: 'user',
          parts: [respA, respB],
        },
      },
    ]);
  });

  it('should deduplicate already corrupted history containing duplicate functionResponse parts', () => {
    const dupResp = {
      functionResponse: {
        id: 'call123',
        name: 'ls',
        response: { output: 'file.txt' },
      },
    };

    const messages: ConversationRecord['messages'] = [
      {
        id: 'msg1',
        type: 'user',
        timestamp: '2024-01-01T10:00:00Z',
        content: 'List files',
      },
      {
        id: 'msg2',
        type: 'm31a',
        timestamp: '2024-01-01T10:01:00Z',
        content: [
          { functionCall: { id: 'call123', name: 'ls', args: { dir: '.' } } },
        ],
        toolCalls: [
          {
            id: 'call123',
            name: 'ls',
            args: { dir: '.' },
            status: CoreToolCallStatus.Success,
            timestamp: '2024-01-01T10:01:05Z',
            result: [dupResp, dupResp],
          },
        ],
      },
      {
        id: 'msg2_response',
        type: 'user',
        timestamp: '2024-01-01T10:01:05Z',
        content: [dupResp, dupResp],
      },
      {
        id: 'msg3',
        type: 'user',
        timestamp: '2024-01-01T10:01:06Z',
        content: [dupResp],
      },
    ];

    const history = convertSessionToClientHistory(messages);

    expect(history).toEqual([
      {
        id: 'msg1',
        content: { role: 'user', parts: [{ text: 'List files' }] },
      },
      {
        id: 'msg2',
        content: {
          role: 'model',
          parts: [
            { functionCall: { id: 'call123', name: 'ls', args: { dir: '.' } } },
          ],
        },
      },
      {
        id: 'msg2_response',
        content: {
          role: 'user',
          parts: [dupResp],
        },
      },
    ]);
  });

  it('should merge synthesized missing tool responses into the subsequent user turn without creating consecutive user turns', () => {
    const respA = {
      functionResponse: {
        id: 'callA',
        name: 'read_file',
        response: { output: 'contents A' },
      },
    };
    const respB = {
      functionResponse: {
        id: 'callB',
        name: 'read_file',
        response: { output: 'contents B' },
      },
    };

    const messages: ConversationRecord['messages'] = [
      {
        id: 'msg1',
        type: 'user',
        timestamp: '2024-01-01T10:00:00Z',
        content: 'Read both files',
      },
      {
        id: 'msg2',
        type: 'm31a',
        timestamp: '2024-01-01T10:01:00Z',
        content: [
          {
            functionCall: {
              id: 'callA',
              name: 'read_file',
              args: { path: 'a.txt' },
            },
          },
          {
            functionCall: {
              id: 'callB',
              name: 'read_file',
              args: { path: 'b.txt' },
            },
          },
        ],
        toolCalls: [
          {
            id: 'callA',
            name: 'read_file',
            args: { path: 'a.txt' },
            status: CoreToolCallStatus.Success,
            timestamp: '2024-01-01T10:01:05Z',
            result: [respA],
          },
          {
            id: 'callB',
            name: 'read_file',
            args: { path: 'b.txt' },
            status: CoreToolCallStatus.Success,
            timestamp: '2024-01-01T10:01:05Z',
            result: [respB],
          },
        ],
      },
      {
        id: 'msg3',
        type: 'user',
        timestamp: '2024-01-01T10:01:06Z',
        content: [respA],
      },
    ];

    const history = convertSessionToClientHistory(messages);

    expect(history).toEqual([
      {
        id: 'msg1',
        content: { role: 'user', parts: [{ text: 'Read both files' }] },
      },
      {
        id: 'msg2',
        content: {
          role: 'model',
          parts: [
            {
              functionCall: {
                id: 'callA',
                name: 'read_file',
                args: { path: 'a.txt' },
              },
            },
            {
              functionCall: {
                id: 'callB',
                name: 'read_file',
                args: { path: 'b.txt' },
              },
            },
          ],
        },
      },
      {
        id: 'msg3',
        content: {
          role: 'user',
          parts: [respA, respB],
        },
      },
    ]);
  });

  it('should preserve multi-modal parts (inlineData)', () => {
    const messages: ConversationRecord['messages'] = [
      {
        id: 'msg1',
        type: 'user',
        timestamp: '2024-01-01T10:00:00Z',
        content: [
          { text: 'Look at this image' },
          { inlineData: { mimeType: 'image/png', data: 'base64data' } },
        ],
      },
    ];

    const history = convertSessionToClientHistory(messages);

    expect(history.map((h) => h.content)).toEqual([
      {
        role: 'user',
        parts: [
          { text: 'Look at this image' },
          { inlineData: { mimeType: 'image/png', data: 'base64data' } },
        ],
      },
    ]);
  });

  it('should safely skip user messages with undefined content', () => {
    const messages = [
      {
        id: 'msg1',
        type: 'user',
        timestamp: '2024-01-01T10:00:00Z',
        content: undefined,
      },
      {
        id: 'msg2',
        type: 'user',
        timestamp: '2024-01-01T10:01:00Z',
        content: 'Valid query',
      },
    ] as unknown as ConversationRecord['messages'];

    const history = convertSessionToClientHistory(messages);

    expect(history).toEqual([
      {
        id: 'msg2',
        content: {
          role: 'user',
          parts: [{ text: 'Valid query' }],
        },
      },
    ]);
  });

  it('returns an empty array when messages is undefined', () => {
    expect(convertSessionToClientHistory(undefined)).toEqual([]);
  });

  it('synthesizes an interrupted functionResponse when a recorded tool call has no result', () => {
    const messages: ConversationRecord['messages'] = [
      {
        id: 'msg1',
        type: 'user',
        timestamp: '2024-01-01T10:00:00Z',
        content: 'Run bash work.sh',
      },
      {
        id: 'msg2',
        type: 'm31a',
        timestamp: '2024-01-01T10:00:05Z',
        content: 'I will run bash work.sh',
        toolCalls: [
          {
            id: 'call-interrupted',
            name: 'run_shell_command',
            args: { command: 'bash work.sh' },
            status: CoreToolCallStatus.Scheduled,
            timestamp: '2024-01-01T10:00:05Z',
            result: null,
          },
        ],
      },
    ];

    const history = convertSessionToClientHistory(messages);

    expect(history).toEqual([
      {
        id: 'msg1',
        content: {
          role: 'user',
          parts: [{ text: 'Run bash work.sh' }],
        },
      },
      {
        id: 'msg2',
        content: {
          role: 'model',
          parts: [
            { text: 'I will run bash work.sh' },
            {
              functionCall: {
                id: 'call-interrupted',
                name: 'run_shell_command',
                args: { command: 'bash work.sh' },
              },
            },
          ],
        },
      },
      {
        id: 'msg2_response',
        content: {
          role: 'user',
          parts: [
            {
              functionResponse: {
                id: 'call-interrupted',
                name: 'run_shell_command',
                response: {
                  output:
                    'Command execution was interrupted or cancelled before completion. It may have executed partially or completed — check system state before running again.',
                  error: 'Operation interrupted or cancelled.',
                },
              },
            },
          ],
        },
      },
    ]);
  });

  it.each([
    'interrupted',
    'cancelled',
    'failed',
    'superseded',
    'streaming',
  ] as const)(
    'includes a text-only %s assistant turn in model history with an interruption marker',
    (turnStatus) => {
      const messages: ConversationRecord['messages'] = [
        {
          id: 'msg1',
          type: 'user',
          timestamp: '2024-01-01T10:00:00Z',
          content: 'Do the thing',
        },
        {
          id: 'msg2',
          type: 'm31a',
          timestamp: '2024-01-01T10:00:05Z',
          content: 'partial answer that never completed',
          turnStatus,
          turnId: 'msg2',
          attemptId: 'attempt-1',
          attemptIndex: 0,
        },
        {
          id: 'msg3',
          type: 'user',
          timestamp: '2024-01-01T10:01:00Z',
          content: 'Continue please',
        },
      ];

      const history = convertSessionToClientHistory(messages);

      // The incomplete model turn is restored with its partial text plus
      // an interruption marker, so the originating prompt and "Continue"
      // stay separate turns instead of coalescing into one user turn.
      expect(history.map((h) => h.id)).toEqual(['msg1', 'msg2', 'msg3']);
      expect(history[1].content.role).toBe('model');
      const markerText = history[1].content.parts?.[0]?.text ?? '';
      expect(markerText).toContain('partial answer that never completed');
      expect(markerText).toContain(INTERRUPTED_RESPONSE_PLACEHOLDER);
    },
  );

  it('restores an interrupted turn with no received text as a placeholder-only model turn', () => {
    const messages: ConversationRecord['messages'] = [
      {
        id: 'msg1',
        type: 'user',
        timestamp: '2024-01-01T10:00:00Z',
        content: 'Do the thing',
      },
      {
        id: 'msg2',
        type: 'm31a',
        timestamp: '2024-01-01T10:00:05Z',
        content: '',
        turnStatus: 'failed',
        turnId: 'msg2',
        attemptId: 'attempt-1',
        attemptIndex: 0,
      },
      {
        id: 'msg3',
        type: 'user',
        timestamp: '2024-01-01T10:01:00Z',
        content: 'Continue please',
      },
    ];

    const history = convertSessionToClientHistory(messages);

    expect(history.map((h) => h.id)).toEqual(['msg1', 'msg2', 'msg3']);
    expect(history[1].content).toEqual({
      role: 'model',
      parts: [{ text: INTERRUPTED_RESPONSE_PLACEHOLDER }],
    });
  });

  it('does not double-annex the marker when in-process preservation already recorded it', () => {
    const markedText = `partial progress\n\n${INTERRUPTED_RESPONSE_PLACEHOLDER} (cause: failed: provider stream dropped)`;
    const messages: ConversationRecord['messages'] = [
      {
        id: 'msg1',
        type: 'user',
        timestamp: '2024-01-01T10:00:00Z',
        content: 'Do the thing',
      },
      {
        id: 'msg2',
        type: 'm31a',
        timestamp: '2024-01-01T10:00:05Z',
        content: [{ text: markedText }],
        turnStatus: 'failed',
        turnId: 'msg2',
        attemptId: 'attempt-1',
        attemptIndex: 0,
      },
      {
        id: 'msg3',
        type: 'user',
        timestamp: '2024-01-01T10:01:00Z',
        content: 'Continue please',
      },
    ];

    const history = convertSessionToClientHistory(messages);

    expect(history.map((h) => h.id)).toEqual(['msg1', 'msg2', 'msg3']);
    const restoredText = history[1].content.parts?.[0]?.text ?? '';
    expect(restoredText).toBe(markedText);
    expect(restoredText.split(INTERRUPTED_RESPONSE_PLACEHOLDER)).toHaveLength(
      2,
    );
  });

  it('keeps a completed assistant turn and legacy turns without status', () => {
    const messages: ConversationRecord['messages'] = [
      {
        id: 'msg1',
        type: 'user',
        timestamp: '2024-01-01T10:00:00Z',
        content: 'First',
      },
      {
        id: 'msg2',
        type: 'm31a',
        timestamp: '2024-01-01T10:00:05Z',
        content: 'completed answer',
        turnStatus: 'completed',
      },
      {
        id: 'msg3',
        type: 'user',
        timestamp: '2024-01-01T10:01:00Z',
        content: 'Second',
      },
      {
        // Legacy record: no turnStatus. Must not be reinterpreted.
        id: 'msg4',
        type: 'm31a',
        timestamp: '2024-01-01T10:01:05Z',
        content: 'legacy answer',
      },
    ];

    const history = convertSessionToClientHistory(messages);
    expect(history.map((h) => h.id)).toEqual(['msg1', 'msg2', 'msg3', 'msg4']);
  });

  it('keeps an interrupted turn that carries tool calls so responses stay paired', () => {
    const messages: ConversationRecord['messages'] = [
      {
        id: 'msg1',
        type: 'user',
        timestamp: '2024-01-01T10:00:00Z',
        content: 'Run it',
      },
      {
        id: 'msg2',
        type: 'm31a',
        timestamp: '2024-01-01T10:00:05Z',
        content: 'running now',
        turnStatus: 'interrupted',
        toolCalls: [
          {
            id: 'call-1',
            name: 'read_file',
            args: { path: 'a.txt' },
            status: CoreToolCallStatus.Executing,
            timestamp: '2024-01-01T10:00:05Z',
          },
        ],
      },
    ];

    const history = convertSessionToClientHistory(messages);
    expect(history.map((h) => h.id)).toEqual(['msg1', 'msg2', 'msg2_response']);
    const responsePart = history[2].content.parts?.[0];
    expect(responsePart?.functionResponse?.response).toMatchObject({
      error: 'Operation interrupted or cancelled.',
    });
  });
});
