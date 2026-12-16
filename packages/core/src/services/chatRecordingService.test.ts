import { expect, it, describe, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const fsModule = {
    ...actual,
    mkdirSync: vi.fn(actual.mkdirSync),
    appendFileSync: vi.fn(actual.appendFileSync),
    writeFileSync: vi.fn(actual.writeFileSync),
    readFileSync: vi.fn(actual.readFileSync),
    unlinkSync: vi.fn(actual.unlinkSync),
    existsSync: vi.fn(actual.existsSync),
    readdirSync: vi.fn(actual.readdirSync),
    promises: {
      ...actual.promises,
      stat: vi.fn(actual.promises.stat),
      readFile: vi.fn(actual.promises.readFile),
      unlink: vi.fn(actual.promises.unlink),
      readdir: vi.fn(actual.promises.readdir),
      open: vi.fn(actual.promises.open),
      rm: vi.fn(actual.promises.rm),
      mkdir: vi.fn(actual.promises.mkdir),
      writeFile: vi.fn(actual.promises.writeFile),
    },
  };
  return {
    ...fsModule,
    default: fsModule,
  };
});

import {
  ChatRecordingService,
  SESSION_FILE_PREFIX,
  hasResumableConversationContent,
  isResumableMessageRecord,
  loadConversationRecord,
  MAX_HISTORY_MESSAGES,
  type ConversationRecord,
  type ToolCallRecord,
  type MessageRecord,
} from './chatRecordingService.js';
import type { WorkspaceContext } from '../utils/workspaceContext.js';
import { CoreToolCallStatus } from '../scheduler/types.js';
import type { Part } from '@m31a/genai';
import type { Config } from '../config/config.js';
import { getProjectHash } from '../utils/paths.js';
import type { HistoryTurn } from '../core/agentChatHistory.js';
import { coreEvents } from '../utils/events.js';

vi.mock('../utils/paths.js');
vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  let count = 0;
  return {
    ...actual,
    randomUUID: vi.fn(() => `test-uuid-${count++}`),
    createHash: vi.fn(() => ({
      update: vi.fn(() => ({
        digest: vi.fn(() => 'mocked-hash'),
      })),
    })),
  };
});

