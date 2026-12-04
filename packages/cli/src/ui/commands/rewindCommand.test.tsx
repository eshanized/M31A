import { describe, it, expect, beforeEach, vi } from 'vitest';
import { rewindCommand } from './rewindCommand.js';
import { createMockCommandContext } from '../../test-utils/mockCommandContext.js';
import { waitFor } from '../../test-utils/async.js';
import { RewindOutcome } from '../components/RewindConfirmation.js';
import {
  type OpenCustomDialogActionReturn,
  type CommandContext,
} from './types.js';
import type { ReactElement } from 'react';
import { coreEvents } from '@m31a/core';

// Mock dependencies
const mockRewindTo = vi.fn();
const mockForkAtAsync = vi.fn();
const mockResumeChat = vi.fn().mockResolvedValue(undefined);
const mockRecordMessage = vi.fn();
const mockSetHistory = vi.fn();
const mockClearCurrentSequenceModel = vi.fn();
const mockSendMessageStream = vi.fn();
const mockGetChatRecordingService = vi.fn();
const mockGetConversation = vi.fn();
const mockRemoveComponent = vi.fn();
const mockLoadHistory = vi.fn();
const mockAddItem = vi.fn();
const mockSetPendingItem = vi.fn();
const mockResetContext = vi.fn();
const mockResetAvailability = vi.fn();
const mockSetActiveModel = vi.fn();
const mockGetModel = vi
  .fn()
  .mockReturnValue('nvidia/nemotron-3-ultra-550b-a55b-customtools');
const mockSetInput = vi.fn();
const mockRevertFileChanges = vi.fn();
const mockGetProjectRoot = vi.fn().mockReturnValue('/mock/root');

vi.mock('@m31a/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@m31a/core')>();
  return {
    ...actual,
    coreEvents: {
      // eslint-disable-next-line @typescript-eslint/no-misused-spread
      ...actual.coreEvents,
      emitFeedback: vi.fn(),
    },
    logRewind: vi.fn(),
    RewindEvent: class {},
  };
});

vi.mock('../components/RewindViewer.js', () => ({
  RewindViewer: () => null,
}));

vi.mock('../hooks/useSessionBrowser.js', () => ({
  convertSessionToHistoryFormats: vi.fn().mockReturnValue({
    uiHistory: [
      { type: 'user', text: 'old user' },
      { type: 'm31a', text: 'old m31a' },
    ],
    clientHistory: [{ role: 'user', parts: [{ text: 'old user' }] }],
  }),
}));

vi.mock('../utils/rewindFileOps.js', () => ({
  revertFileChanges: (...args: unknown[]) => mockRevertFileChanges(...args),
}));

interface RewindViewerProps {
  onRewind: (
    messageId: string,
    newText: string,
    outcome: RewindOutcome,
  ) => Promise<void>;
  conversation: unknown;
  onExit: () => void;
}

