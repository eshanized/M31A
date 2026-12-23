import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '../../test-utils/render.js';
import { act } from 'react';
import {
  useSessionBrowser,
  convertSessionToHistoryFormats,
} from './useSessionBrowser.js';
import path from 'node:path';
import { getSessionFiles, type SessionInfo } from '../../utils/sessionUtils.js';
import {
  type Config,
  type ConversationRecord,
  type MessageRecord,
  CoreToolCallStatus,
  ExternalImportRegistry,
  importOpenCodeSession,
  loadConversationRecord,
} from '@m31a/core';
import {
  coreEvents,
  convertSessionToClientHistory,
  uiTelemetryService,
} from '@m31a/core';

// Mock modules
vi.mock('fs/promises');
vi.mock('path');
vi.mock('../../utils/sessionUtils.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../utils/sessionUtils.js')>();
  return {
    ...actual,
    getSessionFiles: vi.fn(),
  };
});
vi.mock('@m31a/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@m31a/core')>();
  return {
    ...actual,
    uiTelemetryService: {
      clear: vi.fn(),
      hydrate: vi.fn(),
    },
    loadConversationRecord: vi.fn(),
    importOpenCodeSession: vi.fn(
      (...args: Parameters<typeof actual.importOpenCodeSession>) =>
        actual.importOpenCodeSession(...args),
    ),
  };
});

const MOCKED_PROJECT_TEMP_DIR = '/test/project/temp';
const MOCKED_CHATS_DIR = '/test/project/temp/chats';
const MOCKED_SESSION_ID = 'test-session-123';
const MOCKED_CURRENT_SESSION_ID = 'current-session-id';

