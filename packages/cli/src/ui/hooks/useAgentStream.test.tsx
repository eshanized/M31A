import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act } from 'react';
import { ApprovalMode, type LegacyAgentProtocol } from '@m31a/core';
import { renderHookWithProviders } from '../../test-utils/render.js';

// --- MOCKS ---

const mockLegacyAgentProtocol = vi.hoisted(() => ({
  send: vi.fn().mockResolvedValue({ streamId: 'test-stream-id' }),
  subscribe: vi.fn().mockReturnValue(() => {}),
  abort: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../contexts/SessionContext.js', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    useSessionStats: vi.fn(() => ({
      startNewPrompt: vi.fn(),
    })),
  };
});

// --- END MOCKS ---

import { createCancelledToolCall, useAgentStream } from './useAgentStream.js';
import { MessageType, StreamingState } from '../types.js';

describe('useAgentStream', () => {
  const mockAddItem = vi.fn();
  const mockOnCancelSubmit = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should initialize on mount', async () => {
    await renderHookWithProviders(() =>
      useAgentStream({
        agent: mockLegacyAgentProtocol as unknown as LegacyAgentProtocol,
        addItem: mockAddItem,
        onCancelSubmit: mockOnCancelSubmit,
        isShellFocused: false,
      }),
    );

    expect(mockLegacyAgentProtocol.subscribe).toHaveBeenCalled();
  });

  it('should call agent.send when submitQuery is called', async () => {
    const { result } = await renderHookWithProviders(() =>
      useAgentStream({
        agent: mockLegacyAgentProtocol as unknown as LegacyAgentProtocol,
        addItem: mockAddItem,
        onCancelSubmit: mockOnCancelSubmit,
        isShellFocused: false,
      }),
    );

    await act(async () => {
      await result.current.submitQuery('hello');
    });

    expect(mockLegacyAgentProtocol.send).toHaveBeenCalledWith({
      message: { content: [{ type: 'text', text: 'hello' }] },
    });
    expect(mockAddItem).toHaveBeenCalledWith(
      expect.objectContaining({ type: MessageType.USER, text: 'hello' }),
      expect.any(Number),
    );
  });

  it('should update streamingState based on agent_start and agent_end events', async () => {
    const { result } = await renderHookWithProviders(() =>
      useAgentStream({
        agent: mockLegacyAgentProtocol as unknown as LegacyAgentProtocol,
        addItem: mockAddItem,
        onCancelSubmit: mockOnCancelSubmit,
        isShellFocused: false,
      }),
    );

    const eventHandler = vi.mocked(mockLegacyAgentProtocol.subscribe).mock
      .calls[0][0];

    expect(result.current.streamingState).toBe(StreamingState.Idle);

    act(() => {
      eventHandler({
        type: 'agent_start',
        id: '1',
        timestamp: '',
        streamId: '',
      });
    });
    expect(result.current.streamingState).toBe(StreamingState.Responding);

    act(() => {
      eventHandler({
        type: 'agent_end',
        reason: 'completed',
        id: '2',
        timestamp: '',
        streamId: '',
      });
    });
    expect(result.current.streamingState).toBe(StreamingState.Idle);
  });

  it('should accumulate text content and update pendingHistoryItems', async () => {
    const { result } = await renderHookWithProviders(() =>
      useAgentStream({
        agent: mockLegacyAgentProtocol as unknown as LegacyAgentProtocol,
        addItem: mockAddItem,
        onCancelSubmit: mockOnCancelSubmit,
        isShellFocused: false,
      }),
    );

    const eventHandler = vi.mocked(mockLegacyAgentProtocol.subscribe).mock
      .calls[0][0];

    act(() => {
      eventHandler({
        type: 'message',
        role: 'agent',
        content: [{ type: 'text', text: 'Hello' }],
        id: '1',
        timestamp: '',
        streamId: '',
      });
    });

    expect(result.current.pendingHistoryItems).toHaveLength(1);
    expect(result.current.pendingHistoryItems[0]).toMatchObject({
      type: 'm31a',
      text: 'Hello',
    });

    act(() => {
      eventHandler({
        type: 'message',
        role: 'agent',
        content: [{ type: 'text', text: ' world' }],
        id: '2',
        timestamp: '',
        streamId: '',
      });
    });

    expect(result.current.pendingHistoryItems[0].text).toBe('Hello world');
  });

  it('should process thought events and update thought state', async () => {
    const { result } = await renderHookWithProviders(() =>
      useAgentStream({
        agent: mockLegacyAgentProtocol as unknown as LegacyAgentProtocol,
        addItem: mockAddItem,
        onCancelSubmit: mockOnCancelSubmit,
        isShellFocused: false,
      }),
    );

    const eventHandler = vi.mocked(mockLegacyAgentProtocol.subscribe).mock
      .calls[0][0];

    act(() => {
      eventHandler({
        type: 'message',
        role: 'agent',
        content: [{ type: 'thought', thought: '**Thinking** about tests' }],
        id: '1',
        timestamp: '',
        streamId: '',
      });
    });

    expect(result.current.thought).toEqual({
      subject: 'Thinking',
      description: 'about tests',
    });
  });

  it('should call agent.abort when cancelOngoingRequest is called', async () => {
    const { result } = await renderHookWithProviders(() =>
      useAgentStream({
        agent: mockLegacyAgentProtocol as unknown as LegacyAgentProtocol,
        addItem: mockAddItem,
        onCancelSubmit: mockOnCancelSubmit,
        isShellFocused: false,
      }),
    );

    await act(async () => {
      await result.current.cancelOngoingRequest();
    });

    expect(mockLegacyAgentProtocol.abort).toHaveBeenCalled();
    expect(mockOnCancelSubmit).toHaveBeenCalledWith(false, true);
  });

  it('should synthesize and record filler functionResponse via recordCompletedToolCalls on cancelOngoingRequest', async () => {
    const mockRecordCompletedToolCalls = vi.fn();
    const mockConfig = {
      getModel: vi.fn(() => 'm31a-2.5-pro'),
      getM31aClient: vi.fn(() => ({
        getCurrentSequenceModel: vi.fn(() => 'm31a-2.5-pro'),
        getHistory: vi.fn(() => []),
        getChat: vi.fn(() => ({
          recordCompletedToolCalls: mockRecordCompletedToolCalls,
        })),
      })),
    };

    const { result } = await renderHookWithProviders(() =>
      useAgentStream({
        agent: mockLegacyAgentProtocol as unknown as LegacyAgentProtocol,
        config: mockConfig as unknown as import('@m31a/core').Config,
        addItem: mockAddItem,
        onCancelSubmit: mockOnCancelSubmit,
        isShellFocused: false,
      }),
    );

    const eventHandler = vi.mocked(mockLegacyAgentProtocol.subscribe).mock
      .calls[0][0];

    act(() => {
      eventHandler({
        type: 'tool_request',
        requestId: 'call-123',
        name: 'run_shell_command',
        args: { command: 'sleep 10' },
        id: '1',
        timestamp: '',
        streamId: '',
      });
    });

    await act(async () => {
      await result.current.cancelOngoingRequest();
    });

    expect(mockRecordCompletedToolCalls).toHaveBeenCalledTimes(1);
    expect(mockRecordCompletedToolCalls).toHaveBeenCalledWith('m31a-2.5-pro', [
      expect.objectContaining({
        status: 'cancelled',
        request: expect.objectContaining({
          callId: 'call-123',
          name: 'run_shell_command',
          args: { command: 'sleep 10' },
        }),
        response: expect.objectContaining({
          callId: 'call-123',
          responseParts: [
            {
              functionResponse: {
                id: 'call-123',
                name: 'run_shell_command',
                response: {
                  error:
                    '[Operation Cancelled] Reason: User cancelled operation',
                },
              },
            },
          ],
        }),
      }),
    ]);
  });

  it('should bound hanging agent.abort() with a 1s timeout in cancelOngoingRequest', async () => {
    vi.useFakeTimers();
    try {
      mockLegacyAgentProtocol.abort.mockImplementationOnce(
        () => new Promise(() => {}),
      );

      const { result } = await renderHookWithProviders(() =>
        useAgentStream({
          agent: mockLegacyAgentProtocol as unknown as LegacyAgentProtocol,
          addItem: mockAddItem,
          onCancelSubmit: mockOnCancelSubmit,
          isShellFocused: false,
        }),
      );

      let resolved = false;
      let cancelPromise!: Promise<void>;
      act(() => {
        cancelPromise = result.current.cancelOngoingRequest().then(() => {
          resolved = true;
        });
      });

      expect(resolved).toBe(false);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
        await cancelPromise;
      });

      expect(resolved).toBe(true);
      expect(mockOnCancelSubmit).toHaveBeenCalledWith(false, true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('derives activePtyId from real tool lifecycle events', async () => {
    const { result } = await renderHookWithProviders(() =>
      useAgentStream({
        agent: mockLegacyAgentProtocol as unknown as LegacyAgentProtocol,
        addItem: mockAddItem,
        onCancelSubmit: mockOnCancelSubmit,
        isShellFocused: false,
      }),
    );
    const handler = vi.mocked(mockLegacyAgentProtocol.subscribe).mock
      .calls[0][0];

    act(() => {
      handler({
        type: 'tool_request',
        requestId: 'pty-call',
        name: 'run_shell_command',
        args: {},
        id: '1',
        timestamp: '',
        streamId: '',
      });
    });
    act(() => {
      handler({
        type: 'tool_update',
        requestId: 'pty-call',
        _meta: { legacyState: { status: 'executing', pid: 4242 } },
        id: '2',
        timestamp: '',
        streamId: '',
      });
    });

    expect(result.current.activePtyId).toBe(4242);

    act(() => {
      handler({
        type: 'tool_update',
        requestId: 'pty-call',
        _meta: { legacyState: { status: 'success', pid: 4242 } },
        id: '3',
        timestamp: '',
        streamId: '',
      });
    });
    expect(result.current.activePtyId).toBeUndefined();
  });

  it('registers and dismisses real background executions from tool responses', async () => {
    const { result } = await renderHookWithProviders(() =>
      useAgentStream({
        agent: mockLegacyAgentProtocol as unknown as LegacyAgentProtocol,
        addItem: mockAddItem,
        onCancelSubmit: mockOnCancelSubmit,
        isShellFocused: false,
      }),
    );
    const handler = vi.mocked(mockLegacyAgentProtocol.subscribe).mock
      .calls[0][0];

    act(() => {
      handler({
        type: 'tool_response',
        requestId: 'bg-call',
        name: 'run_shell_command',
        data: {
          pid: 777001,
          command: 'sleep 10',
          initialOutput: '',
        },
        id: '1',
        timestamp: '',
        streamId: '',
      });
    });

    expect(result.current.backgroundTaskCount).toBe(1);
    expect(result.current.backgroundTasks.get(777001)?.command).toBe(
      'sleep 10',
    );

    act(() => {
      result.current.toggleBackgroundTasks();
    });
    expect(result.current.isBackgroundTaskVisible).toBe(true);

    await act(async () => {
      await result.current.dismissBackgroundTask(777001);
    });
    expect(result.current.backgroundTaskCount).toBe(0);
    expect(result.current.isBackgroundTaskVisible).toBe(false);
  });

  it('surfaces loop detection warnings as a user decision and disables on request', async () => {
    const mockDisable = vi.fn();
    const mockConfig = {
      getM31aClient: vi.fn(() => ({
        getLoopDetectionService: () => ({
          disableForSession: mockDisable,
        }),
      })),
      promptId: 'prompt-1',
    };
    const { result } = await renderHookWithProviders(() =>
      useAgentStream({
        agent: mockLegacyAgentProtocol as unknown as LegacyAgentProtocol,
        config: mockConfig as unknown as import('@m31a/core').Config,
        addItem: mockAddItem,
        onCancelSubmit: mockOnCancelSubmit,
        isShellFocused: false,
      }),
    );
    const handler = vi.mocked(mockLegacyAgentProtocol.subscribe).mock
      .calls[0][0];

    act(() => {
      handler({
        type: 'error',
        status: 'INTERNAL',
        message: 'Loop detected, stopping execution',
        fatal: false,
        _meta: { code: 'LOOP_DETECTED' },
        id: '1',
        timestamp: '',
        streamId: '',
      });
    });

    const request = result.current.loopDetectionConfirmationRequest;
    expect(request).not.toBeNull();

    await act(async () => {
      request!.onComplete({ userSelection: 'disable' });
    });
    expect(mockDisable).toHaveBeenCalledTimes(1);
    expect(result.current.loopDetectionConfirmationRequest).toBeNull();
    expect(mockAddItem).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'info',
        text: expect.stringContaining('Loop detection has been disabled'),
      }),
      expect.any(Number),
    );
  });

  it('applies approval mode changes to the effective runtime configuration', async () => {
    const mockSetApprovalMode = vi.fn();
    const mockConfig = {
      getApprovalMode: vi.fn(() => ApprovalMode.DEFAULT),
      setApprovalMode: mockSetApprovalMode,
      getMessageBus: vi.fn(() => ({ publish: vi.fn() })),
    };
    const { result } = await renderHookWithProviders(() =>
      useAgentStream({
        agent: mockLegacyAgentProtocol as unknown as LegacyAgentProtocol,
        config: mockConfig as unknown as import('@m31a/core').Config,
        addItem: mockAddItem,
        onCancelSubmit: mockOnCancelSubmit,
        isShellFocused: false,
      }),
    );

    await act(async () => {
      await result.current.handleApprovalModeChange(ApprovalMode.YOLO);
    });

    expect(mockSetApprovalMode).toHaveBeenCalledWith(ApprovalMode.YOLO);
  });

  it('should provide safe fallback tool and invocation objects in createCancelledToolCall', () => {
    const cancelledWithEmptyName = createCancelledToolCall({
      callId: 'call-empty',
      name: '   ',
      args: {},
      isClientInitiated: false,
      prompt_id: '',
    });

    expect(cancelledWithEmptyName.tool?.name).toBe('generic_tool');
    expect(cancelledWithEmptyName.tool?.displayName).toBe('generic_tool');
    expect(
      'invocation' in cancelledWithEmptyName &&
        cancelledWithEmptyName.invocation.getDescription(),
    ).toBe('generic_tool');
  });
});