describe('rewindCommand', () => {
  let mockContext: CommandContext;

  beforeEach(() => {
    vi.clearAllMocks();

    mockGetConversation.mockReturnValue({
      messages: [{ id: 'msg-1', type: 'user', content: 'hello' }],
      sessionId: 'test-session',
    });

    mockRewindTo.mockReturnValue({ messages: [] });
    mockForkAtAsync.mockResolvedValue({
      conversation: {
        sessionId: 'branch-session-id',
        projectHash: 'project-hash',
        startTime: '2026-12-04T00:00:00.000Z',
        lastUpdated: '2026-12-04T00:00:00.000Z',
        messages: [],
      },
      filePath: '/mock/chats/branch-session.jsonl',
    });
    mockResumeChat.mockResolvedValue(undefined);

    mockGetChatRecordingService.mockReturnValue({
      getConversation: mockGetConversation,
      rewindTo: mockRewindTo,
      forkAtAsync: mockForkAtAsync,
      recordMessage: mockRecordMessage,
    });

    mockContext = createMockCommandContext({
      services: {
        agentContext: {
          m31aClient: {
            getChatRecordingService: mockGetChatRecordingService,
            resumeChat: mockResumeChat,
            setHistory: mockSetHistory,
            clearCurrentSequenceModel: mockClearCurrentSequenceModel,
            sendMessageStream: mockSendMessageStream,
          },
          config: {
            getSessionId: () => 'test-session-id',
            setSessionId: vi.fn(),
            getMemoryContextManager: () => ({ refresh: mockResetContext }),
            getModelAvailabilityService: () => ({
              reset: mockResetAvailability,
            }),
            getModel: mockGetModel,
            setActiveModel: mockSetActiveModel,
            getProjectRoot: mockGetProjectRoot,
          },
        },
      },
      ui: {
        removeComponent: mockRemoveComponent,
        loadHistory: mockLoadHistory,
        addItem: mockAddItem,
        setPendingItem: mockSetPendingItem,
      },
    }) as unknown as CommandContext;
  });

  it('should initialize successfully', async () => {
    const result = await rewindCommand.action!(mockContext, '');
    expect(result).toHaveProperty('type', 'custom_dialog');
  });

  it('should handle RewindOnly correctly', async () => {
    // 1. Run the command to get the component
    const result = (await rewindCommand.action!(
      mockContext,
      '',
    )) as OpenCustomDialogActionReturn;
    const component = result.component as ReactElement<RewindViewerProps>;

    // Access onRewind from props
    const onRewind = component.props.onRewind;
    expect(onRewind).toBeDefined();

    await onRewind('msg-id-123', 'New Prompt', RewindOutcome.RewindOnly);

    await waitFor(() => {
      expect(mockRevertFileChanges).not.toHaveBeenCalled();
      expect(mockForkAtAsync).toHaveBeenCalledWith('msg-id-123');
      expect(mockResumeChat).toHaveBeenCalledWith(
        expect.any(Array),
        expect.objectContaining({
          filePath: '/mock/chats/branch-session.jsonl',
        }),
      );
      expect(mockClearCurrentSequenceModel).toHaveBeenCalled();
      expect(mockResetAvailability).toHaveBeenCalled();
      expect(mockSetActiveModel).toHaveBeenCalledWith(
        'nvidia/nemotron-3-ultra-550b-a55b-customtools',
      );
      expect(mockResetContext).toHaveBeenCalled();
      expect(mockLoadHistory).toHaveBeenCalledWith(
        [
          expect.objectContaining({ text: 'old user', id: 1 }),
          expect.objectContaining({ text: 'old m31a', id: 2 }),
        ],
        'New Prompt',
      );
      expect(mockRemoveComponent).toHaveBeenCalled();
    });

    // Verify setInput was NOT called directly (it's handled via loadHistory now)
    expect(mockSetInput).not.toHaveBeenCalled();
  });

  it('should handle RewindAndRevert correctly', async () => {
    const result = (await rewindCommand.action!(
      mockContext,
      '',
    )) as OpenCustomDialogActionReturn;
    const component = result.component as ReactElement<RewindViewerProps>;
    const onRewind = component.props.onRewind;

    await onRewind('msg-id-123', 'New Prompt', RewindOutcome.RewindAndRevert);

    await waitFor(() => {
      expect(mockRevertFileChanges).toHaveBeenCalledWith(
        mockGetConversation(),
        'msg-id-123',
      );
      expect(mockForkAtAsync).toHaveBeenCalledWith('msg-id-123');
      expect(mockLoadHistory).toHaveBeenCalledWith(
        expect.any(Array),
        'New Prompt',
      );
    });
    expect(mockSetInput).not.toHaveBeenCalled();
  });

  it('should handle RevertOnly correctly', async () => {
    const result = (await rewindCommand.action!(
      mockContext,
      '',
    )) as OpenCustomDialogActionReturn;
    const component = result.component as ReactElement<RewindViewerProps>;
    const onRewind = component.props.onRewind;

    await onRewind('msg-id-123', 'New Prompt', RewindOutcome.RevertOnly);

    await waitFor(() => {
      expect(mockRevertFileChanges).toHaveBeenCalledWith(
        mockGetConversation(),
        'msg-id-123',
      );
      expect(mockForkAtAsync).not.toHaveBeenCalled();
      expect(mockClearCurrentSequenceModel).not.toHaveBeenCalled();
      expect(mockResetAvailability).not.toHaveBeenCalled();
      expect(mockSetActiveModel).not.toHaveBeenCalled();
      expect(mockRemoveComponent).toHaveBeenCalled();
      expect(coreEvents.emitFeedback).toHaveBeenCalledWith(
        'info',
        'File changes reverted.',
      );
    });
    expect(mockSetInput).not.toHaveBeenCalled();
  });

  it('should handle Cancel correctly', async () => {
    const result = (await rewindCommand.action!(
      mockContext,
      '',
    )) as OpenCustomDialogActionReturn;
    const component = result.component as ReactElement<RewindViewerProps>;
    const onRewind = component.props.onRewind;

    await onRewind('msg-id-123', 'New Prompt', RewindOutcome.Cancel);

    await waitFor(() => {
      expect(mockRevertFileChanges).not.toHaveBeenCalled();
      expect(mockForkAtAsync).not.toHaveBeenCalled();
      expect(mockRemoveComponent).toHaveBeenCalled();
    });
    expect(mockSetInput).not.toHaveBeenCalled();
  });

  it('should handle onExit correctly', async () => {
    const result = (await rewindCommand.action!(
      mockContext,
      '',
    )) as OpenCustomDialogActionReturn;
    const component = result.component as ReactElement<RewindViewerProps>;
    const onExit = component.props.onExit;

    onExit();

    expect(mockRemoveComponent).toHaveBeenCalled();
  });

  it('should handle rewind error correctly', async () => {
    const result = (await rewindCommand.action!(
      mockContext,
      '',
    )) as OpenCustomDialogActionReturn;
    const component = result.component as ReactElement<RewindViewerProps>;
    const onRewind = component.props.onRewind;

    mockForkAtAsync.mockRejectedValue(new Error('Rewind Failed'));

    await onRewind('msg-1', 'Prompt', RewindOutcome.RewindOnly);

    await waitFor(() => {
      expect(coreEvents.emitFeedback).toHaveBeenCalledWith(
        'error',
        'Rewind Failed',
      );
    });
  });

  it('should handle null conversation from rewindTo', async () => {
    const result = (await rewindCommand.action!(
      mockContext,
      '',
    )) as OpenCustomDialogActionReturn;
    const component = result.component as ReactElement<RewindViewerProps>;
    const onRewind = component.props.onRewind;

    mockForkAtAsync.mockResolvedValue(null);

    await onRewind('msg-1', 'Prompt', RewindOutcome.RewindOnly);

    await waitFor(() => {
      expect(coreEvents.emitFeedback).toHaveBeenCalledWith(
        'error',
        'Could not create a branch from this conversation point',
      );
      expect(mockRemoveComponent).toHaveBeenCalled();
    });
  });

  it('should fail if config is missing', () => {
    const context = { services: {} } as CommandContext;

    const result = rewindCommand.action!(context, '');

    expect(result).toEqual({
      type: 'message',
      messageType: 'error',
      content: 'Config not found',
    });
  });

  it('should fail if client is not initialized', () => {
    const context = createMockCommandContext({
      services: {
        agentContext: {
          m31aClient: undefined,
          get config() {
            return this;
          },
        },
      },
    }) as unknown as CommandContext;

    const result = rewindCommand.action!(context, '');

    expect(result).toEqual({
      type: 'message',
      messageType: 'error',
      content: 'Client not initialized',
    });
  });

  it('should fail if recording service is unavailable', () => {
    const context = createMockCommandContext({
      services: {
        agentContext: {
          m31aClient: { getChatRecordingService: () => undefined },
          get config() {
            return this;
          },
        },
      },
    }) as unknown as CommandContext;

    const result = rewindCommand.action!(context, '');

    expect(result).toEqual({
      type: 'message',
      messageType: 'error',
      content: 'Recording service unavailable',
    });
  });

  it('should return info if no conversation found', () => {
    mockGetConversation.mockReturnValue(null);

    const result = rewindCommand.action!(mockContext, '');

    expect(result).toEqual({
      type: 'message',
      messageType: 'info',
      content: 'No conversation found.',
    });
  });

  it('should return info if no user interactions found', () => {
    mockGetConversation.mockReturnValue({
      messages: [{ id: 'msg-1', type: 'm31a', content: 'hello' }],
      sessionId: 'test-session',
    });

    const result = rewindCommand.action!(mockContext, '');

    expect(result).toEqual({
      type: 'message',
      messageType: 'info',
      content: 'Nothing to rewind to.',
    });
  });

  it('prefers getConversationAsync and rewindToAsync when available to avoid blocking UI thread', async () => {
    const asyncConversation = {
      messages: [{ id: 'msg-1', type: 'user', content: 'async hello' }],
      sessionId: 'async-session',
    };
    const mockGetConversationAsync = vi
      .fn()
      .mockResolvedValue(asyncConversation);
    const mockForkAtAsyncLocal = vi.fn().mockResolvedValue({
      conversation: {
        sessionId: 'branch-session-id',
        projectHash: 'project-hash',
        startTime: '2026-12-04T00:00:00.000Z',
        lastUpdated: '2026-12-04T00:00:00.000Z',
        messages: [],
      },
      filePath: '/mock/chats/branch-session.jsonl',
    });

    mockGetChatRecordingService.mockReturnValue({
      getConversation: mockGetConversation,
      getConversationAsync: mockGetConversationAsync,
      rewindTo: mockRewindTo,
      forkAtAsync: mockForkAtAsyncLocal,
      recordMessage: mockRecordMessage,
    });

    const result = (await rewindCommand.action!(
      mockContext,
      '',
    )) as OpenCustomDialogActionReturn;

    expect(mockGetConversationAsync).toHaveBeenCalledOnce();
    expect(mockGetConversation).not.toHaveBeenCalled();

    const component = result.component as ReactElement<RewindViewerProps>;
    await component.props.onRewind(
      'msg-1',
      'Updated prompt',
      RewindOutcome.RewindOnly,
    );

    await waitFor(() => {
      expect(mockForkAtAsyncLocal).toHaveBeenCalledWith('msg-1');
      expect(mockForkAtAsync).not.toHaveBeenCalled();
    });
  });
});