describe('ChatRecordingService', () => {
  let chatRecordingService: ChatRecordingService;
  let mockConfig: Config;
  let testTempDir: string;

  function createTestMockConfig(promptId: string = 'test-session-id'): Config {
    const configObj = {
      toolRegistry: {
        getTool: vi.fn(),
      },
      promptId,
      getSessionId: vi.fn().mockReturnValue(promptId),
      getProjectRoot: vi.fn().mockReturnValue('/test/project/root'),
      storage: {
        getProjectTempDir: vi.fn().mockReturnValue(testTempDir),
      },
      getModel: vi.fn().mockReturnValue('m31a-pro'),
      getDebugMode: vi.fn().mockReturnValue(false),
      getWorkspaceContext: vi.fn().mockReturnValue({
        getDirectories: vi.fn().mockReturnValue([]),
      }),
      getToolRegistry: vi.fn().mockReturnValue({
        getTool: vi.fn().mockReturnValue({
          displayName: 'Test Tool',
          description: 'A test tool',
          isOutputMarkdown: false,
        }),
      }),
    };

    // Ensure configObj.config points to itself for AgentLoopContext parity
    Object.defineProperty(configObj, 'config', {
      get() {
        return configObj;
      },
    });

    return configObj as unknown as Config;
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });
  beforeEach(async () => {
    testTempDir = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'chat-recording-test-'),
    );

    mockConfig = createTestMockConfig('test-session-id');

    vi.mocked(getProjectHash).mockReturnValue('test-project-hash');
    chatRecordingService = new ChatRecordingService(mockConfig);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (testTempDir) {
      await fs.promises.rm(testTempDir, { recursive: true, force: true });
    }
  });

  describe('isResumableMessageRecord', () => {
    it('should treat malformed messages without content as non-resumable', () => {
      const message = {
        id: 'malformed-message',
        timestamp: '2024-01-01T00:00:00.000Z',
        type: 'user',
      } as MessageRecord;

      expect(() => isResumableMessageRecord(message)).not.toThrow();
      expect(isResumableMessageRecord(message)).toBe(false);
    });

    it('should return false for command-only messages', () => {
      const messages = [
        {
          type: 'user',
          content: '/resume',
          id: 'msg1',
          timestamp: '2024-01-01T10:00:00.000Z',
        },
        {
          type: 'user',
          content: '?help',
          id: 'msg2',
          timestamp: '2024-01-01T10:01:00.000Z',
        },
      ] as MessageRecord[];

      expect(hasResumableConversationContent(messages)).toBe(false);
    });

    it('should return false for internal context-only messages', () => {
      const messages = [
        {
          type: 'user',
          content: '<session_context>previous state</session_context>',
          id: 'msg1',
          timestamp: '2024-01-01T10:00:00.000Z',
        },
        {
          type: 'user',
          content: '<hook_context>hook data</hook_context>',
          id: 'msg2',
          timestamp: '2024-01-01T10:01:00.000Z',
        },
      ] as MessageRecord[];

      expect(hasResumableConversationContent(messages)).toBe(false);
    });

    it('should return true for real user or assistant content', () => {
      const messages = [
        {
          type: 'user',
          content: '/resume',
          id: 'msg1',
          timestamp: '2024-01-01T10:00:00.000Z',
        },
        {
          type: 'm31a',
          content: 'I can help with that.',
          id: 'msg2',
          timestamp: '2024-01-01T10:01:00.000Z',
        },
      ] as MessageRecord[];

      expect(hasResumableConversationContent(messages)).toBe(true);
    });

    it('should return false when messages is undefined or empty', () => {
      expect(hasResumableConversationContent(undefined)).toBe(false);
      expect(hasResumableConversationContent([])).toBe(false);
    });
  });

  describe('initialize', () => {
    it('should create a new session if none is provided', async () => {
      await chatRecordingService.initialize();
      chatRecordingService.recordMessage({
        type: 'user',
        content: 'ping',
        model: 'm',
      });

      const chatsDir = path.join(testTempDir, 'chats');
      expect(fs.existsSync(chatsDir)).toBe(true);
      const files = fs.readdirSync(chatsDir);
      expect(files.length).toBeGreaterThan(0);
      expect(files[0]).toMatch(/^session-.*-test-ses\.jsonl$/);
    });

    it('should not append to or poison an existing session file in the same UTC minute', async () => {
      await chatRecordingService.initialize();
      chatRecordingService.recordMessage({
        type: 'user',
        content: 'Reply with exactly: alpha',
        model: 'm31a-pro',
      });
      chatRecordingService.recordMessage({
        type: 'm31a',
        content: 'alpha',
        model: 'm31a-pro',
      });

      const originalFilePath = chatRecordingService.getConversationFilePath()!;
      expect(fs.existsSync(originalFilePath)).toBe(true);

      // A second fresh initialization in the same UTC minute for the same sessionId
      // (e.g. during eager config initialization before resumeChat) must not append a
      // context-only checkpoint onto the existing session file.
      const secondRecordingService = new ChatRecordingService(mockConfig);
      await secondRecordingService.initialize();
      secondRecordingService.updateMessagesFromHistory([
        {
          id: 'ctx-1',
          content: {
            role: 'user',
            parts: [{ text: '<session_context>env</session_context>' }],
          },
        } as HistoryTurn,
      ]);

      const secondFilePath = secondRecordingService.getConversationFilePath()!;
      expect(secondFilePath).not.toBe(originalFilePath);
      expect(path.basename(secondFilePath)).toMatch(
        /^session-.*-1-test-ses\.jsonl$/,
      );

      const reloadedOriginal = await loadConversationRecord(originalFilePath);
      expect(reloadedOriginal).not.toBeNull();
      expect(reloadedOriginal?.hasResumableContent).toBe(true);
      expect(reloadedOriginal?.messages).toHaveLength(2);
    });

    it('should include the conversation kind when specified', async () => {
      await chatRecordingService.initialize(undefined, 'subagent');
      chatRecordingService.recordMessage({
        type: 'user',
        content: 'ping',
        model: 'm',
      });

      const sessionFile = chatRecordingService.getConversationFilePath()!;
      const conversation = (await loadConversationRecord(
        sessionFile,
      )) as ConversationRecord;
      expect(conversation.kind).toBe('subagent');
    });

    it('should create a subdirectory for subagents if parentSessionId is present', async () => {
      const parentSessionId = 'test-parent-uuid';
      Object.defineProperty(mockConfig, 'parentSessionId', {
        value: parentSessionId,
        writable: true,
        configurable: true,
      });

      await chatRecordingService.initialize(undefined, 'subagent');
      chatRecordingService.recordMessage({
        type: 'user',
        content: 'ping',
        model: 'm',
      });

      const chatsDir = path.join(testTempDir, 'chats');
      const subagentDir = path.join(chatsDir, parentSessionId);
      expect(fs.existsSync(subagentDir)).toBe(true);

      const files = fs.readdirSync(subagentDir);
      expect(files.length).toBeGreaterThan(0);
      expect(files[0]).toBe('test-session-id.jsonl');
    });

    it('should inherit workspace directories for subagents during initialization', async () => {
      const mockDirectories = ['/project/dir1', '/project/dir2'];
      vi.mocked(mockConfig.getWorkspaceContext).mockReturnValue({
        getDirectories: vi.fn().mockReturnValue(mockDirectories),
      } as unknown as WorkspaceContext);

      // Initialize as a subagent
      await chatRecordingService.initialize(undefined, 'subagent');

      // Recording a message triggers the disk write
      chatRecordingService.recordMessage({
        type: 'user',
        content: 'ping',
        model: 'm',
      });

      const sessionFile = chatRecordingService.getConversationFilePath()!;
      const conversation = (await loadConversationRecord(
        sessionFile,
      )) as ConversationRecord;

      expect(conversation.kind).toBe('subagent');
      expect(conversation.directories).toEqual(mockDirectories);
    });

    it('should resume from an existing session if provided', async () => {
      const chatsDir = path.join(testTempDir, 'chats');
      fs.mkdirSync(chatsDir, { recursive: true });
      const sessionFile = path.join(chatsDir, 'session.jsonl');
      const initialData = {
        sessionId: 'old-session-id',
        projectHash: 'test-project-hash',
        messages: [],
      };
      fs.writeFileSync(
        sessionFile,
        JSON.stringify({ ...initialData, messages: undefined }) +
          '\n' +
          (initialData.messages || [])
            .map((m: unknown) => JSON.stringify(m))
            .join('\n') +
          '\n',
      );

      await chatRecordingService.initialize({
        filePath: sessionFile,
        conversation: {
          sessionId: 'old-session-id',
        } as ConversationRecord,
      });

      const conversation = (await loadConversationRecord(
        sessionFile,
      )) as ConversationRecord;
      expect(conversation.sessionId).toBe('old-session-id');
    });

    it('should safely handle resumed session files with undefined messages and initialize array', async () => {
      const chatsDir = path.join(testTempDir, 'chats');
      fs.mkdirSync(chatsDir, { recursive: true });
      const sessionFile = path.join(chatsDir, 'session-undefined-msgs.jsonl');
      fs.writeFileSync(
        sessionFile,
        JSON.stringify({
          sessionId: 'undefined-msgs-id',
          projectHash: 'test-project-hash',
          startTime: new Date().toISOString(),
          lastUpdated: new Date().toISOString(),
        }) + '\n',
      );

      await expect(
        chatRecordingService.initialize({
          filePath: sessionFile,
          conversation: {
            sessionId: 'undefined-msgs-id',
            projectHash: 'test-project-hash',
          } as ConversationRecord,
        }),
      ).resolves.not.toThrow();

      const conv = chatRecordingService.getConversation();
      expect(conv).not.toBeNull();
      expect(conv?.messages).toEqual([]);
    });

    it('should fall back to the in-memory conversation when the file cannot be reloaded', async () => {
      // Regression test for the `/compress` "Failed to load resumed session
      // data from file" bug: when resuming with a filePath that cannot be
      // loaded from disk, initialize must NOT throw. It should adopt the
      // in-memory conversation it was handed and rewrite a clean file.
      const chatsDir = path.join(testTempDir, 'chats');
      fs.mkdirSync(chatsDir, { recursive: true });
      const missingFile = path.join(chatsDir, 'missing-session.jsonl');
      expect(fs.existsSync(missingFile)).toBe(false);

      const inMemoryConversation = {
        sessionId: 'resumed-session-id',
        projectHash: 'resumed-project-hash',
        startTime: new Date().toISOString(),
        lastUpdated: new Date().toISOString(),
        messages: [
          {
            id: 'msg-1',
            type: 'user',
            timestamp: new Date().toISOString(),
            content: 'hello from memory',
          },
        ],
      } as unknown as ConversationRecord;

      await expect(
        chatRecordingService.initialize({
          filePath: missingFile,
          conversation: inMemoryConversation,
        }),
      ).resolves.not.toThrow();

      // The in-memory conversation is adopted.
      expect(chatRecordingService.getConversation()?.sessionId).toBe(
        'resumed-session-id',
      );

      // A clean, loadable file is rewritten from the in-memory copy so future
      // loads and appends succeed.
      const reloaded = (await loadConversationRecord(
        missingFile,
      )) as ConversationRecord;
      expect(reloaded).not.toBeNull();
      expect(reloaded.sessionId).toBe('resumed-session-id');
      expect(reloaded.projectHash).toBe('resumed-project-hash');
      expect(reloaded.messages).toHaveLength(1);
    });

    it('should preserve an unreadable session file instead of destroying it', async () => {
      // The reload may have failed only transiently, so the original bytes
      // must survive the recovery rewrite.
      const chatsDir = path.join(testTempDir, 'chats');
      fs.mkdirSync(chatsDir, { recursive: true });
      const sessionFile = path.join(chatsDir, 'unreadable.jsonl');

      // No usable metadata line => loadConversationRecord() returns null.
      const originalBytes = '{"not":"a valid metadata line"}\n';
      fs.writeFileSync(sessionFile, originalBytes);

      await chatRecordingService.initialize({
        filePath: sessionFile,
        conversation: {
          sessionId: 'recovered-session-id',
          projectHash: 'recovered-project-hash',
          startTime: new Date().toISOString(),
          lastUpdated: new Date().toISOString(),
          messages: [],
        } as unknown as ConversationRecord,
      });

      // The rewritten file is loadable again...
      const reloaded = (await loadConversationRecord(
        sessionFile,
      )) as ConversationRecord;
      expect(reloaded.sessionId).toBe('recovered-session-id');

      // ...and the original bytes were kept alongside it.
      const preserved = fs
        .readdirSync(chatsDir)
        .filter((f) => f.startsWith('unreadable.jsonl.unreadable-'));
      expect(preserved).toHaveLength(1);
      expect(fs.readFileSync(path.join(chatsDir, preserved[0]), 'utf-8')).toBe(
        originalBytes,
      );
    });

    it('should not leave a temp file behind when the rewrite fails', async () => {
      const chatsDir = path.join(testTempDir, 'chats');
      fs.mkdirSync(chatsDir, { recursive: true });
      const sessionFile = path.join(chatsDir, 'rewrite-fails.jsonl');

      // Fail the rename that publishes the temp file, leaving it orphaned.
      const realRename = fs.renameSync;
      vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
        if (String(from).includes('.tmp-')) {
          throw new Error('simulated rename failure');
        }
        return realRename(from, to);
      });

      await expect(
        chatRecordingService.initialize({
          filePath: sessionFile,
          conversation: {
            sessionId: 'temp-cleanup-session',
            projectHash: 'temp-cleanup-hash',
            startTime: new Date().toISOString(),
            lastUpdated: new Date().toISOString(),
            messages: [],
          } as unknown as ConversationRecord,
        }),
      ).rejects.toThrow('simulated rename failure');

      const leftovers = fs
        .readdirSync(chatsDir)
        .filter((f) => f.includes('.tmp-'));
      expect(leftovers).toEqual([]);
    });
  });

  describe('recordMessage', () => {
    beforeEach(async () => {
      await chatRecordingService.initialize();
    });

    it('should record a new message', async () => {
      chatRecordingService.recordMessage({
        type: 'user',
        content: 'Hello',
        displayContent: 'User Hello',
        model: 'm31a-pro',
      });

      const sessionFile = chatRecordingService.getConversationFilePath()!;
      const conversation = (await loadConversationRecord(
        sessionFile,
      )) as ConversationRecord;

      expect(conversation.messages).toHaveLength(1);
      expect(conversation.messages[0].content).toBe('Hello');
      expect(conversation.messages[0].displayContent).toBe('User Hello');
      expect(conversation.messages[0].type).toBe('user');
    });

    it('should create separate messages when recording multiple messages', async () => {
      chatRecordingService.recordMessage({
        type: 'user',
        content: 'World',
        model: 'm31a-pro',
      });

      const sessionFile = chatRecordingService.getConversationFilePath()!;
      const conversation = (await loadConversationRecord(
        sessionFile,
      )) as ConversationRecord;
      expect(conversation.messages).toHaveLength(1);
      expect(conversation.messages[0].content).toBe('World');
    });
  });

  describe('recordThought', () => {
    it('should queue a thought', async () => {
      await chatRecordingService.initialize();
      chatRecordingService.recordThought({
        subject: 'Thinking',
        description: 'Thinking...',
      });
      // @ts-expect-error private property
      expect(chatRecordingService.queuedThoughts).toHaveLength(1);
      // @ts-expect-error private property
      expect(chatRecordingService.queuedThoughts[0].subject).toBe('Thinking');
    });
  });

  describe('recordMessageTokens', () => {
    beforeEach(async () => {
      await chatRecordingService.initialize();
    });

    it('should update the last message with token info', async () => {
      chatRecordingService.recordMessage({
        type: 'm31a',
        content: 'Response',
        model: 'm31a-pro',
      });

      chatRecordingService.recordMessageTokens({
        promptTokenCount: 1,
        candidatesTokenCount: 2,
        totalTokenCount: 3,
        cachedContentTokenCount: 0,
      });

      const sessionFile = chatRecordingService.getConversationFilePath()!;
      const conversation = (await loadConversationRecord(
        sessionFile,
      )) as ConversationRecord;
      const m31aMsg = conversation.messages[0] as MessageRecord & {
        type: 'm31a';
      };
      expect(m31aMsg.tokens).toEqual({
        input: 1,
        output: 2,
        total: 3,
        cached: 0,
        thoughts: 0,
        tool: 0,
      });
    });

    it('should queue token info if the last message already has tokens', async () => {
      chatRecordingService.recordMessage({
        type: 'm31a',
        content: 'Response',
        model: 'm31a-pro',
      });

      chatRecordingService.recordMessageTokens({
        promptTokenCount: 1,
        candidatesTokenCount: 1,
        totalTokenCount: 2,
        cachedContentTokenCount: 0,
      });

      chatRecordingService.recordMessageTokens({
        promptTokenCount: 2,
        candidatesTokenCount: 2,
        totalTokenCount: 4,
        cachedContentTokenCount: 0,
      });

      // @ts-expect-error private property
      expect(chatRecordingService.queuedTokens).toEqual({
        input: 2,
        output: 2,
        total: 4,
        cached: 0,
        thoughts: 0,
        tool: 0,
      });
    });

    it('should not write to disk when queuing tokens (no last m31a message)', async () => {
      const appendFileSyncSpy = vi.mocked(fs.appendFileSync);

      // Clear spy call count after initialize writes the initial file
      appendFileSyncSpy.mockClear();

      // No m31a message recorded yet, so tokens should only be queued
      chatRecordingService.recordMessageTokens({
        promptTokenCount: 5,
        candidatesTokenCount: 10,
        totalTokenCount: 15,
        cachedContentTokenCount: 0,
      });

      // writeFileSync should NOT have been called since we only queued
      expect(appendFileSyncSpy).not.toHaveBeenCalled();

      // @ts-expect-error private property
      expect(chatRecordingService.queuedTokens).toEqual({
        input: 5,
        output: 10,
        total: 15,
        cached: 0,
        thoughts: 0,
        tool: 0,
      });
    });

    it('should not write to disk when queuing tokens (last message already has tokens)', async () => {
      chatRecordingService.recordMessage({
        type: 'm31a',
        content: 'Response',
        model: 'm31a-pro',
      });

      // First recordMessageTokens updates the message and writes to disk
      chatRecordingService.recordMessageTokens({
        promptTokenCount: 1,
        candidatesTokenCount: 1,
        totalTokenCount: 2,
        cachedContentTokenCount: 0,
      });

      const appendFileSyncSpy = vi.mocked(fs.appendFileSync);
      appendFileSyncSpy.mockClear();

      // Second call should only queue, NOT write to disk
      chatRecordingService.recordMessageTokens({
        promptTokenCount: 2,
        candidatesTokenCount: 2,
        totalTokenCount: 4,
        cachedContentTokenCount: 0,
      });

      expect(appendFileSyncSpy).not.toHaveBeenCalled();
    });

    it('should use in-memory cache and not re-read from disk on subsequent operations', async () => {
      chatRecordingService.recordMessage({
        type: 'm31a',
        content: 'Response',
        model: 'm31a-pro',
      });

      const readFileSyncSpy = vi.mocked(fs.readFileSync);
      readFileSyncSpy.mockClear();

      // These operations should all use the in-memory cache
      chatRecordingService.recordMessageTokens({
        promptTokenCount: 1,
        candidatesTokenCount: 1,
        totalTokenCount: 2,
        cachedContentTokenCount: 0,
      });

      chatRecordingService.recordMessage({
        type: 'm31a',
        content: 'Another response',
        model: 'm31a-pro',
      });

      chatRecordingService.saveSummary('Test summary');

      // readFileSync should NOT have been called since we use the in-memory cache
      expect(readFileSyncSpy).not.toHaveBeenCalled();
    });
  });

  describe('recordToolCalls', () => {
    beforeEach(async () => {
      await chatRecordingService.initialize();
    });

    it('should add new tool calls to the last message', async () => {
      chatRecordingService.recordMessage({
        type: 'm31a',
        content: '',
        model: 'm31a-pro',
      });

      const toolCall: ToolCallRecord = {
        id: 'tool-1',
        name: 'testTool',
        args: {},
        status: CoreToolCallStatus.AwaitingApproval,
        timestamp: new Date().toISOString(),
      };
      chatRecordingService.recordToolCalls('m31a-pro', [toolCall]);

      const sessionFile = chatRecordingService.getConversationFilePath()!;
      const conversation = (await loadConversationRecord(
        sessionFile,
      )) as ConversationRecord;
      const m31aMsg = conversation.messages[0] as MessageRecord & {
        type: 'm31a';
      };
      expect(m31aMsg.toolCalls).toHaveLength(1);
      expect(m31aMsg.toolCalls![0].name).toBe('testTool');
    });

    it('should preserve dynamic description and NOT overwrite with generic one', async () => {
      chatRecordingService.recordMessage({
        type: 'm31a',
        content: '',
        model: 'm31a-pro',
      });

      const dynamicDescription = 'DYNAMIC DESCRIPTION (e.g. Read file foo.txt)';
      const toolCall: ToolCallRecord = {
        id: 'tool-1',
        name: 'testTool',
        args: {},
        status: CoreToolCallStatus.Success,
        timestamp: new Date().toISOString(),
        description: dynamicDescription,
      };

      chatRecordingService.recordToolCalls('m31a-pro', [toolCall]);

      const sessionFile = chatRecordingService.getConversationFilePath()!;
      const conversation = (await loadConversationRecord(
        sessionFile,
      )) as ConversationRecord;
      const m31aMsg = conversation.messages[0] as MessageRecord & {
        type: 'm31a';
      };

      expect(m31aMsg.toolCalls![0].description).toBe(dynamicDescription);
    });

    it('should create a new message if the last message is not from m31a', async () => {
      chatRecordingService.recordMessage({
        type: 'user',
        content: 'call a tool',
        model: 'm31a-pro',
      });

      const toolCall: ToolCallRecord = {
        id: 'tool-1',
        name: 'testTool',
        args: {},
        status: CoreToolCallStatus.AwaitingApproval,
        timestamp: new Date().toISOString(),
      };
      chatRecordingService.recordToolCalls('m31a-pro', [toolCall]);

      const sessionFile = chatRecordingService.getConversationFilePath()!;
      const conversation = (await loadConversationRecord(
        sessionFile,
      )) as ConversationRecord;
      expect(conversation.messages).toHaveLength(2);
      expect(conversation.messages[1].type).toBe('m31a');
      expect(
        (conversation.messages[1] as MessageRecord & { type: 'm31a' })
          .toolCalls,
      ).toHaveLength(1);
    });

    it('should record agentId when provided', async () => {
      chatRecordingService.recordMessage({
        type: 'm31a',
        content: '',
        model: 'm31a-pro',
      });

      const toolCall: ToolCallRecord = {
        id: 'tool-1',
        name: 'testTool',
        args: {},
        status: CoreToolCallStatus.Success,
        timestamp: new Date().toISOString(),
        agentId: 'test-agent-id',
      };
      chatRecordingService.recordToolCalls('m31a-pro', [toolCall]);

      const sessionFile = chatRecordingService.getConversationFilePath()!;
      const conversation = (await loadConversationRecord(
        sessionFile,
      )) as ConversationRecord;
      const m31aMsg = conversation.messages[0] as MessageRecord & {
        type: 'm31a';
      };
      expect(m31aMsg.toolCalls).toHaveLength(1);
      expect(m31aMsg.toolCalls![0].agentId).toBe('test-agent-id');
    });
  });

  describe('deleteSession', () => {
    it('should delete the session file, tool outputs, session directory, and logs if they exist', async () => {
      const sessionId = 'test-session-id';
      const shortId = '12345678';
      const chatsDir = path.join(testTempDir, 'chats');
      const logsDir = path.join(testTempDir, 'logs');
      const toolOutputsDir = path.join(testTempDir, 'tool-outputs');
      const sessionDir = path.join(testTempDir, sessionId);

      fs.mkdirSync(chatsDir, { recursive: true });
      fs.mkdirSync(logsDir, { recursive: true });
      fs.mkdirSync(toolOutputsDir, { recursive: true });
      fs.mkdirSync(sessionDir, { recursive: true });

      // Create main session file with timestamp
      const sessionFile = path.join(
        chatsDir,
        `session-2023-01-01T00-00-${shortId}.jsonl`,
      );
      fs.writeFileSync(sessionFile, JSON.stringify({ sessionId }) + '\n');

      const logFile = path.join(logsDir, `session-${sessionId}.jsonl`);
      fs.writeFileSync(logFile, '{}');

      const toolOutputDir = path.join(toolOutputsDir, `session-${sessionId}`);
      fs.mkdirSync(toolOutputDir, { recursive: true });

      // Call with shortId
      await chatRecordingService.deleteSession(shortId);

      expect(fs.existsSync(sessionFile)).toBe(false);
      expect(fs.existsSync(logFile)).toBe(false);
      expect(fs.existsSync(toolOutputDir)).toBe(false);
      expect(fs.existsSync(sessionDir)).toBe(false);
    });

    it('should delete legacy pretty-printed session files and their artifacts', async () => {
      const sessionId = 'legacy-uuid';
      const shortId = 'legacy12';
      const chatsDir = path.join(testTempDir, 'chats');
      const toolOutputsDir = path.join(testTempDir, 'tool-outputs');

      fs.mkdirSync(chatsDir, { recursive: true });
      fs.mkdirSync(toolOutputsDir, { recursive: true });

      const sessionFile = path.join(
        chatsDir,
        `session-2023-01-01T00-00-${shortId}.json`,
      );
      // Pretty-printed JSON (not JSONL)
      fs.writeFileSync(
        sessionFile,
        JSON.stringify({ sessionId, messages: [] }, null, 2),
      );

      const toolOutputDir = path.join(toolOutputsDir, `session-${sessionId}`);
      fs.mkdirSync(toolOutputDir, { recursive: true });
      fs.writeFileSync(path.join(toolOutputDir, 'output.txt'), 'data');

      await chatRecordingService.deleteSession(shortId);

      expect(fs.existsSync(sessionFile)).toBe(false);
      expect(fs.existsSync(toolOutputDir)).toBe(false);
    });

    it('should delete the session file even if it is corrupted (invalid JSON)', async () => {
      const shortId = 'corrupt1';
      const chatsDir = path.join(testTempDir, 'chats');

      fs.mkdirSync(chatsDir, { recursive: true });

      const sessionFile = path.join(
        chatsDir,
        `session-2023-01-01T00-00-${shortId}.jsonl`,
      );
      fs.writeFileSync(sessionFile, 'not-json');

      await chatRecordingService.deleteSession(shortId);

      expect(fs.existsSync(sessionFile)).toBe(false);
    });

    it('should delete subagent files and their logs when parent is deleted', async () => {
      const parentSessionId = '12345678-session-id';
      const shortId = '12345678';
      const subagentSessionId = 'subagent-session-id';
      const chatsDir = path.join(testTempDir, 'chats');
      const logsDir = path.join(testTempDir, 'logs');
      const toolOutputsDir = path.join(testTempDir, 'tool-outputs');

      fs.mkdirSync(chatsDir, { recursive: true });
      fs.mkdirSync(logsDir, { recursive: true });
      fs.mkdirSync(toolOutputsDir, { recursive: true });

      // Create parent session file
      const parentFile = path.join(
        chatsDir,
        `session-2023-01-01T00-00-${shortId}.jsonl`,
      );
      fs.writeFileSync(
        parentFile,
        JSON.stringify({ sessionId: parentSessionId }) + '\n',
      );

      // Create subagent session file in subdirectory
      const subagentDir = path.join(chatsDir, parentSessionId);
      fs.mkdirSync(subagentDir, { recursive: true });
      const subagentFile = path.join(subagentDir, `${subagentSessionId}.jsonl`);
      fs.writeFileSync(
        subagentFile,
        JSON.stringify({ sessionId: subagentSessionId, kind: 'subagent' }) +
          '\n',
      );

      // Create logs for both
      const parentLog = path.join(logsDir, `session-${parentSessionId}.jsonl`);
      fs.writeFileSync(parentLog, '{}');
      const subagentLog = path.join(
        logsDir,
        `session-${subagentSessionId}.jsonl`,
      );
      fs.writeFileSync(subagentLog, '{}');

      // Create tool outputs for both
      const parentToolOutputDir = path.join(
        toolOutputsDir,
        `session-${parentSessionId}`,
      );
      fs.mkdirSync(parentToolOutputDir, { recursive: true });
      const subagentToolOutputDir = path.join(
        toolOutputsDir,
        `session-${subagentSessionId}`,
      );
      fs.mkdirSync(subagentToolOutputDir, { recursive: true });

      // Call with parent sessionId
      await chatRecordingService.deleteSession(parentSessionId);

      expect(fs.existsSync(parentFile)).toBe(false);
      expect(fs.existsSync(subagentFile)).toBe(false);
      expect(fs.existsSync(subagentDir)).toBe(false); // Subagent directory should be deleted
      expect(fs.existsSync(parentLog)).toBe(false);
      expect(fs.existsSync(subagentLog)).toBe(false);
      expect(fs.existsSync(parentToolOutputDir)).toBe(false);
      expect(fs.existsSync(subagentToolOutputDir)).toBe(false);
    });

    it('should delete subagent files and their logs when parent is deleted (legacy flat structure)', async () => {
      const parentSessionId = '12345678-session-id';
      const shortId = '12345678';
      const subagentSessionId = 'subagent-session-id';
      const chatsDir = path.join(testTempDir, 'chats');
      const logsDir = path.join(testTempDir, 'logs');

      fs.mkdirSync(chatsDir, { recursive: true });
      fs.mkdirSync(logsDir, { recursive: true });

      // Create parent session file
      const parentFile = path.join(
        chatsDir,
        `session-2023-01-01T00-00-${shortId}.jsonl`,
      );
      fs.writeFileSync(
        parentFile,
        JSON.stringify({ sessionId: parentSessionId }) + '\n',
      );

      // Create legacy subagent session file (flat in chatsDir)
      const subagentFile = path.join(
        chatsDir,
        `session-2023-01-01T00-01-${shortId}.jsonl`,
      );
      fs.writeFileSync(
        subagentFile,
        JSON.stringify({ sessionId: subagentSessionId, kind: 'subagent' }) +
          '\n',
      );

      // Call with parent sessionId
      await chatRecordingService.deleteSession(parentSessionId);

      expect(fs.existsSync(parentFile)).toBe(false);
      expect(fs.existsSync(subagentFile)).toBe(false);
    });

    it('should delete by basename', async () => {
      const sessionId = 'test-session-id';
      const shortId = '12345678';
      const chatsDir = path.join(testTempDir, 'chats');
      const logsDir = path.join(testTempDir, 'logs');

      fs.mkdirSync(chatsDir, { recursive: true });
      fs.mkdirSync(logsDir, { recursive: true });

      const basename = `session-2023-01-01T00-00-${shortId}`;
      const sessionFile = path.join(chatsDir, `${basename}.jsonl`);
      fs.writeFileSync(sessionFile, JSON.stringify({ sessionId }) + '\n');

      const logFile = path.join(logsDir, `session-${sessionId}.jsonl`);
      fs.writeFileSync(logFile, '{}');

      // Call with basename
      await chatRecordingService.deleteSession(basename);

      expect(fs.existsSync(sessionFile)).toBe(false);
      expect(fs.existsSync(logFile)).toBe(false);
    });

    it('should not throw if session file does not exist', async () => {
      await expect(
        chatRecordingService.deleteSession('non-existent'),
      ).resolves.not.toThrow();
    });
  });

  describe('deleteCurrentSessionAsync', () => {
    it('should asynchronously delete the current session file and tool outputs', async () => {
      await chatRecordingService.initialize();
      // Record a message to trigger the file write (writeConversation skips
      // writing when there are no messages).
      chatRecordingService.recordMessage({
        type: 'user',
        content: 'test',
        model: 'm31a-pro',
      });
      const conversationFile = chatRecordingService.getConversationFilePath();
      expect(conversationFile).not.toBeNull();

      // Create a tool output directory matching the session ID used by
      // deleteSessionArtifactsAsync (this.sessionId = mockConfig.promptId).
      const toolOutputDir = path.join(
        testTempDir,
        'tool-outputs',
        'session-test-session-id',
      );
      fs.mkdirSync(toolOutputDir, { recursive: true });
      fs.writeFileSync(path.join(toolOutputDir, 'output.txt'), 'data');

      expect(fs.existsSync(conversationFile!)).toBe(true);
      expect(fs.existsSync(toolOutputDir)).toBe(true);

      await chatRecordingService.deleteCurrentSessionAsync();

      expect(fs.existsSync(conversationFile!)).toBe(false);
      expect(fs.existsSync(toolOutputDir)).toBe(false);
    });

    it('should not throw if the session was never initialized', async () => {
      // conversationFile is null when not initialized
      await expect(
        chatRecordingService.deleteCurrentSessionAsync(),
      ).resolves.not.toThrow();
    });

    it('should not throw if session file does not exist on disk', async () => {
      // initialize() writes an initial metadata record synchronously, so
      // delete the file manually to simulate the "missing on disk" scenario.
      await chatRecordingService.initialize();
      const conversationFile = chatRecordingService.getConversationFilePath();
      expect(conversationFile).not.toBeNull();
      if (conversationFile && fs.existsSync(conversationFile)) {
        fs.unlinkSync(conversationFile);
      }
      expect(fs.existsSync(conversationFile!)).toBe(false);

      await expect(
        chatRecordingService.deleteCurrentSessionAsync(),
      ).resolves.not.toThrow();
    });
  });

  describe('deleteCurrentSessionIfNotResumableAsync', () => {
    it('should delete a startup-only session', async () => {
      await chatRecordingService.initialize();
      const conversationFile = chatRecordingService.getConversationFilePath();
      expect(conversationFile).not.toBeNull();
      expect(fs.existsSync(conversationFile!)).toBe(true);

      await chatRecordingService.deleteCurrentSessionIfNotResumableAsync();

      expect(fs.existsSync(conversationFile!)).toBe(false);
    });

    it('should delete a command-only session', async () => {
      await chatRecordingService.initialize();
      chatRecordingService.recordMessage({
        type: 'user',
        content: '/resume',
        model: 'm31a-pro',
      });
      const conversationFile = chatRecordingService.getConversationFilePath();
      expect(conversationFile).not.toBeNull();

      await chatRecordingService.deleteCurrentSessionIfNotResumableAsync();

      expect(fs.existsSync(conversationFile!)).toBe(false);
    });

    it('should keep a session with a real user message', async () => {
      await chatRecordingService.initialize();
      chatRecordingService.recordMessage({
        type: 'user',
        content: 'Help me debug this test',
        model: 'm31a-pro',
      });
      const conversationFile = chatRecordingService.getConversationFilePath();
      expect(conversationFile).not.toBeNull();

      await chatRecordingService.deleteCurrentSessionIfNotResumableAsync();

      expect(fs.existsSync(conversationFile!)).toBe(true);
    });

    it('should not delete a resumed session even if messages are empty', async () => {
      const chatsDir = path.join(testTempDir, 'chats');
      fs.mkdirSync(chatsDir, { recursive: true });
      const sessionFile = path.join(chatsDir, 'session-resume-test.jsonl');
      const initialData = {
        sessionId: 'resumed-empty-session',
        projectHash: 'test-project-hash',
        startTime: new Date().toISOString(),
        lastUpdated: new Date().toISOString(),
      };
      fs.writeFileSync(sessionFile, JSON.stringify(initialData) + '\n');

      await chatRecordingService.initialize({
        filePath: sessionFile,
        conversation: {
          sessionId: 'resumed-empty-session',
          projectHash: 'test-project-hash',
          startTime: initialData.startTime,
          lastUpdated: initialData.lastUpdated,
          messages: [],
        },
      });

      expect(chatRecordingService.getIsResumedSession()).toBe(true);

      await chatRecordingService.deleteCurrentSessionIfNotResumableAsync();

      expect(fs.existsSync(sessionFile)).toBe(true);
    });

    it('should wait for async initialization before deciding whether to delete (race condition)', async () => {
      const chatsDir = path.join(testTempDir, 'chats');
      fs.mkdirSync(chatsDir, { recursive: true });
      const sessionFile = path.join(chatsDir, 'session-race-test.jsonl');
      const initialData = {
        sessionId: 'resumed-race-session',
        projectHash: 'test-project-hash',
        startTime: new Date().toISOString(),
        lastUpdated: new Date().toISOString(),
      };
      const msg = {
        id: 'msg-1',
        type: 'user',
        content: 'Hello prior conversation',
        timestamp: new Date().toISOString(),
      };
      fs.writeFileSync(
        sessionFile,
        JSON.stringify(initialData) + '\n' + JSON.stringify(msg) + '\n',
      );

      // Start initialization without awaiting it immediately
      const initPromise = chatRecordingService.initialize({
        filePath: sessionFile,
        conversation: {
          sessionId: 'resumed-race-session',
          projectHash: 'test-project-hash',
          startTime: initialData.startTime,
          lastUpdated: initialData.lastUpdated,
          messages: [msg as MessageRecord],
        },
      });

      // Fire cleanup concurrently (simulates fast exit before init settles)
      await chatRecordingService.deleteCurrentSessionIfNotResumableAsync();
      await initPromise;

      expect(fs.existsSync(sessionFile)).toBe(true);
    });

    it('should not delete session file if the file on disk has resumable content even if in-memory cache is empty', async () => {
      const chatsDir = path.join(testTempDir, 'chats');
      fs.mkdirSync(chatsDir, { recursive: true });
      const sessionFile = path.join(chatsDir, 'session-disk-check.jsonl');
      const initialData = {
        sessionId: 'session-disk-id',
        projectHash: 'test-project-hash',
        startTime: new Date().toISOString(),
        lastUpdated: new Date().toISOString(),
      };
      const msg = {
        id: 'msg-1',
        type: 'user',
        content: 'Preserved content from disk',
        timestamp: new Date().toISOString(),
      };
      fs.writeFileSync(
        sessionFile,
        JSON.stringify(initialData) + '\n' + JSON.stringify(msg) + '\n',
      );

      // Directly configure chatRecordingService to point to this file but with empty cache
      await chatRecordingService.initialize();
      // Overwrite private properties to simulate empty in-memory state on an existing file
      (
        chatRecordingService as unknown as { conversationFile: string }
      ).conversationFile = sessionFile;
      (
        chatRecordingService as unknown as {
          cachedConversation: { messages: MessageRecord[] };
        }
      ).cachedConversation = {
        messages: [],
      };
      (
        chatRecordingService as unknown as { isResumedSession: boolean }
      ).isResumedSession = false;

      await chatRecordingService.deleteCurrentSessionIfNotResumableAsync();

      expect(fs.existsSync(sessionFile)).toBe(true);
    });

    it('should detect and preserve existing session files during same-minute collision', async () => {
      const chatsDir = path.join(testTempDir, 'chats');
      fs.mkdirSync(chatsDir, { recursive: true });

      const timestamp = new Date()
        .toISOString()
        .slice(0, 16)
        .replace(/:/g, '-');
      const collisionSessionId = 'collision-session-uuid';
      const expectedFilename = `${SESSION_FILE_PREFIX}${timestamp}-${collisionSessionId.slice(
        0,
        8,
      )}.jsonl`;
      const collisionFile = path.join(chatsDir, expectedFilename);

      const initialData = {
        sessionId: collisionSessionId,
        projectHash: 'test-project-hash',
        startTime: new Date().toISOString(),
        lastUpdated: new Date().toISOString(),
      };
      const msg = {
        id: 'msg-existing',
        type: 'user',
        content: 'Message created earlier in the same minute',
        timestamp: new Date().toISOString(),
      };
      fs.writeFileSync(
        collisionFile,
        JSON.stringify(initialData) + '\n' + JSON.stringify(msg) + '\n',
      );

      // Configure collisionConfig promptId to match the collision session ID
      const collisionConfig = createTestMockConfig(collisionSessionId);
      chatRecordingService = new ChatRecordingService(collisionConfig);

      // Initialize as a new session (no resumedSessionData)
      await chatRecordingService.initialize();

      expect(chatRecordingService.getConversationFilePath()).not.toBe(
        collisionFile,
      );

      // Calling deleteCurrentSessionIfNotResumableAsync must NOT delete the collided session file
      await chatRecordingService.deleteCurrentSessionIfNotResumableAsync();

      expect(fs.existsSync(collisionFile)).toBe(true);
    });

    it('should handle malformed records with undefined messages without throwing', async () => {
      const chatsDir = path.join(testTempDir, 'chats');
      fs.mkdirSync(chatsDir, { recursive: true });
      const sessionFile = path.join(chatsDir, 'session-malformed.jsonl');
      // Write metadata only without messages array
      fs.writeFileSync(
        sessionFile,
        JSON.stringify({
          sessionId: 'malformed-session',
          projectHash: 'test-project-hash',
          startTime: new Date().toISOString(),
          lastUpdated: new Date().toISOString(),
        }) + '\n',
      );

      (
        chatRecordingService as unknown as {
          conversationFile: string;
          cachedConversation: { messages?: MessageRecord[] };
          isResumedSession: boolean;
        }
      ).conversationFile = sessionFile;
      (
        chatRecordingService as unknown as {
          cachedConversation: { messages?: MessageRecord[] };
        }
      ).cachedConversation = {};
      (
        chatRecordingService as unknown as { isResumedSession: boolean }
      ).isResumedSession = false;

      await expect(
        chatRecordingService.deleteCurrentSessionIfNotResumableAsync(),
      ).resolves.not.toThrow();
    });
  });

  describe('recordDirectories', () => {
    beforeEach(async () => {
      await chatRecordingService.initialize();
    });

    it('should save directories to the conversation', async () => {
      chatRecordingService.recordMessage({
        type: 'user',
        content: 'ping',
        model: 'm',
      });
      chatRecordingService.recordDirectories([
        '/path/to/dir1',
        '/path/to/dir2',
      ]);

      const sessionFile = chatRecordingService.getConversationFilePath()!;
      const conversation = (await loadConversationRecord(
        sessionFile,
      )) as ConversationRecord;
      expect(conversation.directories).toEqual([
        '/path/to/dir1',
        '/path/to/dir2',
      ]);
    });

    it('should overwrite existing directories', async () => {
      chatRecordingService.recordMessage({
        type: 'user',
        content: 'ping',
        model: 'm',
      });
      chatRecordingService.recordDirectories(['/old/dir']);
      chatRecordingService.recordDirectories(['/new/dir1', '/new/dir2']);

      const sessionFile = chatRecordingService.getConversationFilePath()!;
      const conversation = (await loadConversationRecord(
        sessionFile,
      )) as ConversationRecord;
      expect(conversation.directories).toEqual(['/new/dir1', '/new/dir2']);
    });
  });

  describe('rewindTo', () => {
    it('should rewind the conversation to a specific message ID', async () => {
      await chatRecordingService.initialize();
      // Record some messages
      chatRecordingService.recordMessage({
        type: 'user',
        content: 'msg1',
        model: 'm',
      });
      chatRecordingService.recordMessage({
        type: 'm31a',
        content: 'msg2',
        model: 'm',
      });
      chatRecordingService.recordMessage({
        type: 'user',
        content: 'msg3',
        model: 'm',
      });

      const sessionFile = chatRecordingService.getConversationFilePath()!;
      let conversation = (await loadConversationRecord(
        sessionFile,
      )) as ConversationRecord;
      const secondMsgId = conversation.messages[1].id;

      const result = chatRecordingService.rewindTo(secondMsgId);

      expect(result).not.toBeNull();
      expect(result!.messages).toHaveLength(1);
      expect(result!.messages[0].content).toBe('msg1');

      conversation = (await loadConversationRecord(
        sessionFile,
      )) as ConversationRecord;
      expect(conversation.messages).toHaveLength(1);
    });

    it('should return the original conversation if the message ID is not found', async () => {
      await chatRecordingService.initialize();
      chatRecordingService.recordMessage({
        type: 'user',
        content: 'msg1',
        model: 'm',
      });

      const result = chatRecordingService.rewindTo('non-existent');

      expect(result).not.toBeNull();
      expect(result!.messages).toHaveLength(1);
    });
  });

  describe('ENOSPC (disk full) graceful degradation - issue #16266', () => {
    it('should disable recording and not throw when ENOSPC occurs during initialize', async () => {
      const enospcError = new Error('ENOSPC: no space left on device');
      (enospcError as NodeJS.ErrnoException).code = 'ENOSPC';

      const mkdirSyncSpy = vi.mocked(fs.mkdirSync).mockImplementation(() => {
        throw enospcError;
      });

      // Should not throw
      await expect(chatRecordingService.initialize()).resolves.not.toThrow();

      // Recording should be disabled (conversationFile set to null)
      expect(chatRecordingService.getConversationFilePath()).toBeNull();
      mkdirSyncSpy.mockRestore();
    });

    it('should disable recording and not throw when ENOSPC occurs during writeConversation', async () => {
      await chatRecordingService.initialize();

      const enospcError = new Error('ENOSPC: no space left on device');
      (enospcError as NodeJS.ErrnoException).code = 'ENOSPC';

      vi.mocked(fs.appendFileSync).mockImplementation(() => {
        throw enospcError;
      });

      // Should not throw when recording a message
      expect(() =>
        chatRecordingService.recordMessage({
          type: 'user',
          content: 'Hello',
          model: 'm31a-pro',
        }),
      ).not.toThrow();

      // Recording should be disabled (conversationFile set to null)
      expect(chatRecordingService.getConversationFilePath()).toBeNull();
    });

    it('should skip recording operations when recording is disabled', async () => {
      await chatRecordingService.initialize();

      const enospcError = new Error('ENOSPC: no space left on device');
      (enospcError as NodeJS.ErrnoException).code = 'ENOSPC';

      const appendFileSyncSpy = vi
        .mocked(fs.appendFileSync)
        .mockImplementationOnce(() => {
          throw enospcError;
        });

      chatRecordingService.recordMessage({
        type: 'user',
        content: 'First message',
        model: 'm31a-pro',
      });

      // Reset mock to track subsequent calls
      appendFileSyncSpy.mockClear();

      // Subsequent calls should be no-ops (not call writeFileSync)
      chatRecordingService.recordMessage({
        type: 'user',
        content: 'Second message',
        model: 'm31a-pro',
      });

      chatRecordingService.recordThought({
        subject: 'Test',
        description: 'Test thought',
      });

      chatRecordingService.saveSummary('Test summary');

      // writeFileSync should not have been called for any of these
      expect(appendFileSyncSpy).not.toHaveBeenCalled();
    });

    it('should return null from getConversation when recording is disabled', async () => {
      await chatRecordingService.initialize();

      const enospcError = new Error('ENOSPC: no space left on device');
      (enospcError as NodeJS.ErrnoException).code = 'ENOSPC';

      vi.mocked(fs.appendFileSync).mockImplementation(() => {
        throw enospcError;
      });

      // Trigger ENOSPC
      chatRecordingService.recordMessage({
        type: 'user',
        content: 'Hello',
        model: 'm31a-pro',
      });

      // getConversation should return null when disabled
      expect(chatRecordingService.getConversation()).toBeNull();
      expect(chatRecordingService.getConversationFilePath()).toBeNull();
    });

    it('should still throw for non-ENOSPC errors', async () => {
      await chatRecordingService.initialize();

      const otherError = new Error('Permission denied');
      (otherError as NodeJS.ErrnoException).code = 'EACCES';

      vi.mocked(fs.appendFileSync).mockImplementation(() => {
        throw otherError;
      });

      // Should throw for non-ENOSPC errors
      expect(() =>
        chatRecordingService.recordMessage({
          type: 'user',
          content: 'Hello',
          model: 'm31a-pro',
        }),
      ).toThrow('Permission denied');

      // Recording should NOT be disabled for non-ENOSPC errors (file path still exists)
      expect(chatRecordingService.getConversationFilePath()).not.toBeNull();
    });
  });

  describe('updateMessagesFromHistory', () => {
    beforeEach(async () => {
      await chatRecordingService.initialize();
    });

    it('archives original content when compaction rewrites a message without changing its ID', async () => {
      const messageId = chatRecordingService.recordMessage({
        type: 'user',
        content: [{ text: 'The original detailed requirement.' }],
        model: 'm31a-pro',
      });

      chatRecordingService.updateMessagesFromHistory(
        [
          {
            id: messageId,
            content: {
              role: 'user',
              parts: [{ text: 'The first summary.' }],
            },
          },
        ],
        { preserveCanonicalHistory: true },
      );
      chatRecordingService.updateMessagesFromHistory(
        [
          {
            id: messageId,
            content: {
              role: 'user',
              parts: [{ text: 'The second summary.' }],
            },
          },
        ],
        { preserveCanonicalHistory: true },
      );

      const sessionFile = chatRecordingService.getConversationFilePath()!;
      const conversation = (await loadConversationRecord(
        sessionFile,
      )) as ConversationRecord;
      expect(
        conversation.messages.find((message) => message.id === messageId)
          ?.content,
      ).toEqual([{ text: 'The second summary.' }]);
      expect(
        conversation.archivedMessages
          ?.filter((message) => message.id === messageId)
          .map((message) => message.content),
      ).toEqual([
        [{ text: 'The original detailed requirement.' }],
        [{ text: 'The first summary.' }],
      ]);
      expect(conversation.contextArchives).toHaveLength(2);
      expect(
        conversation.contextArchives?.every(
          (archive) =>
            archive.sourceMessageIds.includes(messageId) &&
            archive.replacementMessageIds.includes(messageId),
        ),
      ).toBe(true);
    });

    it('archives removed source messages before a compaction rewrite', async () => {
      const originalUserId = chatRecordingService.recordMessage({
        type: 'user',
        content: [{ text: 'Do not change the public API.' }],
        model: 'm31a-pro',
      });
      const originalAssistantId = chatRecordingService.recordMessage({
        type: 'm31a',
        content: [{ text: 'The public API currently exports createClient.' }],
        model: 'm31a-pro',
      });

      chatRecordingService.updateMessagesFromHistory(
        [
          {
            id: 'compacted-summary',
            content: {
              role: 'user',
              parts: [
                {
                  text: 'The user requires the public API to remain unchanged.',
                },
              ],
            },
          },
        ],
        { preserveCanonicalHistory: true },
      );

      const sessionFile = chatRecordingService.getConversationFilePath()!;
      const conversation = (await loadConversationRecord(
        sessionFile,
      )) as ConversationRecord;
      const metadataOnly = await loadConversationRecord(sessionFile, {
        metadataOnly: true,
      });

      expect(metadataOnly?.archivedMessages).toEqual([]);
      expect(metadataOnly?.contextArchives?.[0].messages).toEqual([]);
      expect(conversation.messages.map((message) => message.id)).toContain(
        'compacted-summary',
      );
      expect(conversation.messages.map((message) => message.id)).not.toContain(
        originalUserId,
      );
      expect(
        conversation.archivedMessages?.map((message) => message.id),
      ).toEqual([originalUserId, originalAssistantId]);
      expect(conversation.archivedMessages?.[0].content).toEqual([
        { text: 'Do not change the public API.' },
      ]);
      expect(conversation.contextArchives?.[0]).toMatchObject({
        reason: 'history-compaction',
        sourceMessageIds: [originalUserId, originalAssistantId],
        replacementMessageIds: ['compacted-summary'],
      });
    });

    it('should update tool results from API history (masking sync)', async () => {
      // 1. Record an initial message and tool call
      const modelMsgId = chatRecordingService.recordMessage({
        type: 'm31a',
        content: 'I will list the files.',
        model: 'm31a-pro',
      });

      const callId = 'tool-call-123';
      const originalResult = [{ text: 'a'.repeat(1000) }];
      chatRecordingService.recordToolCalls('m31a-pro', [
        {
          id: callId,
          name: 'list_files',
          args: { path: '.' },
          result: originalResult,
          status: CoreToolCallStatus.Success,
          timestamp: new Date().toISOString(),
        },
      ]);

      // 2. Prepare mock history with masked content
      const maskedSnippet =
        '<tool_output_masked>short preview</tool_output_masked>';
      const history: HistoryTurn[] = [
        {
          id: modelMsgId,
          content: {
            role: 'model',
            parts: [
              { functionCall: { name: 'list_files', args: { path: '.' } } },
            ],
          },
        },
        {
          id: 'user-id',
          content: {
            role: 'user',
            parts: [
              {
                functionResponse: {
                  name: 'list_files',
                  id: callId,
                  response: { output: maskedSnippet },
                },
              },
            ],
          },
        },
      ];

      // 3. Trigger sync
      chatRecordingService.updateMessagesFromHistory(history);

      // 4. Verify disk content
      const sessionFile = chatRecordingService.getConversationFilePath()!;
      const conversation = (await loadConversationRecord(
        sessionFile,
      )) as ConversationRecord;

      const m31aMsg = conversation.messages[0];
      if (m31aMsg.type !== 'm31a') throw new Error('Expected m31a message');
      expect(m31aMsg.toolCalls).toBeDefined();
      expect(m31aMsg.toolCalls![0].id).toBe(callId);
      // The implementation stringifies the response object
      const result = m31aMsg.toolCalls![0].result;
      if (!Array.isArray(result)) throw new Error('Expected array result');
      const firstPart = result[0] as Part;
      expect(firstPart.functionResponse).toBeDefined();
      expect(firstPart.functionResponse!.id).toBe(callId);
      expect(firstPart.functionResponse!.response).toEqual({
        output: maskedSnippet,
      });
    });

    it('should preserve multi-modal sibling parts during sync', async () => {
      await chatRecordingService.initialize();
      const modelMsgId = chatRecordingService.recordMessage({
        type: 'm31a',
        content: '',
        model: 'm31a-pro',
      });

      const callId = 'multi-modal-call';
      const originalResult: Part[] = [
        {
          functionResponse: {
            id: callId,
            name: 'read_file',
            response: { content: '...' },
          },
        },
        { inlineData: { mimeType: 'image/png', data: 'base64...' } },
      ];

      chatRecordingService.recordToolCalls('m31a-pro', [
        {
          id: callId,
          name: 'read_file',
          args: { path: 'image.png' },
          result: originalResult,
          status: CoreToolCallStatus.Success,
          timestamp: new Date().toISOString(),
        },
      ]);

      const maskedSnippet = '<masked>';
      const history: HistoryTurn[] = [
        {
          id: modelMsgId,
          content: { role: 'model', parts: [] },
        },
        {
          id: 'user-id',
          content: {
            role: 'user',
            parts: [
              {
                functionResponse: {
                  name: 'read_file',
                  id: callId,
                  response: { output: maskedSnippet },
                },
              },
              { inlineData: { mimeType: 'image/png', data: 'base64...' } },
            ],
          },
        },
      ];

      chatRecordingService.updateMessagesFromHistory(history);

      const sessionFile = chatRecordingService.getConversationFilePath()!;
      const conversation = (await loadConversationRecord(
        sessionFile,
      )) as ConversationRecord;

      const lastMsg = conversation.messages[0] as MessageRecord & {
        type: 'm31a';
      };
      const result = lastMsg.toolCalls![0].result as Part[];
      expect(result).toHaveLength(2);
      expect(result[0].functionResponse!.response).toEqual({
        output: maskedSnippet,
      });
      expect(result[1].inlineData).toBeDefined();
      expect(result[1].inlineData!.mimeType).toBe('image/png');
    });

    it('should handle parts appearing BEFORE the functionResponse in a content block', async () => {
      await chatRecordingService.initialize();
      const modelMsgId = chatRecordingService.recordMessage({
        type: 'm31a',
        content: '',
        model: 'm31a-pro',
      });

      const callId = 'prefix-part-call';

      chatRecordingService.recordToolCalls('m31a-pro', [
        {
          id: callId,
          name: 'read_file',
          args: { path: 'test.txt' },
          result: [],
          status: CoreToolCallStatus.Success,
          timestamp: new Date().toISOString(),
        },
      ]);

      const history: HistoryTurn[] = [
        {
          id: modelMsgId,
          content: { role: 'model', parts: [] },
        },
        {
          id: 'user-id',
          content: {
            role: 'user',
            parts: [
              { text: 'Prefix metadata or text' },
              {
                functionResponse: {
                  name: 'read_file',
                  id: callId,
                  response: { output: 'file content' },
                },
              },
            ],
          },
        },
      ];

      chatRecordingService.updateMessagesFromHistory(history);

      const sessionFile = chatRecordingService.getConversationFilePath()!;
      const conversation = (await loadConversationRecord(
        sessionFile,
      )) as ConversationRecord;

      const lastMsg = conversation.messages[0] as MessageRecord & {
        type: 'm31a';
      };
      const result = lastMsg.toolCalls![0].result as Part[];
      expect(result).toHaveLength(2);
      expect(result[0].text).toBe('Prefix metadata or text');
      expect(result[1].functionResponse!.id).toBe(callId);
    });

    it('should not write to disk when no tool calls match', async () => {
      chatRecordingService.recordMessage({
        type: 'm31a',
        content: 'Response with no tool calls',
        model: 'm31a-pro',
      });

      const appendFileSyncSpy = vi.mocked(fs.appendFileSync);
      appendFileSyncSpy.mockClear();

      // History with a tool call ID that doesn't exist in the conversation
      const history: HistoryTurn[] = [
        {
          id: 'user-id',
          content: {
            role: 'user',
            parts: [
              {
                functionResponse: {
                  name: 'read_file',
                  id: 'nonexistent-call-id',
                  response: { output: 'some content' },
                },
              },
            ],
          },
        },
      ];

      chatRecordingService.updateMessagesFromHistory(history);

      // In the new 'Strong Owner' architecture, updateMessagesFromHistory ensures that
      // all turns in history (including new/synthetic ones) are recorded.
      // Since 'user-id' was not in the original conversation, it is added.
      expect(appendFileSyncSpy).toHaveBeenCalled();
    });
  });

  describe('ENOENT (missing directory) handling', () => {
    it('should ensure directory exists before writing conversation file', async () => {
      await chatRecordingService.initialize();

      const mkdirSyncSpy = vi.mocked(fs.mkdirSync);
      const appendFileSyncSpy = vi.mocked(fs.appendFileSync);

      chatRecordingService.recordMessage({
        type: 'user',
        content: 'Hello after dir cleanup',
        model: 'm31a-pro',
      });

      // mkdirSync should be called with the parent directory and recursive option
      const conversationFile = chatRecordingService.getConversationFilePath()!;
      expect(mkdirSyncSpy).toHaveBeenCalledWith(
        path.dirname(conversationFile),
        { recursive: true },
      );

      // mkdirSync should be called before writeFileSync
      const mkdirCallOrder = mkdirSyncSpy.mock.invocationCallOrder;
      const writeCallOrder = appendFileSyncSpy.mock.invocationCallOrder;
      const lastMkdir = mkdirCallOrder[mkdirCallOrder.length - 1];
      const lastWrite = writeCallOrder[writeCallOrder.length - 1];
      expect(lastMkdir).toBeLessThan(lastWrite);

      mkdirSyncSpy.mockRestore();
    });
  });

  describe('recordSyntheticMessage and history sync', () => {
    it('should correctly record synthetic messages with durable IDs', async () => {
      await chatRecordingService.initialize(undefined, 'main');
      const parts = [{ text: 'Synthetic Turn' }];

      // Implicit ID generation
      const id1 = chatRecordingService.recordSyntheticMessage('user', parts);
      expect(id1).toBeDefined();
      expect(id1).toMatch(/test-uuid-/);

      // Explicit ID registration (e.g. from context processor)
      const customId = 'stable-hash-123';
      const id2 = chatRecordingService.recordSyntheticMessage(
        'm31a',
        parts,
        customId,
      );
      expect(id2).toBe(customId);

      const record = await loadConversationRecord(
        chatRecordingService.getConversationFilePath()!,
      );
      expect(record!.messages).toHaveLength(2);
      expect(record!.messages[0].id).toBe(id1);
      expect(record!.messages[0].type).toBe('user');
      expect(record!.messages[1].id).toBe(customId);
      expect(record!.messages[1].type).toBe('m31a');
    });

    it('should synchronize history turns and maintain their durable identity', async () => {
      await chatRecordingService.initialize(undefined, 'main');
      const history: HistoryTurn[] = [
        { id: 'h1', content: { role: 'user', parts: [{ text: 'msg1' }] } },
        { id: 'h2', content: { role: 'model', parts: [{ text: 'msg2' }] } },
      ];

      chatRecordingService.updateMessagesFromHistory(history);

      const record = await loadConversationRecord(
        chatRecordingService.getConversationFilePath()!,
      );
      expect(record!.messages).toHaveLength(2);
      expect(record!.messages[0].id).toBe('h1');
      expect(record!.messages[1].id).toBe('h2');

      // Update with a summary
      const summaryId = 'summary-123';
      const updatedHistory: HistoryTurn[] = [
        {
          id: summaryId,
          content: { role: 'user', parts: [{ text: 'summary' }] },
        },
        ...history.slice(1),
      ];

      chatRecordingService.updateMessagesFromHistory(updatedHistory);
      const record2 = await loadConversationRecord(
        chatRecordingService.getConversationFilePath()!,
      );
      expect(record2!.messages).toHaveLength(2);
      expect(record2!.messages[0].id).toBe(summaryId);
      expect(record2!.messages[1].id).toBe('h2');
    });
  });

  describe('append-only delta patching and memory bounding', () => {
    it('should append atomic delta patches instead of $set: { messages } when updating tool results or turns', async () => {
      await chatRecordingService.initialize();

      const userMsgId = chatRecordingService.recordMessage({
        type: 'user',
        content: 'Run tool',
        model: 'm31a-pro',
      });
      const modelMsgId = chatRecordingService.recordMessage({
        type: 'm31a',
        content: 'Running tool...',
        model: 'm31a-pro',
      });

      const callId = 'tool-call-delta-1';
      chatRecordingService.recordToolCalls('m31a-pro', [
        {
          id: callId,
          name: 'read_file',
          args: { path: 'large.txt' },
          result: [{ text: 'x'.repeat(10000) }],
          status: CoreToolCallStatus.Success,
          timestamp: new Date().toISOString(),
        },
      ]);

      const maskedOutput = '<tool_output_masked>masked</tool_output_masked>';
      const history: HistoryTurn[] = [
        {
          id: userMsgId,
          content: { role: 'user', parts: [{ text: 'Run tool' }] },
        },
        {
          id: modelMsgId,
          content: {
            role: 'model',
            parts: [
              {
                functionCall: {
                  id: callId,
                  name: 'read_file',
                  args: { path: 'large.txt' },
                },
              },
            ],
          },
        },
        {
          id: 'tool-resp-turn-1',
          content: {
            role: 'user',
            parts: [
              {
                functionResponse: {
                  id: callId,
                  name: 'read_file',
                  response: { output: maskedOutput },
                },
              },
            ],
          },
        },
      ];

      chatRecordingService.updateMessagesFromHistory(history);

      const sessionFile = chatRecordingService.getConversationFilePath()!;
      const rawLines = fs
        .readFileSync(sessionFile, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));

      // Verify NO line contains { $set: { messages: [...] } }
      for (const record of rawLines) {
        if (record && typeof record === 'object' && '$set' in record) {
          expect(record.$set).not.toHaveProperty('messages');
        }
      }

      const loaded = await loadConversationRecord(sessionFile);
      expect(loaded).not.toBeNull();
      const loadedM31a = loaded!.messages.find((m) => m.id === modelMsgId);
      expect(loadedM31a?.type).toBe('m31a');
      if (loadedM31a?.type === 'm31a') {
        expect(loadedM31a.toolCalls?.[0].result).toEqual([
          {
            functionResponse: {
              id: callId,
              name: 'read_file',
              response: { output: maskedOutput },
            },
          },
        ]);
      }
    });

    it('should scale file size linearly O(n) and bound in-memory cached messages over 100+ turns with large tool outputs', async () => {
      await chatRecordingService.initialize();

      const totalTurns = 100;
      const payloadSize = 50 * 1024; // 50 KB per turn
      const largePayload = 'A'.repeat(payloadSize);
      const history: HistoryTurn[] = [];
      let firstTurnUserMsgId = '';

      for (let i = 0; i < totalTurns; i++) {
        const userId = chatRecordingService.recordMessage({
          type: 'user',
          content: `User prompt ${i}`,
          model: 'm31a-pro',
        });
        if (i === 0) {
          firstTurnUserMsgId = userId;
        }
        const modelId = chatRecordingService.recordMessage({
          type: 'm31a',
          content: `Model response ${i}`,
          model: 'm31a-pro',
        });
        const callId = `call-${i}`;
        const toolResultParts: Part[] = [
          {
            functionResponse: {
              id: callId,
              name: 'read_file',
              response: { output: largePayload },
            },
          },
        ];
        chatRecordingService.recordToolCalls('m31a-pro', [
          {
            id: callId,
            name: 'read_file',
            args: { index: i },
            result: toolResultParts,
            status: CoreToolCallStatus.Success,
            timestamp: new Date().toISOString(),
          },
        ]);

        history.push(
          {
            id: userId,
            content: { role: 'user', parts: [{ text: `User prompt ${i}` }] },
          },
          {
            id: modelId,
            content: {
              role: 'model',
              parts: [{ text: `Model response ${i}` }],
            },
          },
        );

        // Sync every turn as M31aChat does
        chatRecordingService.updateMessagesFromHistory(history);
      }

      // 1. In-memory cache must be bounded to MAX_HISTORY_MESSAGES
      // @ts-expect-error accessing private cachedConversation for memory bound verification
      const inMemoryMessages = chatRecordingService.cachedConversation.messages;
      expect(inMemoryMessages.length).toBeLessThanOrEqual(MAX_HISTORY_MESSAGES);

      // 2. Disk file size must scale linearly O(n), not quadratically O(n^2).
      // 100 turns * ~50KB = ~5MB linear vs ~250MB+ quadratic.
      const sessionFile = chatRecordingService.getConversationFilePath()!;
      const stats = fs.statSync(sessionFile);
      const maxLinearBytes = totalTurns * payloadSize * 3; // generous 3x linear bound (~15MB)
      expect(stats.size).toBeLessThan(maxLinearBytes);

      // 3. Full conversation reconstruction via loadConversationRecord and getConversation()
      const loaded = await loadConversationRecord(sessionFile);
      expect(loaded!.messages).toHaveLength(totalTurns * 2);

      const fullConv = chatRecordingService.getConversation();
      expect(fullConv!.messages).toHaveLength(totalTurns * 2);

      // 4. Rewind to the very first message (which was evicted from the in-memory window)
      const rewound = chatRecordingService.rewindTo(firstTurnUserMsgId);
      expect(rewound!.messages).toHaveLength(0);
    });

    it('should patch tool results for messages evicted from the in-memory window and reconstruct accurately on resume', async () => {
      await chatRecordingService.initialize();

      const totalTurns = 35; // 70 messages (> MAX_HISTORY_MESSAGES = 50)
      const history: HistoryTurn[] = [];
      let firstModelMsgId = '';
      const firstCallId = 'evicted-call-0';

      for (let i = 0; i < totalTurns; i++) {
        const userParts: Part[] = [{ text: `User turn ${i}` }];
        const userId = chatRecordingService.recordMessage({
          type: 'user',
          content: userParts,
          model: 'm31a-pro',
        });

        const modelParts: Part[] = [{ text: `Model turn ${i}` }];
        const modelId = chatRecordingService.recordMessage({
          type: 'm31a',
          content: modelParts,
          model: 'm31a-pro',
        });

        if (i === 0) {
          firstModelMsgId = modelId;
          chatRecordingService.recordToolCalls('m31a-pro', [
            {
              id: firstCallId,
              name: 'run_shell_command',
              args: { command: 'ls' },
              result: [{ text: 'unmasked-initial-output' }],
              status: CoreToolCallStatus.Success,
              timestamp: new Date().toISOString(),
            },
          ]);
        }

        history.push(
          { id: userId, content: { role: 'user', parts: userParts } },
          { id: modelId, content: { role: 'model', parts: modelParts } },
        );
      }

      chatRecordingService.updateMessagesFromHistory(history);

      // Verify firstModelMsgId was evicted from the in-memory window
      // @ts-expect-error accessing private cachedConversation
      const cachedIds = chatRecordingService.cachedConversation.messages.map(
        (m: MessageRecord) => m.id,
      );
      expect(cachedIds).not.toContain(firstModelMsgId);

      // Now mask the tool result of the evicted first turn
      const maskedParts: Part[] = [
        {
          functionResponse: {
            id: firstCallId,
            name: 'run_shell_command',
            response: {
              output: '<tool_output_masked>evicted</tool_output_masked>',
            },
          },
        },
      ];
      history.push({
        id: 'tool-mask-turn',
        content: { role: 'user', parts: maskedParts },
      });

      chatRecordingService.updateMessagesFromHistory(history);

      const sessionFile = chatRecordingService.getConversationFilePath()!;
      const loaded = await loadConversationRecord(sessionFile);
      expect(loaded).not.toBeNull();
      const firstModelMsg = loaded!.messages.find(
        (m) => m.id === firstModelMsgId,
      );
      expect(firstModelMsg?.type).toBe('m31a');
      if (firstModelMsg?.type === 'm31a') {
        expect(firstModelMsg.toolCalls?.[0].result).toEqual(maskedParts);
      }

      // Resume a new ChatRecordingService instance from this session file
      const resumedService = new ChatRecordingService(mockConfig);
      await resumedService.initialize({
        filePath: sessionFile,
        conversation: loaded!,
      });

      // Resumed service should also bound its in-memory messages to MAX_HISTORY_MESSAGES
      // @ts-expect-error accessing private cachedConversation
      const resumedInMemory = resumedService.cachedConversation.messages;
      expect(resumedInMemory.length).toBeLessThanOrEqual(MAX_HISTORY_MESSAGES);
      expect(resumedService.getConversation()?.messages.length).toBe(
        totalTurns * 2 + 1,
      );

      // Rewind to a mid-history message that was evicted from memory
      const targetMsgId = history[10].id;
      const rewound = resumedService.rewindTo(targetMsgId);
      expect(rewound?.messages).toHaveLength(10);
      expect(rewound?.messages[9].id).toBe(history[9].id);
    });

    it('should support legacy $set: { messages } checkpoints alongside new $patch and $rewindTo records in loadConversationRecord', async () => {
      const chatsDir = path.join(testTempDir, 'chats');
      fs.mkdirSync(chatsDir, { recursive: true });
      const sessionFile = path.join(chatsDir, 'mixed-format.jsonl');

      const lines = [
        JSON.stringify({
          sessionId: 'mixed-session',
          projectHash: 'test-project-hash',
          startTime: '2026-01-01T00:00:00.000Z',
          lastUpdated: '2026-01-01T00:00:00.000Z',
        }),
        // Legacy $set: { messages } checkpoint
        JSON.stringify({
          $set: {
            messages: [
              {
                id: 'm1',
                type: 'user',
                timestamp: '2026-01-01T00:01:00.000Z',
                content: 'First user prompt',
              },
              {
                id: 'm2',
                type: 'm31a',
                timestamp: '2026-01-01T00:02:00.000Z',
                content: 'Initial model response',
                toolCalls: [
                  {
                    id: 'tc-1',
                    name: 'read_file',
                    args: {},
                    result: 'raw-output',
                    status: CoreToolCallStatus.Success,
                    timestamp: '2026-01-01T00:02:00.000Z',
                  },
                ],
              },
            ],
          },
        }),
        // Incremental message append
        JSON.stringify({
          id: 'm3',
          type: 'user',
          timestamp: '2026-01-01T00:03:00.000Z',
          content: 'Second user prompt',
        }),
        // Delta $patch updating m2's content and toolCall result
        JSON.stringify({
          $patch: {
            updates: [
              {
                id: 'm2',
                content: [{ text: 'Updated model response' }],
                toolCalls: [
                  { id: 'tc-1', result: [{ text: 'masked-output' }] },
                ],
              },
            ],
          },
        }),
      ];

      fs.writeFileSync(sessionFile, lines.join('\n') + '\n');

      const fullLoaded = await loadConversationRecord(sessionFile);
      expect(fullLoaded).not.toBeNull();
      expect(fullLoaded!.messages).toHaveLength(3);
      expect(fullLoaded!.messages[1].content).toEqual([
        { text: 'Updated model response' },
      ]);
      if (fullLoaded!.messages[1].type === 'm31a') {
        expect(fullLoaded!.messages[1].toolCalls?.[0].result).toEqual([
          { text: 'masked-output' },
        ]);
      }

      const metaLoaded = await loadConversationRecord(sessionFile, {
        metadataOnly: true,
      });
      expect(metaLoaded).not.toBeNull();
      expect(metaLoaded!.messageCount).toBe(3);
      expect(metaLoaded!.userMessageCount).toBe(2);
      expect(metaLoaded!.firstUserMessage).toBe('First user prompt');
      expect(metaLoaded!.hasResumableContent).toBe(true);
    });

    it('should reload previously evicted messages into the active trailing window when turns are removed in updateMessagesFromHistory', async () => {
      await chatRecordingService.initialize();

      const totalMessages = MAX_HISTORY_MESSAGES + 20; // 70 messages (first 20 evicted)
      const history: HistoryTurn[] = [];

      for (let i = 0; i < totalMessages; i++) {
        const isUser = i % 2 === 0;
        const text = `Message ${i}`;
        const id = chatRecordingService.recordMessage({
          type: isUser ? 'user' : 'm31a',
          content: text,
          model: 'm31a-pro',
        });
        history.push({
          id,
          content: { role: isUser ? 'user' : 'model', parts: [{ text }] },
        });
      }

      chatRecordingService.updateMessagesFromHistory(history);

      // First 20 messages (indices 0..19) are evicted from the in-memory window
      // @ts-expect-error accessing private cachedConversation
      const beforeRollback = chatRecordingService.cachedConversation.messages;
      expect(beforeRollback).toHaveLength(MAX_HISTORY_MESSAGES);
      expect(beforeRollback[0].id).toBe(history[20].id);

      // Roll back the last 30 messages, leaving 40 messages (indices 0..39)
      const truncatedHistory = history.slice(0, 40);
      chatRecordingService.updateMessagesFromHistory(truncatedHistory);

      // Previously evicted messages 0..19 must now be reloaded into cachedConversation.messages
      // @ts-expect-error accessing private cachedConversation
      const afterRollback = chatRecordingService.cachedConversation.messages;
      expect(afterRollback).toHaveLength(40);
      expect(afterRollback[0].id).toBe(history[0].id);
      expect(afterRollback[39].id).toBe(history[39].id);
    });

    it('should detect in-place mutations to Part objects and modifications at index >= 1 in updateMessagesFromHistory', async () => {
      await chatRecordingService.initialize();

      const parts: Part[] = [
        { text: 'Initial first part' },
        { text: 'Part 2' },
      ];
      const msgId = chatRecordingService.recordMessage({
        type: 'user',
        content: parts,
        model: 'm31a-pro',
      });

      const history: HistoryTurn[] = [
        {
          id: msgId,
          content: { role: 'user', parts },
        },
      ];

      // Mutate parts[0].text in place (same array reference, same parts[0] reference)
      parts[0].text = 'Mutated first part in place';
      chatRecordingService.updateMessagesFromHistory(history);

      const sessionFile = chatRecordingService.getConversationFilePath()!;
      const afterFirstMutation = await loadConversationRecord(sessionFile);
      expect(afterFirstMutation!.messages[0].content).toEqual([
        { text: 'Mutated first part in place' },
        { text: 'Part 2' },
      ]);

      // Modify parts[1] (index >= 1) in place while keeping array and parts[0] unchanged
      const longPrefix = 'A'.repeat(500);
      const longSuffix = 'Z'.repeat(500);
      parts[1] = { text: `${longPrefix}0${longSuffix}` };
      chatRecordingService.updateMessagesFromHistory(history);

      const afterSecondMutation = await loadConversationRecord(sessionFile);
      expect(afterSecondMutation!.messages[0].content).toEqual([
        { text: 'Mutated first part in place' },
        { text: `${longPrefix}0${longSuffix}` },
      ]);

      // Modify a single character in the middle of the >1000-char string (same length, prefix, and suffix)
      parts[1].text = `${longPrefix}1${longSuffix}`;
      chatRecordingService.updateMessagesFromHistory(history);

      const afterMiddleCharMutation = await loadConversationRecord(sessionFile);
      expect(afterMiddleCharMutation!.messages[0].content).toEqual([
        { text: 'Mutated first part in place' },
        { text: `${longPrefix}1${longSuffix}` },
      ]);
    });

    it('should detect single-byte mutations inside >= 4096-char strings using word-chunked digest', async () => {
      await chatRecordingService.initialize();

      const prefix = 'X'.repeat(3000);
      const suffix = 'Y'.repeat(3000);
      const parts: Part[] = [{ text: `${prefix}A${suffix}` }];
      const msgId = chatRecordingService.recordMessage({
        type: 'user',
        content: parts,
        model: 'm31a-pro',
      });

      const history: HistoryTurn[] = [
        { id: msgId, content: { role: 'user', parts } },
      ];

      parts[0].text = `${prefix}B${suffix}`;
      chatRecordingService.updateMessagesFromHistory(history);

      const sessionFile = chatRecordingService.getConversationFilePath()!;
      const loaded = await loadConversationRecord(sessionFile);
      expect(loaded!.messages[0].content).toEqual([
        { text: `${prefix}B${suffix}` },
      ]);
    });

    it('should avoid synchronous readFileSync on compression/pruning when evicted messages exist and target window is cached, and support async getConversationAsync/rewindToAsync', async () => {
      await chatRecordingService.initialize();

      const totalMessages = MAX_HISTORY_MESSAGES + 20;
      const history: HistoryTurn[] = [];

      for (let i = 0; i < totalMessages; i++) {
        const isUser = i % 2 === 0;
        const text = `Turn ${i}`;
        const id = chatRecordingService.recordMessage({
          type: isUser ? 'user' : 'm31a',
          content: text,
          model: 'm31a-pro',
        });
        history.push({
          id,
          content: { role: isUser ? 'user' : 'model', parts: [{ text }] },
        });
      }

      chatRecordingService.updateMessagesFromHistory(history);

      vi.mocked(fs.readFileSync).mockClear();

      // Simulate context compression keeping a new summary turn + the most recent 10 turns
      // (all 10 recent turns are already inside cachedConversation.messages).
      const compressedHistory: HistoryTurn[] = [
        {
          id: 'summary-turn',
          content: { role: 'user', parts: [{ text: 'Summary of old turns' }] },
        },
        {
          id: 'summary-ack',
          content: { role: 'model', parts: [{ text: 'Understood.' }] },
        },
        ...history.slice(-10),
      ];

      chatRecordingService.updateMessagesFromHistory(compressedHistory);
      expect(fs.readFileSync).not.toHaveBeenCalled();

      // Rebuild > MAX_HISTORY_MESSAGES to verify getConversationAsync and rewindToAsync avoid readFileSync
      const expandedHistory = [...compressedHistory];
      for (let i = 0; i < MAX_HISTORY_MESSAGES + 10; i++) {
        const isUser = i % 2 === 0;
        const text = `Post-compression ${i}`;
        const id = chatRecordingService.recordMessage({
          type: isUser ? 'user' : 'm31a',
          content: text,
          model: 'm31a-pro',
        });
        expandedHistory.push({
          id,
          content: { role: isUser ? 'user' : 'model', parts: [{ text }] },
        });
      }
      chatRecordingService.updateMessagesFromHistory(expandedHistory);

      vi.mocked(fs.readFileSync).mockClear();

      const asyncFull = await chatRecordingService.getConversationAsync();
      expect(asyncFull?.messages.length).toBe(expandedHistory.length);
      expect(fs.readFileSync).not.toHaveBeenCalled();

      const rewoundAsync = await chatRecordingService.rewindToAsync(
        expandedHistory[5].id,
      );
      expect(rewoundAsync?.messages).toHaveLength(5);
      expect(fs.readFileSync).not.toHaveBeenCalled();
    });

    it('should update pre-persisted scheduled tool calls in place even when an info message is recorded in between', async () => {
      await chatRecordingService.initialize();

      chatRecordingService.recordMessage({
        type: 'user',
        content: 'Run work.sh',
        model: 'm31a-pro',
      });

      chatRecordingService.recordMessage({
        type: 'm31a',
        content: 'Running bash work.sh',
        model: 'm31a-pro',
      });

      chatRecordingService.recordToolCalls('m31a-pro', [
        {
          id: 'call-1',
          name: 'run_shell_command',
          args: { command: 'bash work.sh' },
          status: CoreToolCallStatus.Scheduled,
          timestamp: '2026-11-09T03:57:28.250Z',
          result: null,
        },
      ]);

      // Record an intermediate info message while the tool is running
      chatRecordingService.recordMessage({
        type: 'info',
        content: 'Cancelling...',
        model: 'm31a-pro',
      });

      // Now update the tool call to Cancelled
      chatRecordingService.recordToolCalls('m31a-pro', [
        {
          id: 'call-1',
          name: 'run_shell_command',
          args: { command: 'bash work.sh' },
          status: CoreToolCallStatus.Cancelled,
          timestamp: '2026-11-09T03:57:29.383Z',
          result: [
            {
              functionResponse: {
                id: 'call-1',
                name: 'run_shell_command',
                response: { error: '[Operation Cancelled]' },
              },
            },
          ],
        },
      ]);

      const sessionFile = chatRecordingService.getConversationFilePath()!;
      const loaded = await loadConversationRecord(sessionFile);
      const m31aMessages = loaded!.messages.filter((m) => m.type === 'm31a');
      expect(m31aMessages).toHaveLength(1);
      expect(
        m31aMessages[0].type === 'm31a' && m31aMessages[0].toolCalls,
      ).toEqual([
        expect.objectContaining({
          id: 'call-1',
          name: 'run_shell_command',
          status: CoreToolCallStatus.Cancelled,
        }),
      ]);
    });
  });

  it('preserves History V2 metadata and events when migrating a legacy JSON session', async () => {
    const chatsDir = path.join(testTempDir, 'chats');
    await fs.promises.mkdir(chatsDir, { recursive: true });
    const filePath = path.join(chatsDir, 'session-20261204-1200-12345678.json');
    const history = {
      pinned: true,
      tags: ['legacy'],
      branch: {
        version: 2 as const,
        conversationId: 'root-session',
        branchId: 'legacy-branch',
        name: 'Legacy branch',
        parentBranchId: 'root-session',
        forkedFromMessageId: 'legacy-prompt',
      },
    };
    const event = {
      version: 2 as const,
      id: 'legacy-event',
      type: 'branch.created' as const,
      conversationId: 'root-session',
      branchId: 'legacy-branch',
      timestamp: '2026-12-04T12:00:00.000Z',
      parentBranchId: 'root-session',
      forkedFromMessageId: 'legacy-prompt',
    };
    const conversation: ConversationRecord = {
      sessionId: 'legacy-branch',
      projectHash: 'test-project-hash',
      startTime: '2026-12-04T12:00:00.000Z',
      lastUpdated: '2026-12-04T12:00:00.000Z',
      messages: [
        {
          id: 'legacy-user',
          type: 'user',
          timestamp: '2026-12-04T12:00:00.000Z',
          content: 'Resume this legacy branch',
        },
      ],
      history,
      historyEvents: [event],
    };
    await fs.promises.writeFile(
      filePath,
      JSON.stringify(conversation, null, 2),
    );
    await chatRecordingService.initialize({ conversation, filePath });

    const migrated = await loadConversationRecord(filePath + 'l');
    expect(migrated?.history).toEqual(history);
    expect(migrated?.historyEvents).toContainEqual(event);
    expect(migrated?.messages).toEqual(conversation.messages);
  });

  it('ignores non-array or invalid historyEvents when migrating a legacy JSON session', async () => {
    const chatsDir = path.join(testTempDir, 'chats');
    await fs.promises.mkdir(chatsDir, { recursive: true });
    const filePath = path.join(chatsDir, 'session-20261204-1201-87654321.json');
    const conversation = {
      sessionId: 'legacy-corrupt-events',
      projectHash: 'test-project-hash',
      startTime: '2026-12-04T12:00:00.000Z',
      lastUpdated: '2026-12-04T12:00:00.000Z',
      messages: [
        {
          id: 'legacy-user',
          type: 'user' as const,
          timestamp: '2026-12-04T12:00:00.000Z',
          content: 'Resume despite bad historyEvents',
        },
      ],
      historyEvents: 'not-an-array',
    };
    await fs.promises.writeFile(
      filePath,
      JSON.stringify(conversation, null, 2),
    );
    await chatRecordingService.initialize({
      conversation: conversation as unknown as ConversationRecord,
      filePath,
    });

    const migrated = await loadConversationRecord(filePath + 'l');
    expect(migrated?.historyEvents).toEqual([]);
    expect(migrated?.messages).toEqual(conversation.messages);
  });

  describe('forkAtAsync', () => {
    it('creates an independent branch and leaves the source transcript unchanged', async () => {
      await chatRecordingService.initialize();

      const firstUserId = chatRecordingService.recordMessage({
        type: 'user',
        content: 'Investigate two approaches',
        model: 'm31a-pro',
      });
      const assistantId = chatRecordingService.recordMessage({
        type: 'm31a',
        content: 'I will compare the approaches.',
        model: 'm31a-pro',
      });
      const forkPromptId = chatRecordingService.recordMessage({
        type: 'user',
        content: 'Try the alternative approach',
        model: 'm31a-pro',
      });

      const sourceFile = chatRecordingService.getConversationFilePath();
      const sourceBefore = await loadConversationRecord(sourceFile!);
      const branch = await chatRecordingService.forkAtAsync(forkPromptId);

      expect(branch).not.toBeNull();
      expect(branch?.filePath).not.toBe(sourceFile);
      expect(
        branch?.conversation.messages.map((message) => message.id),
      ).toEqual([firstUserId, assistantId]);
      expect(branch?.conversation.history?.branch).toEqual(
        expect.objectContaining({
          version: 2,
          conversationId: sourceBefore?.sessionId,
          branchId: branch?.conversation.sessionId,
          parentBranchId: sourceBefore?.sessionId,
          forkedFromMessageId: forkPromptId,
        }),
      );

      const sourceAfter = await loadConversationRecord(sourceFile!);
      const storedBranch = await loadConversationRecord(branch!.filePath);
      expect(sourceAfter?.messages).toEqual(sourceBefore?.messages);
      expect(storedBranch?.messages).toEqual(branch?.conversation.messages);
      expect(storedBranch?.history?.branch).toEqual(
        branch?.conversation.history?.branch,
      );
      expect(sourceAfter?.historyEvents).toContainEqual(
        expect.objectContaining({
          type: 'branch.created',
          branchId: branch?.conversation.sessionId,
          forkedFromMessageId: forkPromptId,
        }),
      );
      expect(storedBranch?.historyEvents).toContainEqual(
        expect.objectContaining({
          type: 'branch.created',
          branchId: branch?.conversation.sessionId,
          forkedFromMessageId: forkPromptId,
        }),
      );
    });

    it('carries the full archive ancestry into a fork after repeated compaction', async () => {
      await chatRecordingService.initialize();

      const originalUserId = chatRecordingService.recordMessage({
        type: 'user',
        content: 'Keep the public API unchanged.',
        model: 'm31a-pro',
      });
      const originalAssistantId = chatRecordingService.recordMessage({
        type: 'm31a',
        content: 'The public API currently exports createClient.',
        model: 'm31a-pro',
      });

      chatRecordingService.updateMessagesFromHistory(
        [
          {
            id: 'summary-generation-one',
            content: {
              role: 'user',
              parts: [{ text: 'The public API must remain unchanged.' }],
            },
          },
        ],
        { preserveCanonicalHistory: true },
      );
      chatRecordingService.updateMessagesFromHistory(
        [
          {
            id: 'summary-generation-two',
            content: {
              role: 'user',
              parts: [{ text: 'Current task: preserve the public API.' }],
            },
          },
        ],
        { preserveCanonicalHistory: true },
      );

      const forkPromptId = chatRecordingService.recordMessage({
        type: 'user',
        content: 'Try an alternative implementation.',
        model: 'm31a-pro',
      });
      const branch = await chatRecordingService.forkAtAsync(forkPromptId);

      expect(
        branch?.conversation.contextArchives?.map((archive) => archive.id),
      ).toHaveLength(2);
      expect(
        branch?.conversation.archivedMessages?.map((message) => message.id),
      ).toEqual([
        originalUserId,
        originalAssistantId,
        'summary-generation-one',
      ]);
      const storedBranch = await loadConversationRecord(branch!.filePath);
      expect(
        storedBranch?.archivedMessages?.map((message) => message.id),
      ).toEqual([
        originalUserId,
        originalAssistantId,
        'summary-generation-one',
      ]);
    });

    it('rejects a fork point that is not present in the current transcript', async () => {
      await chatRecordingService.initialize();
      chatRecordingService.recordMessage({
        type: 'user',
        content: 'A prompt',
        model: 'm31a-pro',
      });

      await expect(
        chatRecordingService.forkAtAsync('missing-message-id'),
      ).rejects.toThrow(
        'The selected message is no longer present in this conversation.',
      );
    });
  });

  describe('incremental assistant-turn persistence', () => {
    async function initializeWithUserPrompt(): Promise<string> {
      await chatRecordingService.initialize();
      return chatRecordingService.recordMessage({
        type: 'user',
        content: 'Please stream a response',
        model: 'm31a-pro',
      });
    }

    function countJournalLinesWith(filePath: string, needle: string): string[] {
      return fs
        .readFileSync(filePath, 'utf8')
        .split('\n')
        .filter((line) => line.includes(needle));
    }

    it('batches deltas and completes the turn readably from the journal', async () => {
      const userId = await initializeWithUserPrompt();
      const handle = chatRecordingService.beginAssistantTurn({
        model: 'm31a-pro',
        promptId: 'prompt-1',
        userMessageId: userId,
      });
      chatRecordingService.recordThought({
        subject: 'Plan',
        description: 'stream it',
      } as never);
      for (let i = 0; i < 50; i++) {
        chatRecordingService.recordAssistantDelta(handle, 'x');
      }
      const filePath = chatRecordingService.getConversationFilePath()!;
      // 50 bytes < flush threshold: nothing journaled yet.
      expect(countJournalLinesWith(filePath, '$assistantDelta')).toHaveLength(
        0,
      );
      const id = chatRecordingService.completeAssistantTurn(handle, {
        model: 'm31a-pro',
        content: 'x'.repeat(50),
      });
      expect(id).toBe(handle.messageId);
      // One batched delta line for the whole buffered chunk.
      expect(countJournalLinesWith(filePath, '$assistantDelta')).toHaveLength(
        1,
      );

      const loaded = await loadConversationRecord(filePath);
      const modelMsg = loaded?.messages.find((m) => m.id === handle.messageId);
      expect(modelMsg?.type).toBe('m31a');
      if (modelMsg?.type === 'm31a') {
        expect(modelMsg.content).toBe('x'.repeat(50));
        expect(modelMsg.turnStatus).toBe('completed');
        expect(modelMsg.thoughts).toHaveLength(1);
        expect(modelMsg.promptId).toBe('prompt-1');
        expect(modelMsg.userMessageId).toBe(userId);
      }
      expect(loaded?.messages.filter((m) => m.type === 'user')).toHaveLength(1);
      expect(loaded?.assistantAttempts).toHaveLength(1);
      expect(loaded?.assistantAttempts?.[0].status).toBe('completed');
      expect(loaded?.assistantAttempts?.[0].content).toBe('x'.repeat(50));
    });

    it('flushes at the byte threshold mid-stream', async () => {
      chatRecordingService.assistantDeltaFlushBytes = 64;
      await initializeWithUserPrompt();
      const handle = chatRecordingService.beginAssistantTurn({
        model: 'm31a-pro',
      });
      for (let i = 0; i < 10; i++) {
        chatRecordingService.recordAssistantDelta(handle, '0123456789');
      }
      const filePath = chatRecordingService.getConversationFilePath()!;
      expect(
        countJournalLinesWith(filePath, '$assistantDelta').length,
      ).toBeGreaterThanOrEqual(1);

      chatRecordingService.markAssistantAttemptTerminal(handle, 'cancelled');
      const loaded = await loadConversationRecord(filePath);
      const modelMsg = loaded?.messages.find((m) => m.id === handle.messageId);
      if (modelMsg?.type === 'm31a') {
        expect(modelMsg.content).toBe('0123456789'.repeat(10));
        expect(modelMsg.turnStatus).toBe('cancelled');
      } else {
        throw new Error('expected canonical m31a message');
      }
    });

    it('recovers a streaming turn as interrupted on reopen, idempotently', async () => {
      await initializeWithUserPrompt();
      const handle = chatRecordingService.beginAssistantTurn({
        model: 'm31a-pro',
        promptId: 'prompt-crash',
      });
      chatRecordingService.recordAssistantDelta(handle, 'recovered ');
      chatRecordingService.recordAssistantDelta(handle, 'text');
      expect(chatRecordingService.flushAssistantTurn()).toBe(true);
      const filePath = chatRecordingService.getConversationFilePath()!;

      // Simulate the owning process dying without any terminal record.
      const loaded = await loadConversationRecord(filePath);
      expect(loaded).not.toBeNull();
      const resumed = new ChatRecordingService(mockConfig);
      await resumed.initialize({
        conversation: loaded!,
        filePath,
      });
      const recovered = resumed.getConversation();
      const modelMsg = recovered?.messages.find(
        (m) => m.id === handle.messageId,
      );
      if (modelMsg?.type === 'm31a') {
        expect(modelMsg.content).toBe('recovered text');
        expect(modelMsg.turnStatus).toBe('interrupted');
      } else {
        throw new Error('expected recovered m31a message');
      }
      expect(recovered?.assistantAttempts?.map((a) => a.status)).toEqual([
        'interrupted',
      ]);
      expect(countJournalLinesWith(filePath, '"interrupted"')).toHaveLength(1);

      // Reopening again must not duplicate interruption records or messages.
      const loadedAgain = await loadConversationRecord(filePath);
      const resumedAgain = new ChatRecordingService(mockConfig);
      await resumedAgain.initialize({
        conversation: loadedAgain!,
        filePath,
      });
      expect(countJournalLinesWith(filePath, '"interrupted"')).toHaveLength(1);
      const reopened = await loadConversationRecord(filePath);
      expect(
        reopened?.messages.filter((m) => m.id === handle.messageId),
      ).toHaveLength(1);
      expect(reopened?.messages.find((m) => m.type === 'user')).toBeDefined();
    });

    it('preserves valid records before a truncated trailing delta line', async () => {
      await initializeWithUserPrompt();
      const handle = chatRecordingService.beginAssistantTurn({
        model: 'm31a-pro',
      });
      chatRecordingService.recordAssistantDelta(handle, 'durable');
      chatRecordingService.flushAssistantTurn();
      const filePath = chatRecordingService.getConversationFilePath()!;
      fs.appendFileSync(
        filePath,
        '{"$assistantDelta":{"id":"x","attemptId":"y","seq":9,"te',
      );

      const loaded = await loadConversationRecord(filePath);
      const modelMsg = loaded?.messages.find((m) => m.id === handle.messageId);
      if (modelMsg?.type === 'm31a') {
        expect(modelMsg.content).toBe('durable');
      } else {
        throw new Error('expected m31a message after truncated line');
      }

      const resumed = new ChatRecordingService(mockConfig);
      await resumed.initialize({ conversation: loaded!, filePath });
      expect(
        resumed.getConversation()?.assistantAttempts?.map((a) => a.status),
      ).toEqual(['interrupted']);
    });

    it('isolates retry attempts: superseded text preserved, canonical is latest', async () => {
      await initializeWithUserPrompt();
      const first = chatRecordingService.beginAssistantTurn({
        model: 'm31a-pro',
      });
      chatRecordingService.recordAssistantDelta(first, 'attempt one');
      const second = chatRecordingService.beginAssistantAttempt(first.turnId);
      chatRecordingService.recordAssistantDelta(second, 'attempt two');
      chatRecordingService.completeAssistantTurn(second, {
        model: 'm31a-pro',
        content: 'attempt two',
      });

      const filePath = chatRecordingService.getConversationFilePath()!;
      const loaded = await loadConversationRecord(filePath);
      const modelMsg = loaded?.messages.find((m) => m.id === first.messageId);
      if (modelMsg?.type === 'm31a') {
        expect(modelMsg.content).toBe('attempt two');
        expect(modelMsg.turnStatus).toBe('completed');
      } else {
        throw new Error('expected canonical m31a message');
      }
      expect(loaded?.assistantAttempts?.map((a) => a.status)).toEqual([
        'superseded',
        'completed',
      ]);
      expect(loaded?.assistantAttempts?.[0].content).toBe('attempt one');
      expect(loaded?.assistantAttempts?.[1].content).toBe('attempt two');
      expect(
        loaded?.messages.filter((m) => m.id === first.messageId),
      ).toHaveLength(1);
    });

    it('retains buffered deltas when a flush write fails', async () => {
      await initializeWithUserPrompt();
      const handle = chatRecordingService.beginAssistantTurn({
        model: 'm31a-pro',
      });
      chatRecordingService.recordAssistantDelta(handle, 'buffered text');

      const appendMock = vi.mocked(fs.appendFileSync);
      appendMock.mockImplementationOnce(() => {
        throw Object.assign(new Error('Permission denied'), {
          code: 'EACCES',
        });
      });
      expect(chatRecordingService.flushAssistantTurn()).toBe(false);
      expect(chatRecordingService.getPersistenceError()?.code).toBe('EACCES');
      expect(chatRecordingService.isPersistenceDisabled()).toBe(false);

      // Next flush retries the retained buffer and succeeds.
      expect(chatRecordingService.flushAssistantTurn()).toBe(true);
      const filePath = chatRecordingService.getConversationFilePath()!;
      const loaded = await loadConversationRecord(filePath);
      const modelMsg = loaded?.messages.find((m) => m.id === handle.messageId);
      if (modelMsg?.type === 'm31a') {
        expect(modelMsg.content).toBe('buffered text');
      } else {
        throw new Error('expected m31a message after retained flush');
      }
    });

    it('journals tool executing transitions distinguishable from scheduled', async () => {
      await initializeWithUserPrompt();
      const handle = chatRecordingService.beginAssistantTurn({
        model: 'm31a-pro',
      });
      chatRecordingService.completeAssistantTurn(handle, {
        model: 'm31a-pro',
        content: 'calling a tool',
      });
      chatRecordingService.recordToolCalls('m31a-pro', [
        {
          id: 'call_exec_1',
          name: 'read_file',
          args: { path: 'a.txt' },
          status: CoreToolCallStatus.Scheduled,
          timestamp: new Date().toISOString(),
        },
      ]);
      expect(
        chatRecordingService.recordToolCallStatus(
          'call_exec_1',
          CoreToolCallStatus.Executing,
        ),
      ).toBe(true);

      const loaded = await loadConversationRecord(
        chatRecordingService.getConversationFilePath()!,
      );
      const modelMsg = loaded?.messages.find((m) => m.id === handle.messageId);
      if (modelMsg?.type === 'm31a') {
        expect(modelMsg.toolCalls?.[0].status).toBe(
          CoreToolCallStatus.Executing,
        );
        expect(modelMsg.toolCalls?.[0].executionStartedAt).toBeDefined();
      } else {
        throw new Error('expected m31a message with tool call');
      }
    });

    it('keeps write count bounded for many small chunks', async () => {
      await initializeWithUserPrompt();
      const handle = chatRecordingService.beginAssistantTurn({
        model: 'm31a-pro',
      });
      const started = Date.now();
      for (let i = 0; i < 500; i++) {
        chatRecordingService.recordAssistantDelta(handle, '12345678');
      }
      chatRecordingService.completeAssistantTurn(handle, {
        model: 'm31a-pro',
        content: '12345678'.repeat(500),
      });
      const elapsedMs = Date.now() - started;

      const filePath = chatRecordingService.getConversationFilePath()!;
      const deltaLines = countJournalLinesWith(filePath, '$assistantDelta');
      // ~4000 bytes at a 1024-byte threshold: a handful of appends, not 500.
      expect(deltaLines.length).toBeLessThanOrEqual(6);
      expect(elapsedMs).toBeLessThan(5000);
      const loaded = await loadConversationRecord(filePath);
      const modelMsg = loaded?.messages.find((m) => m.id === handle.messageId);
      if (modelMsg?.type === 'm31a') {
        expect(modelMsg.content).toBe('12345678'.repeat(500));
      } else {
        throw new Error('expected completed m31a message');
      }
      // Journal growth stays bounded (deltas + lifecycle, no quadratic
      // full-snapshot-per-chunk blowup).
      const journalBytes = fs.statSync(filePath).size;
      expect(journalBytes).toBeLessThan(4000 * 2);
    });

    it('replays many labeled chunks in exact order across batches', async () => {
      chatRecordingService.assistantDeltaFlushBytes = 32;
      await initializeWithUserPrompt();
      const handle = chatRecordingService.beginAssistantTurn({
        model: 'm31a-pro',
      });
      const chunks = Array.from(
        { length: 30 },
        (_, i) => `chunk-${String(i).padStart(2, '0')}|`,
      );
      for (const chunk of chunks) {
        chatRecordingService.recordAssistantDelta(handle, chunk);
      }
      chatRecordingService.completeAssistantTurn(handle, {
        model: 'm31a-pro',
        content: chunks.join(''),
      });

      const filePath = chatRecordingService.getConversationFilePath()!;
      const seqs = fs
        .readFileSync(filePath, 'utf8')
        .split('\n')
        .filter((line) => line.includes('$assistantDelta'))
        .map((line) => {
          const parsed = JSON.parse(line) as {
            $assistantDelta: { seq: number };
          };
          return parsed.$assistantDelta.seq;
        });
      expect(seqs.length).toBeGreaterThan(1);
      expect(seqs).toEqual(seqs.map((_, i) => i + 1));

      const loaded = await loadConversationRecord(filePath);
      const modelMsg = loaded?.messages.find((m) => m.id === handle.messageId);
      if (modelMsg?.type === 'm31a') {
        expect(modelMsg.content).toBe(chunks.join(''));
      } else {
        throw new Error('expected m31a message for ordered replay');
      }
      expect(loaded?.assistantAttempts?.[0].content).toBe(chunks.join(''));
    });

    it('recreates a deleted session directory when flushing deltas (ENOENT)', async () => {
      await initializeWithUserPrompt();
      const handle = chatRecordingService.beginAssistantTurn({
        model: 'm31a-pro',
      });
      chatRecordingService.recordAssistantDelta(
        handle,
        'survives missing directory',
      );
      const filePath = chatRecordingService.getConversationFilePath()!;
      // First append fails ENOENT (directory gone); appendRecord recreates
      // the directory and retries the same line.
      vi.mocked(fs.appendFileSync).mockImplementationOnce(() => {
        throw Object.assign(new Error('ENOENT: no such file or directory'), {
          code: 'ENOENT',
        });
      });

      expect(chatRecordingService.flushAssistantTurn()).toBe(true);
      const loaded = await loadConversationRecord(filePath);
      const modelMsg = loaded?.messages.find((m) => m.id === handle.messageId);
      if (modelMsg?.type === 'm31a') {
        expect(modelMsg.content).toBe('survives missing directory');
      } else {
        throw new Error('expected m31a message after ENOENT recovery');
      }
    });

    it('surfaces ENOSPC during a delta flush and disables recording honestly', async () => {
      const feedbackSpy = vi.spyOn(coreEvents, 'emitFeedback');
      await initializeWithUserPrompt();
      const handle = chatRecordingService.beginAssistantTurn({
        model: 'm31a-pro',
      });
      chatRecordingService.recordAssistantDelta(handle, 'will not persist');

      const appendMock = vi.mocked(fs.appendFileSync);
      appendMock.mockImplementationOnce(() => {
        throw Object.assign(new Error('No space left on device'), {
          code: 'ENOSPC',
        });
      });
      expect(chatRecordingService.flushAssistantTurn()).toBe(false);
      expect(chatRecordingService.getPersistenceError()?.code).toBe('ENOSPC');
      expect(chatRecordingService.isPersistenceDisabled()).toBe(true);
      expect(feedbackSpy).toHaveBeenCalledWith(
        'warning',
        expect.stringContaining('No space left on device'),
        expect.anything(),
      );
      feedbackSpy.mockRestore();
    });

    it('recovery preserves an executing tool as outcome-unknown without inventing a result', async () => {
      await initializeWithUserPrompt();
      const handle = chatRecordingService.beginAssistantTurn({
        model: 'm31a-pro',
      });
      chatRecordingService.completeAssistantTurn(handle, {
        model: 'm31a-pro',
        content: 'running tool now',
      });
      chatRecordingService.recordToolCalls('m31a-pro', [
        {
          id: 'call_unknown_1',
          name: 'run_shell_command',
          args: { command: 'make deploy' },
          status: CoreToolCallStatus.Scheduled,
          timestamp: new Date().toISOString(),
        },
      ]);
      chatRecordingService.recordToolCallStatus(
        'call_unknown_1',
        CoreToolCallStatus.Executing,
      );
      const filePath = chatRecordingService.getConversationFilePath()!;

      // Process ends here (no terminal tool record), then session reopens.
      const loaded = await loadConversationRecord(filePath);
      const resumed = new ChatRecordingService(mockConfig);
      await resumed.initialize({ conversation: loaded!, filePath });

      const recovered = await loadConversationRecord(filePath);
      const modelMsg = recovered?.messages.find(
        (m) => m.id === handle.messageId,
      );
      if (modelMsg?.type === 'm31a') {
        expect(modelMsg.turnStatus).toBe('completed');
        expect(modelMsg.toolCalls?.[0].status).toBe(
          CoreToolCallStatus.Executing,
        );
        expect(modelMsg.toolCalls?.[0].executionStartedAt).toBeDefined();
        expect(modelMsg.toolCalls?.[0].result).toBeUndefined();
      } else {
        throw new Error('expected m31a message with executing tool');
      }
    });

    it('applies deltas onto part-array canonical content during replay', async () => {
      const dir = await fs.promises.mkdtemp(
        path.join(os.tmpdir(), 'chat-recording-parts-'),
      );
      const filePath = path.join(dir, 'parts.jsonl');
      fs.writeFileSync(
        filePath,
        [
          JSON.stringify({
            sessionId: 'parts-session',
            projectHash: 'test-project-hash',
            startTime: new Date().toISOString(),
            lastUpdated: new Date().toISOString(),
          }),
          JSON.stringify({
            id: 'turn-parts',
            timestamp: new Date().toISOString(),
            type: 'm31a',
            content: [{ text: 'pre ' }],
            turnStatus: 'streaming',
            turnId: 'turn-parts',
            attemptId: 'attempt-parts',
            attemptIndex: 0,
          }),
          JSON.stringify({
            $assistantDelta: {
              id: 'turn-parts',
              attemptId: 'attempt-parts',
              seq: 1,
              text: 'more',
              timestamp: new Date().toISOString(),
            },
          }),
        ].join('\n') + '\n',
      );

      const loaded = await loadConversationRecord(filePath);
      const modelMsg = loaded?.messages.find((m) => m.id === 'turn-parts');
      if (modelMsg?.type === 'm31a') {
        expect(modelMsg.content).toEqual([{ text: 'pre more' }]);
      } else {
        throw new Error('expected part-array m31a message');
      }
      await fs.promises.rm(dir, { recursive: true, force: true });
    });

    it('counts delta-only assistant text as resumable in metadata-only loads', async () => {
      await chatRecordingService.initialize();
      chatRecordingService.recordMessage({
        type: 'user',
        content: '/help',
        model: 'm31a-pro',
      });
      const handle = chatRecordingService.beginAssistantTurn({
        model: 'm31a-pro',
      });
      chatRecordingService.recordAssistantDelta(handle, 'visible answer');
      chatRecordingService.flushAssistantTurn();

      const loaded = await loadConversationRecord(
        chatRecordingService.getConversationFilePath()!,
        { metadataOnly: true },
      );
      expect(loaded?.hasResumableContent).toBe(true);
    });

    it('preserves attempts through the unreadable-file rewrite fallback', async () => {
      await initializeWithUserPrompt();
      const first = chatRecordingService.beginAssistantTurn({
        model: 'm31a-pro',
      });
      chatRecordingService.recordAssistantDelta(first, 'kept attempt');
      const second = chatRecordingService.beginAssistantAttempt(first.turnId);
      chatRecordingService.recordAssistantDelta(second, 'kept final');
      chatRecordingService.completeAssistantTurn(second, {
        model: 'm31a-pro',
        content: 'kept final',
      });
      const filePath = chatRecordingService.getConversationFilePath()!;
      const loaded = await loadConversationRecord(filePath);
      expect(loaded).not.toBeNull();

      // Corrupt the journal so initialize() must fall back to rewriting
      // the file from the in-memory conversation (including attempts).
      fs.writeFileSync(filePath, 'this is not jsonl\n{broken');
      const resumed = new ChatRecordingService(mockConfig);
      await resumed.initialize({ conversation: loaded!, filePath });

      const rewritten = await loadConversationRecord(filePath);
      expect(rewritten?.assistantAttempts?.map((a) => a.status)).toEqual([
        'superseded',
        'completed',
      ]);
      expect(rewritten?.assistantAttempts?.[0].content).toBe('kept attempt');
      const modelMsg = rewritten?.messages.find(
        (m) => m.id === first.messageId,
      );
      if (modelMsg?.type === 'm31a') {
        expect(modelMsg.content).toBe('kept final');
      } else {
        throw new Error('expected m31a message after rewrite fallback');
      }
    });

    it('carries attempt history into a forked branch', async () => {
      await initializeWithUserPrompt();
      const first = chatRecordingService.beginAssistantTurn({
        model: 'm31a-pro',
      });
      chatRecordingService.recordAssistantDelta(first, 'fork old attempt');
      const second = chatRecordingService.beginAssistantAttempt(first.turnId);
      chatRecordingService.completeAssistantTurn(second, {
        model: 'm31a-pro',
        content: 'fork final',
      });
      const secondUserId = chatRecordingService.recordMessage({
        type: 'user',
        content: 'follow up prompt',
        model: 'm31a-pro',
      });

      const branch = await chatRecordingService.forkAtAsync(secondUserId);
      expect(branch).not.toBeNull();
      const storedBranch = await loadConversationRecord(branch!.filePath);
      expect(storedBranch?.assistantAttempts?.map((a) => a.status)).toEqual([
        'superseded',
        'completed',
      ]);
      expect(storedBranch?.assistantAttempts?.[0].content).toBe(
        'fork old attempt',
      );
      const modelMsg = storedBranch?.messages.find(
        (m) => m.id === first.messageId,
      );
      if (modelMsg?.type === 'm31a') {
        expect(modelMsg.content).toBe('fork final');
      } else {
        throw new Error('expected m31a message in forked branch');
      }
    });

    it('history syncs never erase non-completed turns but still remove completed ones', async () => {
      const userId = await initializeWithUserPrompt();
      const userTurn = {
        id: userId,
        content: {
          role: 'user',
          parts: [{ text: 'Please stream a response' }],
        },
      } as HistoryTurn;

      const cancelled = chatRecordingService.beginAssistantTurn({
        model: 'm31a-pro',
      });
      chatRecordingService.recordAssistantDelta(cancelled, 'partial');
      chatRecordingService.markAssistantAttemptTerminal(cancelled, 'cancelled');

      // A resume-time sync (history excludes the cancelled model turn)
      // must keep the cancelled message in the journal.
      chatRecordingService.updateMessagesFromHistory([userTurn]);
      const filePath = chatRecordingService.getConversationFilePath()!;
      let loaded = await loadConversationRecord(filePath);
      expect(loaded?.messages.some((m) => m.id === cancelled.messageId)).toBe(
        true,
      );

      const completed = chatRecordingService.beginAssistantTurn({
        model: 'm31a-pro',
      });
      chatRecordingService.completeAssistantTurn(completed, {
        model: 'm31a-pro',
        content: 'done',
      });
      // Completed turns follow the existing rollback semantics.
      chatRecordingService.updateMessagesFromHistory([userTurn]);
      loaded = await loadConversationRecord(filePath);
      expect(loaded?.messages.some((m) => m.id === completed.messageId)).toBe(
        false,
      );
      expect(loaded?.messages.some((m) => m.id === cancelled.messageId)).toBe(
        true,
      );
    });

    /** Arms a one-shot append failure consumed by the next journal append. */
    function failNextAppend(code: string): void {
      vi.mocked(fs.appendFileSync).mockImplementationOnce(() => {
        throw Object.assign(
          new Error(
            code === 'ENOSPC' ? 'No space left on device' : 'Permission denied',
          ),
          { code },
        );
      });
    }

    function journalDeltaSeqsByAttempt(
      filePath: string,
    ): Map<string, number[]> {
      const byAttempt = new Map<string, number[]>();
      for (const line of fs.readFileSync(filePath, 'utf8').split('\n')) {
        if (!line.includes('$assistantDelta')) continue;
        const parsed = JSON.parse(line) as {
          $assistantDelta: { attemptId: string; seq: number };
        };
        const seqs = byAttempt.get(parsed.$assistantDelta.attemptId) ?? [];
        seqs.push(parsed.$assistantDelta.seq);
        byAttempt.set(parsed.$assistantDelta.attemptId, seqs);
      }
      return byAttempt;
    }

    it('preserves attempt A pending output across a transient flush failure during retry', async () => {
      await initializeWithUserPrompt();
      const service = chatRecordingService;
      const attemptA = service.beginAssistantTurn({ model: 'm31a-pro' });
      service.recordAssistantDelta(attemptA, 'first-attempt-partial-output');

      // Transient failure hits the flush inside the retry transition:
      // markAssistantAttemptTerminal (via beginAssistantAttempt) tries to
      // flush A first, the append fails, and A's buffer must be retained
      // under A's attempt ID rather than discarded or merged into B.
      failNextAppend('EACCES');
      const attemptB = service.beginAssistantAttempt(attemptA.turnId);

      const inMemoryAttempts = service.getAssistantAttempts(attemptA.messageId);
      expect(inMemoryAttempts.map((a) => a.status)).toEqual([
        'superseded',
        'streaming',
      ]);
      expect(inMemoryAttempts[0].content).toBe('first-attempt-partial-output');

      service.recordAssistantDelta(
        attemptB,
        'second-attempt-successful-output',
      );
      service.completeAssistantTurn(attemptB, {
        model: 'm31a-pro',
        content: 'second-attempt-successful-output',
      });

      const filePath = service.getConversationFilePath()!;
      // Per-attempt sequences stayed correct despite the failed append:
      // exactly one delta (seq 1) per attempt, no duplicates.
      const seqs = journalDeltaSeqsByAttempt(filePath);
      expect(seqs.get(attemptA.attemptId)).toEqual([1]);
      expect(seqs.get(attemptB.attemptId)).toEqual([1]);

      // Lifecycle order in the journal: A superseded before B streaming.
      const journalLines = fs
        .readFileSync(filePath, 'utf8')
        .split('\n')
        .filter(Boolean);
      const supersededIdx = journalLines.findIndex(
        (l) => l.includes('$assistantTurn') && l.includes('"superseded"'),
      );
      const bStreamingIdx = journalLines.findIndex(
        (l) =>
          l.includes('$assistantTurn') &&
          l.includes(attemptB.attemptId) &&
          l.includes('"streaming"'),
      );
      expect(supersededIdx).toBeGreaterThanOrEqual(0);
      expect(bStreamingIdx).toBeGreaterThan(supersededIdx);

      // Fresh service reload: both attempts intact, canonical is B only.
      const loaded = await loadConversationRecord(filePath);
      const resumed = new ChatRecordingService(mockConfig);
      await resumed.initialize({ conversation: loaded!, filePath });
      const recovered = resumed.getConversation();
      expect(recovered?.assistantAttempts?.map((a) => a.status)).toEqual([
        'superseded',
        'completed',
      ]);
      expect(recovered?.assistantAttempts?.[0].content).toBe(
        'first-attempt-partial-output',
      );
      expect(recovered?.assistantAttempts?.[1].content).toBe(
        'second-attempt-successful-output',
      );
      const modelMsg = recovered?.messages.find(
        (m) => m.id === attemptA.messageId,
      );
      if (modelMsg?.type === 'm31a') {
        expect(modelMsg.content).toBe('second-attempt-successful-output');
        expect(modelMsg.turnStatus).toBe('completed');
      } else {
        throw new Error('expected canonical m31a message after retry recovery');
      }
      expect(recovered?.messages.some((m) => m.type === 'user')).toBe(true);
    });

    it('recovers both attempts after multiple consecutive flush failures', async () => {
      await initializeWithUserPrompt();
      const service = chatRecordingService;
      const attemptA = service.beginAssistantTurn({ model: 'm31a-pro' });
      service.recordAssistantDelta(attemptA, 'attempt A survives failures');

      failNextAppend('EACCES');
      const attemptB = service.beginAssistantAttempt(attemptA.turnId);
      service.recordAssistantDelta(attemptB, 'attempt B final output');

      // Second failure hits the flush-all at B's completion boundary.
      failNextAppend('EACCES');
      service.completeAssistantTurn(attemptB, {
        model: 'm31a-pro',
        content: 'attempt B final output',
      });
      // Both attempts still hold their pending text in memory.
      expect(
        service.getAssistantAttempts(attemptA.messageId).map((a) => a.content),
      ).toEqual(['attempt A survives failures', 'attempt B final output']);

      // A later successful flush persists both, in order, with intact seqs.
      expect(service.flushAssistantTurn()).toBe(true);
      const filePath = service.getConversationFilePath()!;
      const seqs = journalDeltaSeqsByAttempt(filePath);
      expect(seqs.get(attemptA.attemptId)).toEqual([1]);
      expect(seqs.get(attemptB.attemptId)).toEqual([1]);

      const loaded = await loadConversationRecord(filePath);
      expect(loaded?.assistantAttempts?.map((a) => a.status)).toEqual([
        'superseded',
        'completed',
      ]);
      expect(loaded?.assistantAttempts?.[0].content).toBe(
        'attempt A survives failures',
      );
      const modelMsg = loaded?.messages.find(
        (m) => m.id === attemptA.messageId,
      );
      if (modelMsg?.type === 'm31a') {
        expect(modelMsg.content).toBe('attempt B final output');
      } else {
        throw new Error(
          'expected canonical m31a message after multi-failure recovery',
        );
      }
    });

    it('keeps two attempts pending simultaneously without cross-contamination', async () => {
      await initializeWithUserPrompt();
      const service = chatRecordingService;
      const attemptA = service.beginAssistantTurn({ model: 'm31a-pro' });
      service.recordAssistantDelta(attemptA, 'A-pending-text');

      failNextAppend('EACCES');
      const attemptB = service.beginAssistantAttempt(attemptA.turnId);
      service.recordAssistantDelta(attemptB, 'B-pending-text');

      // Neither attempt flushed yet; in-memory attempt contents are distinct.
      expect(
        service.getAssistantAttempts(attemptA.messageId).map((a) => a.content),
      ).toEqual(['A-pending-text', 'B-pending-text']);

      expect(service.flushAllAssistantTurns()).toBe(true);
      const loaded = await loadConversationRecord(
        service.getConversationFilePath()!,
      );
      expect(loaded?.assistantAttempts?.map((a) => a.content)).toEqual([
        'A-pending-text',
        'B-pending-text',
      ]);
      expect(loaded?.assistantAttempts?.map((a) => a.status)).toEqual([
        'superseded',
        'streaming',
      ]);
    });

    it('preserves pending output when a flush fails at cancellation, then recovers', async () => {
      await initializeWithUserPrompt();
      const service = chatRecordingService;
      const attempt = service.beginAssistantTurn({ model: 'm31a-pro' });
      service.recordAssistantDelta(attempt, 'cancelled but retained');

      failNextAppend('EACCES');
      service.markAssistantAttemptTerminal(attempt, 'cancelled');
      expect(service.getAssistantAttempts(attempt.messageId)[0].content).toBe(
        'cancelled but retained',
      );

      expect(service.flushAssistantTurn()).toBe(true);
      const loaded = await loadConversationRecord(
        service.getConversationFilePath()!,
      );
      expect(loaded?.assistantAttempts?.[0]).toMatchObject({
        status: 'cancelled',
        content: 'cancelled but retained',
      });
      const modelMsg = loaded?.messages.find((m) => m.id === attempt.messageId);
      if (modelMsg?.type === 'm31a') {
        expect(modelMsg.content).toBe('cancelled but retained');
        expect(modelMsg.turnStatus).toBe('cancelled');
      } else {
        throw new Error('expected cancelled m31a message with retained text');
      }
    });

    it('retains pending output in memory (without false durability) when ENOSPC disables recording mid-retry', async () => {
      await initializeWithUserPrompt();
      const service = chatRecordingService;
      const attemptA = service.beginAssistantTurn({ model: 'm31a-pro' });
      service.recordAssistantDelta(attemptA, 'enospc-attempt-A');

      failNextAppend('ENOSPC');
      const attemptB = service.beginAssistantAttempt(attemptA.turnId);
      service.recordAssistantDelta(attemptB, 'enospc-attempt-B');

      expect(service.isPersistenceDisabled()).toBe(true);
      expect(service.getPersistenceError()?.code).toBe('ENOSPC');
      // In-memory attempt history still holds both attempts' text...
      expect(
        service.getAssistantAttempts(attemptA.messageId).map((a) => a.content),
      ).toEqual(['enospc-attempt-A', 'enospc-attempt-B']);
      expect(service.flushAssistantTurn()).toBe(false);
      // ...but nothing was falsely persisted: the on-disk journal shell
      // for A has no delta content.
      const files = fs.readdirSync(path.join(testTempDir, 'chats'));
      const filePath = path.join(testTempDir, 'chats', files[0]);
      const loaded = await loadConversationRecord(filePath);
      const modelMsg = loaded?.messages.find(
        (m) => m.id === attemptA.messageId,
      );
      if (modelMsg?.type === 'm31a') {
        expect(modelMsg.content).toBe('');
      }
    });

    it('repairs a torn final journal line before appending new records', async () => {
      await initializeWithUserPrompt();
      const service = chatRecordingService;
      const first = service.beginAssistantTurn({ model: 'm31a-pro' });
      service.recordAssistantDelta(first, 'before torn tail');
      service.flushAssistantTurn();
      const filePath = service.getConversationFilePath()!;
      // Simulate a crash mid-append: truncated line, no trailing newline.
      fs.appendFileSync(filePath, '{"$assistantDelta":{"attemptId":"x","se');

      const loaded = await loadConversationRecord(filePath);
      const resumed = new ChatRecordingService(mockConfig);
      await resumed.initialize({ conversation: loaded!, filePath });
      resumed.recoverInterruptedAssistantTurns();
      expect(resumed.getLastInterruptionCause()).toMatchObject({
        attemptId: first.attemptId,
        cause: expect.stringContaining(
          'interrupted: Session ended before the assistant turn completed.',
        ),
      });

      const second = resumed.beginAssistantTurn({ model: 'm31a-pro' });
      resumed.recordAssistantDelta(second, 'after torn tail');
      resumed.completeAssistantTurn(second, {
        model: 'm31a-pro',
        content: 'after torn tail',
      });

      const reloaded = await loadConversationRecord(filePath);
      const firstMsg = reloaded?.messages.find((m) => m.id === first.messageId);
      if (firstMsg?.type === 'm31a') {
        expect(firstMsg.content).toBe('before torn tail');
        expect(firstMsg.turnStatus).toBe('interrupted');
      } else {
        throw new Error('expected first m31a message intact after torn tail');
      }
      const secondMsg = reloaded?.messages.find(
        (m) => m.id === second.messageId,
      );
      if (secondMsg?.type === 'm31a') {
        expect(secondMsg.content).toBe('after torn tail');
        expect(secondMsg.turnStatus).toBe('completed');
      } else {
        throw new Error('expected second m31a message after torn-tail repair');
      }
    });
  });
  describe('skill activity lifecycle', () => {
    beforeEach(async () => {
      await chatRecordingService.initialize();
    });

    it('journals attachments and activation states and restores them on resume', async () => {
      chatRecordingService.recordSkillActivity({
        skillName: 'docs-writer',
        source: 'user-attachment',
        status: 'attached',
        promptId: 'prompt-1',
        agentId: 'main',
      });
      chatRecordingService.recordSkillActivity({
        skillName: 'database-review',
        source: 'agent-activation',
        status: 'available',
        promptId: 'prompt-1',
        agentId: 'main',
      });
      chatRecordingService.recordSkillActivityTurnCompleted('prompt-1', 'main');
      chatRecordingService.recordSkillActivityTurnCompleted('prompt-1', 'main');

      chatRecordingService.recordSkillActivity({
        skillName: 'react-patterns',
        source: 'agent-activation',
        status: 'available',
        promptId: 'prompt-2',
        agentId: 'engineering_researcher',
      });
      chatRecordingService.recordSkillActivity({
        skillName: 'react-patterns',
        source: 'agent-activation',
        status: 'loaded',
        promptId: 'prompt-2',
        agentId: 'engineering_researcher',
        callId: 'activate-1',
      });
      chatRecordingService.recordSkillActivity({
        skillName: 'lint-helper',
        source: 'agent-activation',
        status: 'failed',
        promptId: 'prompt-3',
        agentId: 'main',
        callId: 'activate-2',
        error: 'Resource file could not be read.',
      });
      chatRecordingService.recordSkillActivity({
        skillName: 'security-review',
        source: 'agent-activation',
        status: 'cancelled',
        promptId: 'prompt-4',
        agentId: 'main',
        callId: 'activate-3',
      });

      const conversation = chatRecordingService.getConversation();
      expect(conversation?.activeSkills).toEqual(['react-patterns']);
      expect(
        conversation?.historyEvents?.filter(
          (event) =>
            event.type === 'skill.activity' &&
            event.skillActivity?.status === 'not_activated',
        ),
      ).toHaveLength(1);

      const filePath = chatRecordingService.getConversationFilePath()!;
      const loaded = await loadConversationRecord(filePath);
      expect(
        loaded?.historyEvents?.filter(
          (event) => event.type === 'skill.activity',
        ),
      ).toHaveLength(7);

      const resumed = new ChatRecordingService(mockConfig);
      await resumed.initialize({ conversation: loaded!, filePath });
      const resumedConversation = resumed.getConversation();
      expect(resumedConversation?.activeSkills).toEqual(['react-patterns']);
      expect(
        resumed
          .getSkillActivityForTurn('prompt-1', 'main')
          .map((entry) => entry.status),
      ).toEqual(['not_activated', 'attached']);
      expect(
        resumed.getSkillActivityForTurn('prompt-3', 'main')[0],
      ).toMatchObject({ skillName: 'lint-helper', status: 'failed' });
      expect(
        resumed.getSkillActivityForTurn('prompt-4', 'main')[0],
      ).toMatchObject({ skillName: 'security-review', status: 'cancelled' });
    });

    it('bounds long errors and ignores records without a skill or prompt id', () => {
      chatRecordingService.recordSkillActivity({
        skillName: 'lint-helper',
        source: 'agent-activation',
        status: 'failed',
        promptId: 'prompt-long-error',
        agentId: 'main',
        callId: 'activate-long',
        error: `  ${'x'.repeat(600)}  `,
      });
      chatRecordingService.recordSkillActivity({
        skillName: '',
        source: 'agent-activation',
        status: 'available',
        promptId: 'prompt-long-error',
        agentId: 'main',
      });
      chatRecordingService.recordSkillActivity({
        skillName: 'docs-writer',
        source: 'agent-activation',
        status: 'available',
        promptId: ' ',
        agentId: 'main',
      });

      const entries = chatRecordingService.getSkillActivityForTurn(
        'prompt-long-error',
        'main',
      );
      expect(entries).toHaveLength(1);
      expect(entries[0].error).toHaveLength(500);
      expect(
        chatRecordingService
          .getConversation()
          ?.historyEvents?.filter((event) => event.type === 'skill.activity'),
      ).toHaveLength(1);
    });
  });
});