describe('useSessionBrowser', () => {
  const mockedPath = vi.mocked(path);
  const mockedGetSessionFiles = vi.mocked(getSessionFiles);

  const mockConfig = {
    storage: {
      getProjectTempDir: vi.fn(),
    },
    setSessionId: vi.fn(),
    getSessionId: vi.fn(),
    getM31aClient: vi.fn().mockReturnValue({
      getChatRecordingService: vi.fn().mockReturnValue({
        deleteSession: vi.fn(),
      }),
    }),
  } as unknown as Config;

  const mockOnLoadHistory = vi.fn();

  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(coreEvents, 'emitFeedback').mockImplementation(() => {});
    mockedPath.join.mockImplementation((...args) => args.join('/'));
    vi.mocked(mockConfig.storage.getProjectTempDir).mockReturnValue(
      MOCKED_PROJECT_TEMP_DIR,
    );
    vi.mocked(mockConfig.getSessionId).mockReturnValue(
      MOCKED_CURRENT_SESSION_ID,
    );
  });

  it('should successfully resume a session', async () => {
    const MOCKED_FILENAME = 'session-2025-01-01-test-session-123.json';
    const mockConversation: ConversationRecord = {
      sessionId: 'existing-session-456',
      messages: [{ type: 'user', content: 'Hello' } as MessageRecord],
    } as ConversationRecord;

    const mockSession = {
      id: MOCKED_SESSION_ID,
      fileName: MOCKED_FILENAME,
    } as SessionInfo;
    mockedGetSessionFiles.mockResolvedValue([mockSession]);
    vi.mocked(loadConversationRecord).mockResolvedValue(mockConversation);

    const { result } = await renderHook(() =>
      useSessionBrowser(mockConfig, mockOnLoadHistory),
    );

    await act(async () => {
      await result.current.handleResumeSession(mockSession);
    });
    expect(loadConversationRecord).toHaveBeenCalledWith(
      `${MOCKED_CHATS_DIR}/${MOCKED_FILENAME}`,
    );
    expect(mockConfig.setSessionId).toHaveBeenCalledWith(
      'existing-session-456',
    );
    expect(uiTelemetryService.hydrate).toHaveBeenCalledWith(mockConversation);
    expect(result.current.isSessionBrowserOpen).toBe(false);
    expect(mockOnLoadHistory).toHaveBeenCalled();
  });

  it('keeps the browser and previous session active when native restoration fails', async () => {
    const mockConversation: ConversationRecord = {
      sessionId: 'target-session-456',
      messages: [{ type: 'user', content: 'Hello' } as MessageRecord],
    } as ConversationRecord;
    const mockSession = {
      id: MOCKED_SESSION_ID,
      fileName: 'session-target.json',
    } as SessionInfo;
    vi.mocked(loadConversationRecord).mockResolvedValue(mockConversation);
    mockOnLoadHistory.mockRejectedValueOnce(new Error('restore failed'));

    const { result } = await renderHook(() =>
      useSessionBrowser(mockConfig, mockOnLoadHistory),
    );
    await act(async () => {
      result.current.openSessionBrowser();
    });

    await act(async () => {
      await result.current.handleResumeSession(mockSession);
    });

    expect(result.current.isSessionBrowserOpen).toBe(true);
    expect(mockConfig.setSessionId).toHaveBeenNthCalledWith(
      1,
      'target-session-456',
    );
    expect(mockConfig.setSessionId).toHaveBeenNthCalledWith(
      2,
      MOCKED_CURRENT_SESSION_ID,
    );
    expect(uiTelemetryService.hydrate).not.toHaveBeenCalled();
    expect(coreEvents.emitFeedback).toHaveBeenCalledWith(
      'error',
      'Error resuming session:',
      expect.any(Error),
    );
  });

  it('should handle file read error', async () => {
    const MOCKED_FILENAME = 'session-2025-01-01-test-session-123.json';
    const mockSession = {
      id: MOCKED_SESSION_ID,
      fileName: MOCKED_FILENAME,
    } as SessionInfo;
    vi.mocked(loadConversationRecord).mockRejectedValue(
      new Error('File not found'),
    );

    const { result } = await renderHook(() =>
      useSessionBrowser(mockConfig, mockOnLoadHistory),
    );

    await act(async () => {
      await result.current.handleResumeSession(mockSession);
    });

    expect(coreEvents.emitFeedback).toHaveBeenCalledWith(
      'error',
      'Error resuming session:',
      expect.any(Error),
    );
    expect(result.current.isSessionBrowserOpen).toBe(false);
  });

  it('should handle JSON parse error', async () => {
    const MOCKED_FILENAME = 'invalid.json';
    const mockSession = {
      id: MOCKED_SESSION_ID,
      fileName: MOCKED_FILENAME,
    } as SessionInfo;
    vi.mocked(loadConversationRecord).mockResolvedValue(null);

    const { result } = await renderHook(() =>
      useSessionBrowser(mockConfig, mockOnLoadHistory),
    );

    await act(async () => {
      await result.current.handleResumeSession(mockSession);
    });

    expect(coreEvents.emitFeedback).toHaveBeenCalledWith(
      'error',
      'Error resuming session:',
      expect.any(Error),
    );
    expect(result.current.isSessionBrowserOpen).toBe(false);
  });

  it('preserves active state and skips continuation effects when external restoration fails', async () => {
    const mockTranscript = {
      provider: 'opencode' as const,
      parserVersion: '1.0.0',
      providerVersion: '2.4.6',
      session: {
        provider: 'opencode' as const,
        externalSessionId: 'ses_hook_ext_failure',
        sourceInstance: 'cli:/usr/bin/opencode',
        title: 'Failed restore test',
        projectDirectory: '/tmp/external-project',
        createdAt: '2026-12-08T10:00:00.000Z',
        updatedAt: '2026-12-08T10:05:00.000Z',
        discoveryScope: 'global' as const,
        sourceFingerprint: 'fp-hook-failure',
      },
      messages: [],
      snapshotTakenAt: '2026-12-08T10:06:00.000Z',
      snapshotIsActive: false,
      hasInterruptedTurn: true,
      sourceFingerprint: 'fp-hook-failure',
      warnings: [],
      transcriptCompleteness: 'complete' as const,
      inboxState: 'empty' as const,
      pendingInboxItems: [],
    };
    const resumedSessionData = {
      conversation: {
        sessionId: 'imported-session',
        projectHash: 'project-hash',
        startTime: '2026-12-08T10:00:00.000Z',
        lastUpdated: '2026-12-08T10:05:00.000Z',
        messages: [],
      },
      filePath: '/tmp/imported-session.jsonl',
    };
    const addDirectories = vi.fn();
    let activeSessionId = MOCKED_CURRENT_SESSION_ID;
    const setSessionId = vi.fn((sessionId: string) => {
      activeSessionId = sessionId;
    });
    const extConfig = {
      storage: { getProjectTempDir: vi.fn().mockReturnValue('/tmp') },
      setSessionId,
      getSessionId: vi.fn(() => activeSessionId),
      getWorkspaceContext: vi.fn().mockReturnValue({ addDirectories }),
      getOpenCodeDiscoveryService: vi.fn().mockReturnValue({
        fetchNormalizedTranscript: vi.fn().mockResolvedValue(mockTranscript),
      }),
    } as unknown as Config;
    const onTriggerContinuation = vi.fn();
    const markContinued = vi
      .spyOn(ExternalImportRegistry.prototype, 'markContinued')
      .mockResolvedValue(undefined);
    vi.mocked(importOpenCodeSession).mockResolvedValueOnce({
      action: 'created',
      resumedSessionData,
      assessmentError: undefined,
      readyForContinuation: true,
      readiness: {
        ready: true,
        status: 'ready',
        reasons: [],
        transcriptCompleteness: 'complete',
        inboxState: 'empty',
      },
      activeClientHistory: [],
      continuationPrompt: 'Continue the imported task',
      projectDirectory: '/tmp/external-project',
    } as Awaited<ReturnType<typeof importOpenCodeSession>>);
    mockOnLoadHistory.mockRejectedValueOnce(new Error('restore failed'));

    const { result } = await renderHook(() =>
      useSessionBrowser(extConfig, mockOnLoadHistory, onTriggerContinuation),
    );
    await act(async () => {
      result.current.openSessionBrowser('external');
    });

    await expect(
      act(async () => {
        await result.current.handleContinueExternalSession(
          mockTranscript.session,
          '/tmp/external-project',
        );
      }),
    ).rejects.toThrow('restore failed');

    expect(result.current.isSessionBrowserOpen).toBe(true);
    expect(activeSessionId).toBe(MOCKED_CURRENT_SESSION_ID);
    expect(uiTelemetryService.hydrate).not.toHaveBeenCalled();
    expect(addDirectories).not.toHaveBeenCalled();
    expect(markContinued).not.toHaveBeenCalled();
    expect(onTriggerContinuation).not.toHaveBeenCalled();
  });

  it('should continue an external OpenCode session, hydrate telemetry, load history, and trigger continuation', async () => {
    const os = await import('node:os');
    const fs = await import('node:fs');
    const realNodePath =
      await vi.importActual<typeof import('node:path')>('node:path');
    const tmpProject = fs.mkdtempSync(
      realNodePath.join(os.tmpdir(), 'm31a-hook-ext-'),
    );
    const tmpChatsParent = realNodePath.join(tmpProject, '.m31a-tmp');
    fs.mkdirSync(tmpChatsParent, { recursive: true });

    const mockTranscript = {
      provider: 'opencode' as const,
      parserVersion: '1.0.0',
      providerVersion: '2.4.6',
      session: {
        provider: 'opencode' as const,
        externalSessionId: 'ses_hook_ext_1',
        sourceInstance: 'cli:/usr/bin/opencode',
        title: 'Continue hook test',
        projectDirectory: tmpProject,
        createdAt: '2026-12-08T10:00:00.000Z',
        updatedAt: '2026-12-08T10:05:00.000Z',
        discoveryScope: 'global' as const,
        sourceFingerprint: 'fp-hook-1',
      },
      messages: [
        {
          id: 'm1',
          kind: 'user' as const,
          timestamp: '2026-12-08T10:00:01.000Z',
          text: 'Finish feature X',
          toolActivities: [],
          fileReferences: [],
        },
      ],
      snapshotTakenAt: '2026-12-08T10:06:00.000Z',
      snapshotIsActive: false,
      hasInterruptedTurn: true,
      sourceFingerprint: 'fp-hook-1',
      warnings: [],
      transcriptCompleteness: 'complete' as const,
      inboxState: 'empty' as const,
      pendingInboxItems: [],
    };

    const addDirectories = vi.fn();
    const extConfig = {
      storage: {
        getProjectTempDir: vi.fn().mockReturnValue(tmpChatsParent),
      },
      setSessionId: vi.fn(),
      getSessionId: vi.fn().mockReturnValue(MOCKED_CURRENT_SESSION_ID),
      getWorkspaceContext: vi.fn().mockReturnValue({ addDirectories }),
      getOpenCodeDiscoveryService: vi.fn().mockReturnValue({
        fetchNormalizedTranscript: vi.fn().mockResolvedValue(mockTranscript),
      }),
      getM31aClient: vi.fn().mockReturnValue({
        getChatRecordingService: vi.fn(),
      }),
    } as unknown as Config;

    const onTriggerContinuation = vi.fn();
    mockedPath.join.mockImplementation((...args) => realNodePath.join(...args));
    mockedPath.dirname.mockImplementation((p) => realNodePath.dirname(p));
    mockedPath.basename.mockImplementation((p, ext) =>
      realNodePath.basename(p, ext),
    );
    mockedPath.resolve.mockImplementation((...args) =>
      realNodePath.resolve(...args),
    );
    mockedPath.relative.mockImplementation((from, to) =>
      realNodePath.relative(from, to),
    );

    try {
      const { result } = await renderHook(() =>
        useSessionBrowser(extConfig, mockOnLoadHistory, onTriggerContinuation),
      );

      await act(async () => {
        result.current.openSessionBrowser();
      });
      expect(result.current.isSessionBrowserOpen).toBe(true);

      await act(async () => {
        await result.current.handleContinueExternalSession(
          mockTranscript.session,
          tmpProject,
        );
      });

      expect(extConfig.setSessionId).toHaveBeenCalled();
      expect(uiTelemetryService.hydrate).toHaveBeenCalled();
      expect(addDirectories).toHaveBeenCalledWith([tmpProject]);
      expect(mockOnLoadHistory).toHaveBeenCalled();
      expect(onTriggerContinuation).toHaveBeenCalledWith(
        expect.stringContaining('Continue the unfinished engineering task'),
      );
      expect(result.current.isSessionBrowserOpen).toBe(false);
    } finally {
      fs.rmSync(tmpProject, { recursive: true, force: true });
    }
  });

  it('opens the session browser directly in the external view when requested', async () => {
    const { result } = await renderHook(() =>
      useSessionBrowser(mockConfig, mockOnLoadHistory),
    );

    expect(result.current.sessionBrowserInitialView).toBe('native');

    await act(async () => {
      result.current.openSessionBrowser('external');
    });
    expect(result.current.isSessionBrowserOpen).toBe(true);
    expect(result.current.sessionBrowserInitialView).toBe('external');

    await act(async () => {
      result.current.closeSessionBrowser();
    });
    expect(result.current.isSessionBrowserOpen).toBe(false);
    expect(result.current.sessionBrowserInitialView).toBe('native');

    await act(async () => {
      result.current.openSessionBrowser();
    });
    expect(result.current.sessionBrowserInitialView).toBe('native');
  });

  it('closes session browser, handles deleteSession success/error, and covers external continuation fallback branches', async () => {
    const deleteSession = vi.fn().mockResolvedValue(undefined);
    const localConfig = {
      storage: mockConfig.storage,
      setSessionId: mockConfig.setSessionId,
      getSessionId: mockConfig.getSessionId,
      getM31aClient: vi.fn().mockReturnValue({
        getChatRecordingService: vi.fn().mockReturnValue({
          deleteSession,
        }),
      }),
      getOpenCodeDiscoveryService: vi.fn().mockReturnValue(undefined),
    } as unknown as Config;

    const { result } = await renderHook(() =>
      useSessionBrowser(localConfig, mockOnLoadHistory),
    );

    await act(async () => {
      result.current.openSessionBrowser();
    });
    expect(result.current.isSessionBrowserOpen).toBe(true);
    await act(async () => {
      result.current.closeSessionBrowser();
    });
    expect(result.current.isSessionBrowserOpen).toBe(false);

    // handleDeleteSession success
    await act(async () => {
      await result.current.handleDeleteSession({
        id: 's1',
        file: 's1.jsonl',
        fileName: 's1.jsonl',
      } as SessionInfo);
    });
    expect(deleteSession).toHaveBeenCalledWith('s1.jsonl');

    // handleDeleteSession error emits feedback and rethrows
    deleteSession.mockRejectedValueOnce(new Error('delete boom'));
    await expect(
      act(async () => {
        await result.current.handleDeleteSession({
          id: 's2',
          file: 's2.jsonl',
          fileName: 's2.jsonl',
        } as SessionInfo);
      }),
    ).rejects.toThrow('delete boom');
    expect(coreEvents.emitFeedback).toHaveBeenCalledWith(
      'error',
      'Error deleting session:',
      expect.any(Error),
    );

    // handleContinueExternalSession throws when discovery service unavailable
    await expect(
      result.current.handleContinueExternalSession({
        provider: 'opencode',
        externalSessionId: 'ses_missing_svc',
        sourceInstance: 'cli',
        title: 'Missing Svc',
        createdAt: '2026-12-08T10:00:00.000Z',
        updatedAt: '2026-12-08T10:00:00.000Z',
        archived: false,
        isActive: false,
        discoveryScope: 'global',
        sourceFingerprint: 'fp',
      }),
    ).rejects.toThrow('OpenCode discovery service is unavailable.');

    // handleContinueExternalSession when readyForContinuation=false & omitted targetProjectDirectory
    const warnTranscript = {
      provider: 'opencode' as const,
      parserVersion: '1.0.0',
      session: {
        provider: 'opencode' as const,
        externalSessionId: 'ses_warn',
        sourceInstance: 'cli',
        title: 'Warn session',
        projectDirectory: '/tmp/proj',
        createdAt: '2026-12-08T10:00:00.000Z',
        updatedAt: '2026-12-08T10:00:00.000Z',
        archived: false,
        isActive: false,
        discoveryScope: 'global' as const,
        sourceFingerprint: 'fp-w',
      },
      messages: [],
      snapshotTakenAt: '2026-12-08T10:00:00.000Z',
      snapshotIsActive: false,
      hasInterruptedTurn: false,
      sourceFingerprint: 'fp-w',
      warnings: [],
    };
    const onTriggerContinuation = vi.fn();
    const warnConfig = {
      storage: {
        getProjectTempDir: vi.fn().mockReturnValue(MOCKED_PROJECT_TEMP_DIR),
      },
      setSessionId: vi.fn(),
      getSessionId: vi.fn().mockReturnValue('cur'),
      getM31aClient: vi.fn().mockReturnValue({
        getChatRecordingService: vi.fn(),
        initializeChat: vi.fn().mockResolvedValue(undefined),
      }),
      getOpenCodeDiscoveryService: vi.fn().mockReturnValue({
        fetchNormalizedTranscript: vi.fn().mockResolvedValue(warnTranscript),
      }),
      getWorkspaceContext: vi.fn().mockReturnValue({ addDirectories: vi.fn() }),
    } as unknown as Config;

    vi.mocked(importOpenCodeSession).mockResolvedValueOnce({
      action: 'created',
      resumedSessionData: {
        conversation: {
          sessionId: 'nat-w1',
          projectHash: 'h',
          startTime: '2026-12-08T10:00:00.000Z',
          lastUpdated: '2026-12-08T10:00:00.000Z',
          messages: [],
        },
        filePath: '/tmp/nat-w1.jsonl',
      },
      assessmentError: undefined,
      readyForContinuation: false,
      readiness: {
        ready: false,
        status: 'incomplete',
        reasons: ['Transcript is truncated; recovered history is incomplete.'],
        transcriptCompleteness: 'truncated',
        inboxState: 'empty',
      },
      activeClientHistory: [],
      continuationPrompt: '',
      projectDirectory: '/tmp/proj',
    });

    const { result: warnResult } = await renderHook(() =>
      useSessionBrowser(warnConfig, mockOnLoadHistory, onTriggerContinuation),
    );
    await act(async () => {
      await warnResult.current.handleContinueExternalSession(
        warnTranscript.session,
      );
    });
    expect(coreEvents.emitFeedback).toHaveBeenCalledWith(
      'warning',
      expect.stringContaining('imported but incomplete'),
    );
    expect(coreEvents.emitFeedback).toHaveBeenCalledWith(
      'warning',
      expect.stringContaining('Transcript is truncated'),
    );
    expect(onTriggerContinuation).not.toHaveBeenCalled();
  });
});

// The convertSessionToHistoryFormats tests are self-contained and do not need changes.
describe('convertSessionToHistoryFormats', () => {
  it('should convert empty messages array', () => {
    const result = convertSessionToHistoryFormats([]);
    expect(result.uiHistory).toEqual([]);
    expect(convertSessionToClientHistory([])).toEqual([]);
  });

  it('should convert basic user and model messages', () => {
    const messages: MessageRecord[] = [
      { type: 'user', content: 'Hello' } as MessageRecord,
      { type: 'm31a', content: 'Hi there' } as MessageRecord,
    ];

    const result = convertSessionToHistoryFormats(messages);

    expect(result.uiHistory).toHaveLength(2);
    expect(result.uiHistory[0]).toMatchObject({ type: 'user', text: 'Hello' });
    expect(result.uiHistory[1]).toMatchObject({
      type: 'm31a',
      text: 'Hi there',
    });

    const clientHistory = convertSessionToClientHistory(messages);
    expect(clientHistory).toHaveLength(2);
    expect(clientHistory.map((h) => h.content)).toEqual([
      {
        role: 'user',
        parts: [{ text: 'Hello' }],
      },
      {
        role: 'model',
        parts: [{ text: 'Hi there' }],
      },
    ]);
  });

  it('should convert thinking tokens (thoughts) to thinking history items', () => {
    const messages: MessageRecord[] = [
      {
        type: 'm31a',
        content: 'Hi there',
        thoughts: [
          {
            subject: 'Thinking...',
            description: 'I should say hello.',
            timestamp: new Date().toISOString(),
          },
        ],
      } as MessageRecord,
    ];

    const result = convertSessionToHistoryFormats(messages);

    expect(result.uiHistory).toHaveLength(2);
    expect(result.uiHistory[0]).toMatchObject({
      type: 'thinking',
      thought: {
        subject: 'Thinking...',
        description: 'I should say hello.',
      },
    });
    expect(result.uiHistory[1]).toMatchObject({
      type: 'm31a',
      text: 'Hi there',
    });
  });

  it('should prioritize displayContent for UI history but use content for client history', () => {
    const messages: MessageRecord[] = [
      {
        type: 'user',
        content: [{ text: 'Expanded content' }],
        displayContent: [{ text: 'User input' }],
      } as MessageRecord,
    ];

    const result = convertSessionToHistoryFormats(messages);

    expect(result.uiHistory).toHaveLength(1);
    expect(result.uiHistory[0]).toMatchObject({
      type: 'user',
      text: 'User input',
    });

    const clientHistory = convertSessionToClientHistory(messages);
    expect(clientHistory).toHaveLength(1);
    expect(clientHistory.map((h) => h.content)).toEqual([
      {
        role: 'user',
        parts: [{ text: 'Expanded content' }],
      },
    ]);
  });

  it('should filter out slash commands from client history but keep in UI', () => {
    const messages: MessageRecord[] = [
      { type: 'user', content: '/help' } as MessageRecord,
      { type: 'info', content: 'Help text' } as MessageRecord,
    ];

    const result = convertSessionToHistoryFormats(messages);

    expect(result.uiHistory).toHaveLength(2);
    expect(result.uiHistory[0]).toMatchObject({ type: 'user', text: '/help' });
    expect(result.uiHistory[1]).toMatchObject({
      type: 'info',
      text: 'Help text',
    });

    expect(convertSessionToClientHistory(messages)).toHaveLength(0);
  });

  it('should handle tool calls and responses', () => {
    const messages: MessageRecord[] = [
      { type: 'user', content: 'What time is it?' } as MessageRecord,
      {
        type: 'm31a',
        content: '',
        toolCalls: [
          {
            id: 'call_1',
            name: 'get_time',
            args: {},
            status: CoreToolCallStatus.Success,
            result: '12:00',
          },
        ],
      } as unknown as MessageRecord,
    ];

    const result = convertSessionToHistoryFormats(messages);

    expect(result.uiHistory).toHaveLength(2);
    expect(result.uiHistory[0]).toMatchObject({
      type: 'user',
      text: 'What time is it?',
    });
    expect(result.uiHistory[1]).toMatchObject({
      type: 'tool_group',
      tools: [
        expect.objectContaining({
          callId: 'call_1',
          name: 'get_time',
          status: CoreToolCallStatus.Success,
        }),
      ],
    });

    const clientHistory = convertSessionToClientHistory(messages);
    expect(clientHistory).toHaveLength(3); // User, Model (call), User (response)
    expect(clientHistory.map((h) => h.content)).toEqual([
      {
        role: 'user',
        parts: [{ text: 'What time is it?' }],
      },
      {
        role: 'model',
        parts: [
          {
            functionCall: {
              name: 'get_time',
              args: {},
              id: 'call_1',
            },
          },
        ],
      },
      {
        role: 'user',
        parts: [
          {
            functionResponse: {
              name: 'get_time',
              response: { output: '12:00' },
              id: 'call_1',
            },
          },
        ],
      },
    ]);
  });
});
