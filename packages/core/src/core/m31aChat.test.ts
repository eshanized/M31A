import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  ApiError,
  ThinkingLevel,
  type Content,
  type GenerateContentResponse,
  type Part,
  Language,
} from '@m31a/genai';
import type { ContentGenerator } from '../core/contentGenerator.js';
import {
  M31aChat,
  InvalidStreamError,
  StreamEventType,
  SYNTHETIC_THOUGHT_SIGNATURE,
  type StreamEvent,
  stripToolCallIdPrefixes,
  type HistoryTurn,
  coalesceConsecutiveRoles,
  INTERRUPTED_RESPONSE_PLACEHOLDER,
  stripThoughts,
  THINKING_ONLY_NUDGE_MESSAGE,
  NO_RESPONSE_TEXT_NUDGE_MESSAGE,
  applyRetryNudge,
  coalesceConsecutiveContents,
  ensureTerminalUserTurn,
  CONTINUE_PROMPT_TEXT,
  INTERRUPTED_TOOL_RESPONSE_ERROR,
} from './m31aChat.js';
import {
  type CompletedToolCall,
  CoreToolCallStatus,
} from '../scheduler/types.js';
import { MockTool } from '../test-utils/mock-tool.js';
import type { Config } from '../config/config.js';
import { setSimulate429 } from '../utils/testUtils.js';
import { DEFAULT_THINKING_MODE } from '../config/models.js';
import { AuthType } from './contentGenerator.js';
import { TerminalQuotaError } from '../utils/apiQuotaErrors.js';
import { type RetryOptions } from '../utils/retry.js';
import {
  CONTEXT_WINDOW_COMPACTION_NUDGE_MESSAGE,
  MAX_TOKENS_NUDGE_MESSAGE,
} from '../utils/retryBudgets.js';
import { uiTelemetryService } from '../telemetry/uiTelemetry.js';
import { createMockMessageBus } from '../test-utils/mock-message-bus.js';
import { createAvailabilityServiceMock } from '../availability/testUtils.js';
import type { ModelAvailabilityService } from '../availability/modelAvailabilityService.js';
import * as policyHelpers from '../availability/policyHelpers.js';
import { makeResolvedModelConfig } from '../services/modelConfigServiceTestUtils.js';
import type { HookSystem } from '../hooks/hookSystem.js';
import { LlmRole } from '../telemetry/types.js';
import { BINARY_INJECTION_KEY } from '../utils/generateContentResponseUtilities.js';
import type { ResumedSessionData } from '../services/chatRecordingTypes.js';
import { convertSessionToClientHistory } from '../utils/sessionUtils.js';
import { Turn, M31aEventType } from './turn.js';

// Mock fs module to prevent actual file system operations during tests
const mockFileSystem = new Map<string, string>();

vi.mock('node:fs', () => {
  const fsModule = {
    mkdirSync: vi.fn(),
    writeFileSync: vi.fn((path: string, data: string) => {
      mockFileSystem.set(path, data);
    }),
    appendFileSync: vi.fn((path: string, data: string) => {
      const current = mockFileSystem.get(path) || '';
      mockFileSystem.set(path, current + data);
    }),
    readFileSync: vi.fn((path: string) => {
      if (mockFileSystem.has(path)) {
        return mockFileSystem.get(path);
      }
      throw Object.assign(new Error('ENOENT: no such file or directory'), {
        code: 'ENOENT',
      });
    }),
    existsSync: vi.fn((path: string) => mockFileSystem.has(path)),
    createWriteStream: vi.fn(() => ({
      write: vi.fn(),
      on: vi.fn(),
    })),
  };

  return {
    default: fsModule,
    ...fsModule,
  };
});

const { mockHandleFallback } = vi.hoisted(() => ({
  mockHandleFallback: vi.fn(),
}));

// Add mock for the retry utility
const { mockRetryWithBackoff } = vi.hoisted(() => ({
  mockRetryWithBackoff: vi.fn(),
}));

vi.mock('../utils/retry.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/retry.js')>();
  return {
    ...actual,
    retryWithBackoff: mockRetryWithBackoff,
  };
});

vi.mock('../fallback/handler.js', () => ({
  handleFallback: mockHandleFallback,
}));

const {
  mockLogContentRetry,
  mockLogContentRetryFailure,
  mockLogNetworkRetryAttempt,
} = vi.hoisted(() => ({
  mockLogContentRetry: vi.fn(),
  mockLogContentRetryFailure: vi.fn(),
  mockLogNetworkRetryAttempt: vi.fn(),
}));

vi.mock('../telemetry/loggers.js', () => ({
  logContentRetry: mockLogContentRetry,
  logContentRetryFailure: mockLogContentRetryFailure,
  logNetworkRetryAttempt: mockLogNetworkRetryAttempt,
}));

vi.mock('../telemetry/uiTelemetry.js', () => ({
  uiTelemetryService: {
    setLastPromptTokenCount: vi.fn(),
  },
}));

describe('M31aChat', () => {
  let mockContentGenerator: ContentGenerator;
  let chat: M31aChat;
  let mockConfig: Config;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(uiTelemetryService.setLastPromptTokenCount).mockClear();
    mockContentGenerator = {
      generateContent: vi.fn(),
      generateContentStream: vi.fn(),
      countTokens: vi.fn(),
      embedContent: vi.fn(),
      batchEmbedContents: vi.fn(),
    } as unknown as ContentGenerator;

    mockHandleFallback.mockClear();
    // Default mock implementation for tests that don't care about retry logic
    mockRetryWithBackoff.mockImplementation(async (apiCall, options) => {
      const result = await apiCall();
      const context = options?.getAvailabilityContext?.();
      if (context) {
        context.service.markHealthy(context.policy.model);
      }
      return result;
    });
    let currentModel = 'm31a-pro';
    let currentActiveModel = 'm31a-pro';

    mockConfig = {
      getRequestTimeoutMs: vi.fn().mockReturnValue(undefined),
      get config() {
        return this;
      },
      promptId: 'test-session-id',
      getSessionId: () => 'test-session-id',
      getTelemetryLogPromptsEnabled: () => true,
      getTelemetryTracesEnabled: () => false,
      getUsageStatisticsEnabled: () => true,
      getDebugMode: () => false,
      getContentGeneratorConfig: vi.fn().mockImplementation(() => ({
        authType: 'oauth-personal',
        model: currentModel,
      })),
      getModel: vi.fn().mockImplementation(() => currentModel),
      setModel: vi.fn().mockImplementation((m: string) => {
        currentModel = m;
        // When model is explicitly set, active model usually resets or updates to it
        currentActiveModel = m;
      }),
      getQuotaErrorOccurred: vi.fn().mockReturnValue(false),
      setQuotaErrorOccurred: vi.fn(),
      flashFallbackHandler: undefined,
      getProjectRoot: vi.fn().mockReturnValue('/test/project/root'),
      storage: {
        getProjectTempDir: vi.fn().mockReturnValue('/test/temp'),
      },
      getToolRegistry: vi.fn().mockReturnValue({
        getTool: vi.fn(),
      }),
      toolRegistry: {
        getTool: vi.fn(),
      },
      getContentGenerator: vi.fn().mockReturnValue(mockContentGenerator),
      getRetryFetchErrors: vi.fn().mockReturnValue(false),
      getMaxAttempts: vi.fn().mockReturnValue(10),
      isContextManagementEnabled: vi.fn().mockReturnValue(false),
      modelConfigService: {
        getResolvedConfig: vi.fn().mockImplementation((modelConfigKey) => {
          const model = modelConfigKey.model ?? mockConfig.getModel();
          const thinkingConfig = model.startsWith('m31a-3')
            ? {
                thinkingLevel: ThinkingLevel.HIGH,
              }
            : {
                thinkingBudget: DEFAULT_THINKING_MODE,
              };
          return {
            model,
            generateContentConfig: {
              temperature: modelConfigKey.isRetry ? 1 : 0,
              thinkingConfig,
            },
          };
        }),
      },
      isInteractive: vi.fn().mockReturnValue(false),
      getEnableHooks: vi.fn().mockReturnValue(false),
      getActiveModel: vi.fn().mockImplementation(() => currentActiveModel),
      setActiveModel: vi
        .fn()
        .mockImplementation((m: string) => (currentActiveModel = m)),
      getModelAvailabilityService: vi
        .fn()
        .mockReturnValue(createAvailabilityServiceMock()),
    } as unknown as Config;

    // Use proper MessageBus mocking for Phase 3 preparation
    const mockMessageBus = createMockMessageBus();
    mockConfig.getMessageBus = vi.fn().mockReturnValue(mockMessageBus);

    // Disable 429 simulation for tests
    setSimulate429(false);

    // The mid-stream retry loop sleeps on a real timer (1s + 2s + 4s) between
    // attempts, which exceeds the default 5s test timeout and silently killed
    // every InvalidStreamError test before it reached its assertions. Run those
    // delays instantly.
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void) => {
      fn();
      return 0;
    }) as unknown as typeof globalThis.setTimeout);

    // Reset history for each test by creating a new instance
    chat = new M31aChat(mockConfig);
    mockConfig.getHookSystem = vi.fn().mockReturnValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetAllMocks();
  });

  describe('constructor', () => {
    it('should initialize lastPromptTokenCount based on history size', () => {
      const history: HistoryTurn[] = [
        { id: '1', content: { role: 'user', parts: [{ text: 'Hello' }] } },
        { id: '2', content: { role: 'model', parts: [{ text: 'Hi there' }] } },
      ];
      const chatWithHistory = new M31aChat(mockConfig, '', [], history);
      // 'Hello': 5 chars * 0.25 = 1.25
      // 'Hi there': 8 chars * 0.25 = 2.0
      // Total: 3.25 -> floor(3.25) = 3
      expect(chatWithHistory.getLastPromptTokenCount()).toBe(3);
    });

    it('should initialize lastPromptTokenCount for empty history', () => {
      const chatEmpty = new M31aChat(mockConfig);
      expect(chatEmpty.getLastPromptTokenCount()).toBe(0);
    });

    it('should prioritize in-memory history over resumedSessionData', () => {
      // This test simulates a "hot restart" after a context management operation
      // like compression, where the in-memory history is shorter and more up-to-date
      // than the session data that might be on disk.

      // 1. A stale, longer history from a persisted session record
      const resumedSessionData = {
        conversation: {
          messages: [
            {
              id: 'a',
              type: 'user',
              content: [{ text: 'turn 1' }],
              create_time: new Date(),
            },
            {
              id: 'b',
              type: 'm31a',
              content: [{ text: 'turn 2' }],
              create_time: new Date(),
            },
            {
              id: 'c',
              type: 'user',
              content: [{ text: 'turn 3' }],
              create_time: new Date(),
            },
          ],
        },
      } as unknown as ResumedSessionData;

      // 2. A fresh, compressed in-memory history
      const compressedHistory: HistoryTurn[] = [
        {
          id: 'summary-1',
          content: { role: 'user', parts: [{ text: 'summary of turns 1-3' }] },
        },
      ];

      // 3. Instantiate the chat, providing both.
      const chat = new M31aChat(
        mockConfig,
        '',
        [],
        compressedHistory, // This should be prioritized
        resumedSessionData, // This should be ignored
      );

      // 4. Assert that the shorter, in-memory history was used.
      const finalHistory = chat.getHistoryTurns();
      expect(finalHistory).toHaveLength(1);
      expect(finalHistory[0].id).toBe('summary-1');
    });
  });

  describe('setHistory', () => {
    it('keeps the active history unchanged when canonical archiving fails', () => {
      const initialHistory: HistoryTurn[] = [
        {
          id: 'source-user',
          content: {
            role: 'user',
            parts: [{ text: 'Keep the original requirement.' }],
          },
        },
        {
          id: 'source-model',
          content: {
            role: 'model',
            parts: [{ text: 'Original technical findings.' }],
          },
        },
      ];
      const chatWithHistory = new M31aChat(mockConfig, '', [], initialHistory);
      const originalHistory = chatWithHistory.getHistoryTurns();
      vi.spyOn(
        chatWithHistory.getChatRecordingService(),
        'updateMessagesFromHistory',
      ).mockImplementation(() => {
        throw new Error('source archive could not be persisted');
      });

      expect(() =>
        chatWithHistory.setHistory(
          [
            {
              id: 'compacted-summary',
              content: {
                role: 'user',
                parts: [{ text: 'Compressed view of the conversation.' }],
              },
            },
          ],
          { preserveCanonicalHistory: true },
        ),
      ).toThrow('source archive could not be persisted');

      expect(chatWithHistory.getHistoryTurns()).toEqual(originalHistory);
    });

    it('should recalculate lastPromptTokenCount when history is updated', () => {
      const initialHistory: HistoryTurn[] = [
        { id: '1', content: { role: 'user', parts: [{ text: 'Hello' }] } },
      ];
      const chatWithHistory = new M31aChat(mockConfig, '', [], initialHistory);
      const initialCount = chatWithHistory.getLastPromptTokenCount();

      const newHistory: HistoryTurn[] = [
        {
          id: '2',
          content: {
            role: 'user',
            parts: [
              {
                text: 'This is a much longer history item that should result in more tokens than just hello.',
              },
            ],
          },
        },
      ];
      chatWithHistory.setHistory(newHistory);

      expect(chatWithHistory.getLastPromptTokenCount()).toBeGreaterThan(
        initialCount,
      );
    });
  });

  describe('sendMessageStream', () => {
    it('should succeed if a tool call is followed by an empty part', async () => {
      // 1. Mock a stream that contains a tool call, then an invalid (empty) part.
      const streamWithToolCall = (async function* () {
        yield {
          candidates: [
            {
              content: {
                role: 'model',
                parts: [{ functionCall: { name: 'test_tool', args: {} } }],
              },
            },
          ],
        } as unknown as GenerateContentResponse;
        // This second chunk is invalid according to isValidResponse
        yield {
          candidates: [
            {
              content: {
                role: 'model',
                parts: [{ text: '' }],
              },
            },
          ],
        } as unknown as GenerateContentResponse;
      })();

      vi.mocked(mockContentGenerator.generateContentStream).mockResolvedValue(
        streamWithToolCall,
      );

      // 2. Action & Assert: The stream processing should complete without throwing an error
      // because the presence of a tool call makes the empty final chunk acceptable.
      const stream = await chat.sendMessageStream(
        { model: 'test-model' },
        'test message',
        'prompt-id-tool-call-empty-end',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      await expect(
        (async () => {
          for await (const _ of stream) {
            /* consume stream */
          }
        })(),
      ).resolves.not.toThrow();

      // 3. Verify history was recorded correctly
      const history = chat.getHistoryTurns();
      expect(history.length).toBe(2); // user turn + model turn
      const modelTurn = history[1].content;
      expect(modelTurn?.parts?.length).toBe(1); // The empty part is discarded
      expect(modelTurn?.parts![0].functionCall).toBeDefined();
    });

    it('should fail if the stream ends with an empty part and has no finishReason', async () => {
      // 1. Mock a stream that ends with an invalid part and has no finish reason.
      const streamWithNoFinish = (async function* () {
        yield {
          candidates: [
            {
              content: {
                role: 'model',
                parts: [{ text: 'Initial content...' }],
              },
            },
          ],
        } as unknown as GenerateContentResponse;
        // This second chunk is invalid and has no finishReason, so it should fail.
        yield {
          candidates: [
            {
              content: {
                role: 'model',
                parts: [{ text: '' }],
              },
            },
          ],
        } as unknown as GenerateContentResponse;
      })();

      vi.mocked(mockContentGenerator.generateContentStream).mockResolvedValue(
        streamWithNoFinish,
      );

      // 2. Action & Assert: The stream should fail because there's no finish reason.
      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.0-flash' },
        'test message',
        'prompt-id-no-finish-empty-end',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      await expect(
        (async () => {
          for await (const _ of stream) {
            /* consume stream */
          }
        })(),
      ).rejects.toThrow(InvalidStreamError);
    });

    it('should succeed if the stream ends with an invalid part but has a finishReason and contained a valid part', async () => {
      // 1. Mock a stream that sends a valid chunk, then an invalid one, but has a finish reason.
      const streamWithInvalidEnd = (async function* () {
        yield {
          candidates: [
            {
              content: {
                role: 'model',
                parts: [{ text: 'Initial valid content...' }],
              },
            },
          ],
        } as unknown as GenerateContentResponse;
        // This second chunk is invalid, but the response has a finishReason.
        yield {
          candidates: [
            {
              content: {
                role: 'model',
                parts: [{ text: '' }], // Invalid part
              },
              finishReason: 'STOP',
            },
          ],
        } as unknown as GenerateContentResponse;
      })();

      vi.mocked(mockContentGenerator.generateContentStream).mockResolvedValue(
        streamWithInvalidEnd,
      );

      // 2. Action & Assert: The stream should complete without throwing an error.
      const stream = await chat.sendMessageStream(
        { model: 'test-model' },
        'test message',
        'prompt-id-valid-then-invalid-end',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      await expect(
        (async () => {
          for await (const _ of stream) {
            /* consume stream */
          }
        })(),
      ).resolves.not.toThrow();

      // 3. Verify history was recorded correctly with only the valid part.
      const history = chat.getHistoryTurns();
      expect(history.length).toBe(2); // user turn + model turn
      const modelTurn = history[1].content;
      expect(modelTurn?.parts?.length).toBe(1);
      expect(modelTurn?.parts![0].text).toBe('Initial valid content...');
    });

    it('should consolidate subsequent text chunks after receiving an empty text chunk', async () => {
      // 1. Mock the API to return a stream where one chunk is just an empty text part.
      const multiChunkStream = (async function* () {
        yield {
          candidates: [
            { content: { role: 'model', parts: [{ text: 'Hello' }] } },
          ],
        } as unknown as GenerateContentResponse;
        // FIX: The original test used { text: '' }, which is invalid.
        // A chunk can be empty but still valid. This chunk is now removed
        // as the important part is consolidating what comes after.
        yield {
          candidates: [
            {
              content: { role: 'model', parts: [{ text: ' World!' }] },
              finishReason: 'STOP',
            },
          ],
        } as unknown as GenerateContentResponse;
      })();

      vi.mocked(mockContentGenerator.generateContentStream).mockResolvedValue(
        multiChunkStream,
      );

      // 2. Action: Send a message and consume the stream.
      const stream = await chat.sendMessageStream(
        { model: 'test-model' },
        'test message',
        'prompt-id-empty-chunk-consolidation',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of stream) {
        // Consume the stream
      }

      // 3. Assert: Check that the final history was correctly consolidated.
      const history = chat.getHistoryTurns();
      expect(history.length).toBe(2);
      const modelTurn = history[1].content;
      expect(modelTurn?.parts?.length).toBe(1);
      expect(modelTurn?.parts![0].text).toBe('Hello World!');
    });

    it('should consolidate adjacent text parts that arrive in separate stream chunks', async () => {
      // 1. Mock the API to return a stream of multiple, adjacent text chunks.
      const multiChunkStream = (async function* () {
        yield {
          candidates: [
            { content: { role: 'model', parts: [{ text: 'This is the ' }] } },
          ],
        } as unknown as GenerateContentResponse;
        yield {
          candidates: [
            { content: { role: 'model', parts: [{ text: 'first part.' }] } },
          ],
        } as unknown as GenerateContentResponse;
        // This function call should break the consolidation.
        yield {
          candidates: [
            {
              content: {
                role: 'model',
                parts: [{ functionCall: { name: 'do_stuff', args: {} } }],
              },
            },
          ],
        } as unknown as GenerateContentResponse;
        yield {
          candidates: [
            {
              content: {
                role: 'model',
                parts: [{ text: 'This is the second part.' }],
              },
            },
          ],
        } as unknown as GenerateContentResponse;
      })();

      vi.mocked(mockContentGenerator.generateContentStream).mockResolvedValue(
        multiChunkStream,
      );

      // 2. Action: Send a message and consume the stream.
      const stream = await chat.sendMessageStream(
        { model: 'test-model' },
        'test message',
        'prompt-id-multi-chunk',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of stream) {
        // Consume the stream to trigger history recording.
      }

      // 3. Assert: Check that the final history was correctly consolidated.
      const history = chat.getHistoryTurns();

      // The history should contain the user's turn and ONE consolidated model turn.
      expect(history.length).toBe(2);

      const modelTurn = history[1].content;
      expect(modelTurn.role).toBe('model');

      // The model turn should have 3 distinct parts: the merged text, the function call, and the final text.
      expect(modelTurn?.parts?.length).toBe(3);
      expect(modelTurn?.parts![0].text).toBe('This is the first part.');
      expect(modelTurn.parts![1].functionCall).toBeDefined();
      expect(modelTurn.parts![2].text).toBe('This is the second part.');
    });
    it('repro: should not overwrite parallel tool calls when they arrive in separate streaming chunks', async () => {
      vi.mocked(mockConfig.isContextManagementEnabled).mockReturnValue(true);

      // 1. Mock the API to return parallel tool calls in separate chunks.
      const parallelCallsStream = (async function* () {
        yield {
          candidates: [
            {
              content: {
                role: 'model',
                parts: [{ functionCall: { name: 'tool_A' } }],
              },
            },
          ],
          functionCalls: [{ name: 'tool_A' }],
        } as unknown as GenerateContentResponse;
        yield {
          candidates: [
            {
              content: {
                role: 'model',
                parts: [{ functionCall: { name: 'tool_B' } }],
              },
              finishReason: 'STOP',
            },
          ],
          functionCalls: [{ name: 'tool_B' }],
        } as unknown as GenerateContentResponse;
      })();

      vi.mocked(mockContentGenerator.generateContentStream).mockResolvedValue(
        parallelCallsStream,
      );

      // 2. Action: Send a message and consume the stream to trigger history recording.
      const stream = await chat.sendMessageStream(
        { model: 'test-model' },
        'test parallel tools',
        'prompt-parallel-tools',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of stream) {
        // Consume
      }

      // 3. Assert: Check that the final history contains both function calls.
      const history = chat.getHistoryTurns();
      expect(history.length).toBe(2);

      const modelTurn = history[1].content;
      expect(modelTurn.role).toBe('model');
      expect(modelTurn.parts?.length).toBe(2);
      expect(modelTurn.parts![0].functionCall?.name).toBe('tool_A');
      expect(modelTurn.parts![1].functionCall?.name).toBe('tool_B');
    });
    it('repro: should not collide when multiple tool calls with the same name arrive in the same chunk', async () => {
      vi.mocked(mockConfig.isContextManagementEnabled).mockReturnValue(true);

      const sameNameStream = (async function* () {
        yield {
          candidates: [
            {
              content: {
                role: 'model',
                parts: [
                  { functionCall: { name: 'tool_X', args: { id: 1 } } },
                  { functionCall: { name: 'tool_X', args: { id: 2 } } },
                ],
              },
              finishReason: 'STOP',
            },
          ],
          functionCalls: [
            { name: 'tool_X', args: { id: 1 } },
            { name: 'tool_X', args: { id: 2 } },
          ],
        } as unknown as GenerateContentResponse;
      })();

      vi.mocked(mockContentGenerator.generateContentStream).mockResolvedValue(
        sameNameStream,
      );

      const stream = await chat.sendMessageStream(
        { model: 'test-model' },
        'test same name tools',
        'prompt-same-name',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of stream) {
        // Consume the stream to trigger history recording
      }

      const history = chat.getHistoryTurns();
      const modelTurn = history[1].content;
      expect(modelTurn.parts?.length).toBe(2);
      expect(modelTurn.parts![0].functionCall?.name).toBe('tool_X');
      expect(modelTurn.parts![0].functionCall?.args).toEqual({ id: 1 });
      expect(modelTurn.parts![1].functionCall?.name).toBe('tool_X');
      expect(modelTurn.parts![1].functionCall?.args).toEqual({ id: 2 });

      // If findIndex was used, both would likely point to index 0, and the second one might overwrite the first if consolidated incorrectly,
      // or they both might end up with the same callIndex and thus the same args in final assembly.
    });
    it('should preserve text parts that stream in the same chunk as a thought', async () => {
      // 1. Mock the API to return a single chunk containing both a thought and visible text.
      const mixedContentStream = (async function* () {
        yield {
          candidates: [
            {
              content: {
                role: 'model',
                parts: [
                  { thought: 'This is a thought.' },
                  { text: 'This is the visible text that should not be lost.' },
                ],
              },
              finishReason: 'STOP',
            },
          ],
        } as unknown as GenerateContentResponse;
      })();

      vi.mocked(mockContentGenerator.generateContentStream).mockResolvedValue(
        mixedContentStream,
      );

      // 2. Action: Send a message and fully consume the stream to trigger history recording.
      const stream = await chat.sendMessageStream(
        { model: 'test-model' },
        'test message',
        'prompt-id-mixed-chunk',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of stream) {
        // This loop consumes the stream.
      }

      // 3. Assert: Check the final state of the history.
      const history = chat.getHistoryTurns();

      // The history should contain two turns: the user's message and the model's response.
      expect(history.length).toBe(2);

      const modelTurn = history[1].content;
      expect(modelTurn.role).toBe('model');

      // CRUCIAL ASSERTION:
      // The buggy code would fail here, resulting in parts.length being 0.
      // The corrected code will pass, preserving the single visible text part.
      expect(modelTurn?.parts?.length).toBe(1);
      expect(modelTurn?.parts![0].text).toBe(
        'This is the visible text that should not be lost.',
      );
    });

    it('should succeed when a tool call is followed by an empty stream response', async () => {
      // 1. Setup: A history where the model has just made a function call.
      const initialHistory: HistoryTurn[] = [
        {
          id: '1',
          content: {
            role: 'user',
            parts: [{ text: 'Find a good Italian restaurant for me.' }],
          },
        },
        {
          id: '2',
          content: {
            role: 'model',
            parts: [
              {
                functionCall: {
                  name: 'find_restaurant',
                  args: { cuisine: 'Italian' },
                },
              },
            ],
          },
        },
      ];
      chat.setHistory(initialHistory);
      // 2. Mock the API to return an empty/thought-only stream.
      const emptyStreamResponse = (async function* () {
        yield {
          candidates: [
            {
              content: { role: 'model', parts: [{ thought: true }] },
              finishReason: 'STOP',
            },
          ],
        } as unknown as GenerateContentResponse;
      })();
      vi.mocked(mockContentGenerator.generateContentStream).mockResolvedValue(
        emptyStreamResponse,
      );

      // 3. Action: Send the function response back to the model and consume the stream.
      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.0-flash' },
        {
          functionResponse: {
            name: 'find_restaurant',
            response: { name: 'Vesuvio' },
          },
        },
        'prompt-id-stream-1',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      // 4. Assert: The stream processing should succeed.
      await expect(
        (async () => {
          for await (const _ of stream) {
            // This loop consumes the stream to trigger the internal logic.
          }
        })(),
      ).resolves.not.toThrow();

      // Verify history now ends with a successful model turn containing the empty parts array
      const lastTurn = chat.agentHistory.get()[chat.agentHistory.length - 1];
      expect(lastTurn.content.role).toBe('model');
      expect(lastTurn.content.parts).toEqual([]);
    });

    it('should succeed when there is a tool call without finish reason', async () => {
      // Setup: Stream with tool call but no finish reason
      const streamWithToolCall = (async function* () {
        yield {
          candidates: [
            {
              content: {
                role: 'model',
                parts: [
                  {
                    functionCall: {
                      name: 'test_function',
                      args: { param: 'value' },
                    },
                  },
                ],
              },
              // No finishReason
            },
          ],
        } as unknown as GenerateContentResponse;
      })();

      vi.mocked(mockContentGenerator.generateContentStream).mockResolvedValue(
        streamWithToolCall,
      );

      const stream = await chat.sendMessageStream(
        { model: 'test-model' },
        'test message',
        'prompt-id-1',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      // Should not throw an error
      await expect(
        (async () => {
          for await (const _ of stream) {
            // consume stream
          }
        })(),
      ).resolves.not.toThrow();
    });

    it('should preserve the un-responded user turn and partial response in history when InvalidStreamError is thrown (issue #161)', async () => {
      const initialHistoryLength = chat.agentHistory.length;

      // Setup: Stream with text but no finish reason and no tool call (will trigger InvalidStreamError)
      const streamWithoutFinishReason = (async function* () {
        yield {
          candidates: [
            {
              content: {
                role: 'model',
                parts: [{ text: 'some response' }],
              },
              // No finishReason
            },
          ],
        } as unknown as GenerateContentResponse;
      })();

      vi.mocked(mockContentGenerator.generateContentStream).mockResolvedValue(
        streamWithoutFinishReason,
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.0-flash' },
        'test message to roll back',
        'prompt-id-rollback',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      // Verify the user turn WAS added during sendMessageStream
      expect(chat.agentHistory.length).toBe(initialHistoryLength + 1);
      expect(chat.getHistory()[initialHistoryLength].parts?.[0]?.text).toBe(
        'test message to roll back',
      );

      await expect(
        (async () => {
          for await (const _ of stream) {
            // consume stream to trigger validation error
          }
        })(),
      ).rejects.toThrow(InvalidStreamError);

      // Continuation context is preserved (issue #161): the original
      // user prompt stays, followed by the restored model turn carrying
      // the interruption marker.
      expect(chat.agentHistory.length).toBe(initialHistoryLength + 2);
      const preservedTurns = chat.agentHistory.get();
      expect(
        preservedTurns[initialHistoryLength].content.parts?.[0]?.text,
      ).toBe('test message to roll back');
      expect(preservedTurns[initialHistoryLength + 1].content.role).toBe(
        'model',
      );
      expect(
        preservedTurns[initialHistoryLength + 1].content.parts?.[0]?.text,
      ).toContain(INTERRUPTED_RESPONSE_PLACEHOLDER);
    });

    it('should preserve function responses and matching model turn when empty stream response is received', async () => {
      // 1. Setup history ending with a model turn containing functionCall
      chat.agentHistory.push({
        id: 'model-turn-1',
        content: {
          role: 'model',
          parts: [
            {
              functionCall: {
                name: 'test_tool',
                args: {},
              },
            },
          ],
        },
      });

      const initialHistoryLength = chat.agentHistory.length;

      // Setup: Stream with empty parts
      const streamWithNoResponseText = (async function* () {
        yield {
          candidates: [
            {
              content: { role: 'model', parts: [] },
              finishReason: 'STOP',
            },
          ],
        } as unknown as GenerateContentResponse;
      })();

      vi.mocked(mockContentGenerator.generateContentStream).mockResolvedValue(
        streamWithNoResponseText,
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.0-flash' },
        [
          {
            functionResponse: {
              name: 'test_tool',
              response: { success: true },
            },
          },
        ],
        'prompt-id-function-response-rollback',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      // Verify the function response was added
      expect(chat.agentHistory.length).toBe(initialHistoryLength + 1);

      await expect(
        (async () => {
          for await (const _ of stream) {
            // consume
          }
        })(),
      ).resolves.not.toThrow();

      // Verify that history contains both the function response and the matched empty model response turn
      expect(chat.agentHistory.length).toBe(initialHistoryLength + 2);
      const turns = chat.agentHistory.get();
      expect(
        turns[turns.length - 2].content.parts?.[0]?.functionResponse,
      ).toBeDefined();
      expect(turns[turns.length - 1].content.role).toBe('model');
      expect(turns[turns.length - 1].content.parts).toEqual([]);
    });

    it('should not fuse the next user message into a preserved tool-response turn', async () => {
      // Regression: when a stream fails mid tool-loop the tool response is
      // deliberately preserved (see the test above), which leaves history
      // ending on a user turn. The user's next message was then coalesced into
      // that same turn as [functionResponse, text]. The model reads the
      // trailing text as a continuation of the tool result and completes the
      // sentence instead of answering it.
      chat.agentHistory.push({
        id: 'model-turn-1',
        content: {
          role: 'model',
          parts: [{ functionCall: { name: 'test_tool', args: {} } }],
        },
      });

      // 1. Tool response goes back, model returns nothing -> succeeds under Option 2.
      vi.mocked(mockContentGenerator.generateContentStream).mockResolvedValue(
        (async function* () {
          yield {
            candidates: [
              { content: { role: 'model', parts: [] }, finishReason: 'STOP' },
            ],
          } as unknown as GenerateContentResponse;
        })(),
      );

      const successfulStream = await chat.sendMessageStream(
        { model: 'm31a-2.0-flash' },
        [
          {
            functionResponse: {
              name: 'test_tool',
              response: { success: true },
            },
          },
        ],
        'prompt-id-fusion-setup',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      await expect(
        (async () => {
          for await (const _ of successfulStream) {
            // consume
          }
        })(),
      ).resolves.not.toThrow();

      // 2. The user types a brand new instruction.
      let capturedContents: Content[] = [];
      vi.mocked(mockContentGenerator.generateContentStream).mockImplementation(
        async (req) => {
          capturedContents = req.contents as Content[];
          return (async function* () {
            yield {
              candidates: [
                {
                  content: { role: 'model', parts: [{ text: 'ok' }] },
                  finishReason: 'STOP',
                },
              ],
            } as unknown as GenerateContentResponse;
          })();
        },
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.0-flash' },
        'are you done?',
        'prompt-id-fusion-check',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of stream) {
        // consume
      }

      const fusedTurn = capturedContents.find(
        (c) =>
          c.role === 'user' &&
          !!c.parts?.some((p) => !!p.functionResponse) &&
          !!c.parts?.some((p) => p.text?.includes('are you done?')),
      );
      expect(fusedTurn).toBeUndefined();
    });

    it('should not fuse the next user message into a cancelled tool response', async () => {
      // Same defect reached by a different trigger: cancelling a tool call
      // records its response via addHistory then returns without submitting,
      // leaving history on an unanswered user turn just like a stream failure.
      chat.agentHistory.push({
        id: 'model-turn-cancel',
        content: {
          role: 'model',
          parts: [
            { functionCall: { id: 'c1', name: 'run_shell_command', args: {} } },
          ],
        },
      });
      chat.addHistory({
        role: 'user',
        parts: [
          {
            functionResponse: {
              id: 'c1',
              name: 'run_shell_command',
              response: { error: '[Operation Cancelled]' },
            },
          },
        ],
      });

      let capturedContents: Content[] = [];
      vi.mocked(mockContentGenerator.generateContentStream).mockImplementation(
        async (req) => {
          capturedContents = req.contents as Content[];
          return (async function* () {
            yield {
              candidates: [
                {
                  content: { role: 'model', parts: [{ text: 'ok' }] },
                  finishReason: 'STOP',
                },
              ],
            } as unknown as GenerateContentResponse;
          })();
        },
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.0-flash' },
        "you're querying local database, I meant nprd",
        'prompt-id-cancel-fusion',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of stream) {
        // consume
      }

      const fusedCancelTurn = capturedContents.find(
        (c) =>
          c.role === 'user' &&
          !!c.parts?.some((p) => !!p.functionResponse) &&
          !!c.parts?.some((p) => p.text?.includes('I meant nprd')),
      );
      expect(fusedCancelTurn).toBeUndefined();
    });

    it('should close a dangling tool response restored from a resumed session', async () => {
      // The guard runs when a new user message arrives rather than when the
      // turn fails, so it does not depend on a placeholder having been
      // persisted. A session resumed from disk that ends on an unanswered tool
      // response is repaired on the next message just the same.
      chat.setHistory([
        { role: 'user', parts: [{ text: 'run the tests' }] },
        {
          role: 'model',
          parts: [
            { functionCall: { id: 'c1', name: 'run_shell_command', args: {} } },
          ],
        },
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                id: 'c1',
                name: 'run_shell_command',
                response: { output: 'ok' },
              },
            },
          ],
        },
      ]);

      let capturedContents: Content[] = [];
      vi.mocked(mockContentGenerator.generateContentStream).mockImplementation(
        async (req) => {
          capturedContents = req.contents as Content[];
          return (async function* () {
            yield {
              candidates: [
                {
                  content: { role: 'model', parts: [{ text: 'ok' }] },
                  finishReason: 'STOP',
                },
              ],
            } as unknown as GenerateContentResponse;
          })();
        },
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.0-flash' },
        'are you done?',
        'prompt-id-resumed-fusion',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of stream) {
        // consume
      }

      const fusedResumedTurn = capturedContents.find(
        (c) =>
          c.role === 'user' &&
          !!c.parts?.some((p) => !!p.functionResponse) &&
          !!c.parts?.some((p) => p.text?.includes('are you done?')),
      );
      expect(fusedResumedTurn).toBeUndefined();
    });

    it('should preserve mixed multimodal function responses during rollback when InvalidStreamError is thrown (regression)', async () => {
      // 1. Setup history ending with a model turn containing functionCall
      chat.agentHistory.push({
        id: 'model-turn-1',
        content: {
          role: 'model',
          parts: [
            {
              functionCall: {
                name: 'test_tool',
                args: {},
              },
            },
          ],
        },
      });

      const initialHistoryLength = chat.agentHistory.length;

      // Setup: Stream with empty parts
      const streamWithNoResponseText = (async function* () {
        yield {
          candidates: [
            {
              content: { role: 'model', parts: [] },
              finishReason: 'STOP',
            },
          ],
        } as unknown as GenerateContentResponse;
      })();

      vi.mocked(mockContentGenerator.generateContentStream).mockResolvedValue(
        streamWithNoResponseText,
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.0-flash' },
        [
          {
            functionResponse: {
              name: 'test_tool',
              response: { success: true },
            },
          },
          {
            fileData: {
              mimeType: 'image/png',
              fileUri: 'https://example.com/image.png',
            },
          },
        ],
        'prompt-id-mixed-multimodal-rollback',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      // Verify the function response was added
      expect(chat.agentHistory.length).toBe(initialHistoryLength + 1);

      await expect(
        (async () => {
          for await (const _ of stream) {
            // consume
          }
        })(),
      ).resolves.not.toThrow();

      // Verify that history contains both the function response and the matched empty model response turn
      expect(chat.agentHistory.length).toBe(initialHistoryLength + 2);
      const turns = chat.agentHistory.get();
      expect(
        turns[turns.length - 2].content.parts?.[0]?.functionResponse,
      ).toBeDefined();
      expect(
        turns[turns.length - 2].content.parts?.[1]?.fileData,
      ).toBeDefined();
      expect(turns[turns.length - 1].content.role).toBe('model');
      expect(turns[turns.length - 1].content.parts).toEqual([]);
    });

    it('should restore the lastPromptTokenCount baseline on history rollback when InvalidStreamError is thrown', async () => {
      // Establish an initial token count baseline
      const initialBaseline = chat.getLastPromptTokenCount();

      // Setup: Stream that yields usageMetadata updating token count and then throws an InvalidStreamError
      const streamWithUsageAndFailure = (async function* () {
        yield {
          candidates: [
            {
              content: {
                role: 'model',
                parts: [{ text: '' }],
              },
              finishReason: 'STOP',
            },
          ],
          usageMetadata: {
            promptTokenCount: initialBaseline + 500, // mock updated larger token count
            candidatesTokenCount: 10,
            totalTokenCount: initialBaseline + 510,
          },
        } as unknown as GenerateContentResponse;
      })();

      vi.mocked(mockContentGenerator.generateContentStream).mockResolvedValue(
        streamWithUsageAndFailure,
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.0-flash' },
        'test prompt for token baseline rollback',
        'prompt-id-baseline-rollback',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      await expect(
        (async () => {
          for await (const _ of stream) {
            // consume stream to trigger validation error
          }
        })(),
      ).rejects.toThrow(InvalidStreamError);

      // Verify that the prompt token count has been successfully restored to its initial baseline
      expect(chat.getLastPromptTokenCount()).toBe(initialBaseline);
    });

    it('should not write failed retry attempts to the chat recording service', async () => {
      const recordMessageSpy = vi.spyOn(
        chat.getChatRecordingService(),
        'recordMessage',
      );
      const recordSyntheticMessageSpy = vi.spyOn(
        chat.getChatRecordingService(),
        'recordSyntheticMessage',
      );

      await chat.initialize();

      // Attempt 1: returns invalid stream (triggering InvalidStreamError)
      vi.mocked(mockContentGenerator.generateContentStream)
        .mockImplementationOnce(async () =>
          (async function* () {
            yield {
              candidates: [
                {
                  content: { role: 'model', parts: [{ text: '' }] },
                  finishReason: 'STOP',
                },
              ],
            } as unknown as GenerateContentResponse;
          })(),
        )
        // Attempt 2: returns a valid response
        .mockImplementationOnce(async () =>
          (async function* () {
            yield {
              candidates: [
                {
                  content: {
                    role: 'model',
                    parts: [{ text: 'successful retry response' }],
                  },
                  finishReason: 'STOP',
                },
              ],
            } as unknown as GenerateContentResponse;
          })(),
        );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.0-flash' },
        'test prompt for recording deferral',
        'prompt-id-recording-deferral',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      for await (const _ of stream) {
        // consume stream completely
      }

      // 1. The execution was successful, and final history turn has the correct text
      const lastHistoryTurn =
        chat.agentHistory.get()[chat.agentHistory.length - 1];
      expect(lastHistoryTurn.content.parts?.[0]?.text).toBe(
        'successful retry response',
      );

      // 2. The failed attempt was never recorded as a canonical completed
      // message. With incremental turn persistence it exists only as a
      // superseded attempt record; the successful attempt completes the
      // single canonical message (recordMessage is no longer used for
      // model turns — completion goes through completeAssistantTurn).
      const modelRecordCalls = recordMessageSpy.mock.calls.filter((call) => {
        const payload = call[0];
        return (
          typeof payload === 'object' &&
          payload !== null &&
          payload.type === 'm31a'
        );
      });
      expect(modelRecordCalls.length).toBe(0);
      expect(recordSyntheticMessageSpy).not.toHaveBeenCalled();

      const attempts = chat
        .getChatRecordingService()
        .getAssistantAttempts(lastHistoryTurn.id);
      expect(attempts.map((a) => a.status)).toEqual([
        'superseded',
        'completed',
      ]);
      expect(attempts[1].content).toBe('successful retry response');

      const canonicalMessages = (
        chat.getChatRecordingService().getConversation()?.messages ?? []
      ).filter((m) => m.id === lastHistoryTurn.id);
      expect(canonicalMessages).toHaveLength(1);
      expect(canonicalMessages[0].type).toBe('m31a');
      if (canonicalMessages[0].type === 'm31a') {
        expect(canonicalMessages[0].content).toBe('successful retry response');
        expect(canonicalMessages[0].turnStatus).toBe('completed');
      }

      recordMessageSpy.mockRestore();
      recordSyntheticMessageSpy.mockRestore();
    });

    it('should not record thoughts or usage metadata to chatRecordingService from failed stream attempts', async () => {
      const recordThoughtSpy = vi.spyOn(
        chat.getChatRecordingService(),
        'recordThought',
      );
      const recordMessageTokensSpy = vi.spyOn(
        chat.getChatRecordingService(),
        'recordMessageTokens',
      );

      // Attempt 1: returns invalid stream with thoughts and usage metadata (triggering InvalidStreamError)
      vi.mocked(mockContentGenerator.generateContentStream)
        .mockImplementationOnce(async () =>
          (async function* () {
            yield {
              candidates: [
                {
                  content: {
                    role: 'model',
                    parts: [
                      {
                        thought: true,
                        text: '**Stale subject** Stale description',
                      },
                    ],
                  },
                  finishReason: 'STOP',
                },
              ],
              usageMetadata: {
                promptTokenCount: 1000,
                candidatesTokenCount: 50,
                totalTokenCount: 1050,
              },
            } as unknown as GenerateContentResponse;
          })(),
        )
        // Attempt 2: returns a valid response with separate thoughts and usage metadata
        .mockImplementationOnce(async () =>
          (async function* () {
            yield {
              candidates: [
                {
                  content: {
                    role: 'model',
                    parts: [
                      {
                        thought: true,
                        text: '**Fresh subject** Fresh description',
                      },
                      { text: 'successful retry response' },
                    ],
                  },
                  finishReason: 'STOP',
                },
              ],
              usageMetadata: {
                promptTokenCount: 2000,
                candidatesTokenCount: 100,
                totalTokenCount: 2100,
              },
            } as unknown as GenerateContentResponse;
          })(),
        );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.0-flash' },
        'test prompt for metadata deferral',
        'prompt-id-metadata-deferral',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      for await (const _ of stream) {
        // consume stream completely
      }

      // Verify that recordThought was NOT called with the first (failed) attempt's thoughts
      expect(recordThoughtSpy).toHaveBeenCalledTimes(1);
      expect(recordThoughtSpy).toHaveBeenCalledWith({
        subject: 'Fresh subject',
        description: 'Fresh description',
      });
      expect(recordThoughtSpy).not.toHaveBeenCalledWith({
        subject: 'Stale subject',
        description: 'Stale description',
      });

      // Verify that recordMessageTokens was only called with the second (successful) attempt's metadata
      expect(recordMessageTokensSpy).toHaveBeenCalledTimes(1);
      expect(recordMessageTokensSpy).toHaveBeenCalledWith({
        promptTokenCount: 2000,
        candidatesTokenCount: 100,
        totalTokenCount: 2100,
      });

      // Verify that the prompt token count is correct
      expect(chat.getLastPromptTokenCount()).toBe(2000);

      recordThoughtSpy.mockRestore();
      recordMessageTokensSpy.mockRestore();
    });

    it('should sync the chat recording service on history preservation when InvalidStreamError is thrown', async () => {
      const initialHistoryLength = chat.agentHistory.length;
      const updateSpy = vi.spyOn(
        chat.getChatRecordingService(),
        'updateMessagesFromHistory',
      );

      // Setup: Stream with text but no finish reason and no tool call (will trigger InvalidStreamError)
      const streamWithoutFinishReason = (async function* () {
        yield {
          candidates: [
            {
              content: {
                role: 'model',
                parts: [{ text: 'some response' }],
              },
              // No finishReason
            },
          ],
        } as unknown as GenerateContentResponse;
      })();

      vi.mocked(mockContentGenerator.generateContentStream).mockResolvedValue(
        streamWithoutFinishReason,
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.0-flash' },
        'test disk sync rollback',
        'prompt-id-rollback-sync',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      await expect(
        (async () => {
          for await (const _ of stream) {
            // consume stream to trigger validation error
          }
        })(),
      ).rejects.toThrow(InvalidStreamError);

      // The user prompt and restored interrupted model turn are preserved
      // in history (issue #161) and synced to the recording service.
      expect(chat.agentHistory.length).toBe(initialHistoryLength + 2);
      // Verify chatRecordingService.updateMessagesFromHistory was called to sync the disk
      expect(updateSpy).toHaveBeenCalled();

      updateSpy.mockRestore();
    });

    it('should preserve the un-responded user turn and partial response in history when the stream is aborted/cancelled (issue #161)', async () => {
      const initialHistoryLength = chat.agentHistory.length;
      const abortController = new AbortController();

      // Setup: Stream that aborts/fails mid-generation
      const streamWithAbort = (async function* () {
        yield {
          candidates: [
            {
              content: {
                role: 'model',
                parts: [{ text: 'some text' }],
              },
            },
          ],
        } as unknown as GenerateContentResponse;
        abortController.abort();
        throw new Error('User aborted a request.');
      })();

      vi.mocked(mockContentGenerator.generateContentStream).mockResolvedValue(
        streamWithAbort,
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.0-flash' },
        'test abort message',
        'prompt-id-abort',
        abortController.signal,
        LlmRole.MAIN,
      );

      await expect(
        (async () => {
          for await (const _ of stream) {
            // consume stream to trigger abort error
          }
        })(),
      ).rejects.toThrow();

      // The user prompt is preserved with the received partial text and
      // interruption marker (issue #161), not rolled back.
      expect(chat.agentHistory.length).toBe(initialHistoryLength + 2);
      const abortTurns = chat.agentHistory.get();
      const abortMarkerText =
        abortTurns[initialHistoryLength + 1].content.parts?.[0]?.text ?? '';
      expect(abortMarkerText).toContain('some text');
      expect(abortMarkerText).toContain('(cause: cancelled');
    });

    it('should preserve the un-responded user turn and partial response in history when stream consumption is broken out of early (issue #161)', async () => {
      const initialHistoryLength = chat.agentHistory.length;

      // Setup: A multi-chunk stream that would succeed if fully consumed
      const activeStream = (async function* () {
        yield {
          candidates: [
            {
              content: {
                role: 'model',
                parts: [{ text: 'chunk 1' }],
              },
            },
          ],
        } as unknown as GenerateContentResponse;
        yield {
          candidates: [
            {
              content: {
                role: 'model',
                parts: [{ text: 'chunk 2' }],
              },
              finishReason: 'STOP',
            },
          ],
        } as unknown as GenerateContentResponse;
      })();

      vi.mocked(mockContentGenerator.generateContentStream).mockResolvedValue(
        activeStream,
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.0-flash' },
        'test early exit message',
        'prompt-id-early-exit',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      // Verify the user turn WAS added during sendMessageStream
      expect(chat.agentHistory.length).toBe(initialHistoryLength + 1);

      // Consume only the first chunk and break out of the loop early!
      for await (const chunk of stream) {
        expect(chunk.type).toBe(StreamEventType.CHUNK);
        break; // Trigger early exit, calling generator.return() under the hood
      }

      // The user prompt and the chunk received before the early exit are
      // preserved with an interruption marker (issue #161).
      expect(chat.agentHistory.length).toBe(initialHistoryLength + 2);
      const earlyExitTurns = chat.agentHistory.get();
      const earlyExitMarkerText =
        earlyExitTurns[initialHistoryLength + 1].content.parts?.[0]?.text ?? '';
      expect(earlyExitMarkerText).toContain('chunk 1');
      expect(earlyExitMarkerText).toContain(INTERRUPTED_RESPONSE_PLACEHOLDER);
    });

    it('should preserve the entire multi-turn request including function responses when a continuation stream is aborted/cancelled (issue #161)', async () => {
      const initialHistoryLength = chat.agentHistory.length;
      const abortController = new AbortController();

      // 1. Send the first message of the prompt. This will succeed and register prompt-id-multi-turn-abort.
      const streamFirst = (async function* () {
        yield {
          candidates: [
            {
              content: {
                role: 'model',
                parts: [{ text: 'model first response' }],
              },
              finishReason: 'STOP',
            },
          ],
        } as unknown as GenerateContentResponse;
      })();
      vi.mocked(mockContentGenerator.generateContentStream).mockResolvedValue(
        streamFirst,
      );

      const s1 = await chat.sendMessageStream(
        { model: 'm31a-2.0-flash' },
        'user original prompt',
        'prompt-id-multi-turn-abort',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of s1) {
        // consume the stream
      }

      // Expect history to contain: user, model
      expect(chat.agentHistory.length).toBe(initialHistoryLength + 2);

      // 2. Send a continuation (functionResponse), which is cancelled mid-stream.
      const streamSecond = (async function* () {
        yield {
          candidates: [
            {
              content: {
                role: 'model',
                parts: [{ text: 'partial model response before abort' }],
              },
            },
          ],
        } as unknown as GenerateContentResponse;
        abortController.abort();
        throw new Error('User aborted a continuation stream.');
      })();
      vi.mocked(mockContentGenerator.generateContentStream).mockResolvedValue(
        streamSecond,
      );

      const s2 = await chat.sendMessageStream(
        { model: 'm31a-2.0-flash' },
        [
          {
            functionResponse: {
              id: 'call_id_1',
              name: 'my_tool',
              response: { result: 'success' },
            },
          },
        ],
        'prompt-id-multi-turn-abort',
        abortController.signal,
        LlmRole.MAIN,
      );

      await expect(
        (async () => {
          for await (const _ of s2) {
            // consume the stream to trigger abort
          }
        })(),
      ).rejects.toThrow();

      // The whole prompt series is preserved (issue #161): original user
      // prompt, first model response, completed function response, and
      // the aborted continuation's partial text with interruption marker.
      // Completed tool results stay in history exactly once and are not
      // replayed as new executions.
      expect(chat.agentHistory.length).toBe(initialHistoryLength + 4);
      const seriesTurns = chat.agentHistory.get();
      expect(seriesTurns[initialHistoryLength].content.parts?.[0]?.text).toBe(
        'user original prompt',
      );
      const responsePartCount = seriesTurns
        .flatMap((t) => t.content.parts ?? [])
        .filter((p) => !!p.functionResponse).length;
      expect(responsePartCount).toBe(1);
      const seriesMarkerText =
        seriesTurns[initialHistoryLength + 3].content.parts?.[0]?.text ?? '';
      expect(seriesMarkerText).toContain('partial model response before abort');
      expect(seriesMarkerText).toContain('(cause: cancelled');
    });

    it('should preserve the un-responded user turn in history when an ApiError is thrown (issue #161)', async () => {
      const initialHistoryLength = chat.agentHistory.length;

      // Setup: Stream that throws a standard API error
      vi.mocked(mockContentGenerator.generateContentStream).mockRejectedValue(
        new Error('API rate limit reached'),
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.0-flash' },
        'test api error message',
        'prompt-id-api-error',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      await expect(
        (async () => {
          for await (const _ of stream) {
            // consume stream
          }
        })(),
      ).rejects.toThrow('API rate limit reached');

      // The user prompt is preserved with a placeholder model turn
      // carrying the provider error as its interruption cause.
      expect(chat.agentHistory.length).toBe(initialHistoryLength + 2);
      const apiErrorTurns = chat.agentHistory.get();
      const apiErrorMarkerText =
        apiErrorTurns[initialHistoryLength + 1].content.parts?.[0]?.text ?? '';
      expect(apiErrorMarkerText).toContain(INTERRUPTED_RESPONSE_PLACEHOLDER);
      expect(apiErrorMarkerText).toContain('API rate limit reached');
    });

    it('should throw InvalidStreamError when no tool call and no finish reason', async () => {
      // Setup: Stream with text but no finish reason and no tool call
      const streamWithoutFinishReason = (async function* () {
        yield {
          candidates: [
            {
              content: {
                role: 'model',
                parts: [{ text: 'some response' }],
              },
              // No finishReason
            },
          ],
        } as unknown as GenerateContentResponse;
      })();

      vi.mocked(mockContentGenerator.generateContentStream).mockResolvedValue(
        streamWithoutFinishReason,
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.0-flash' },
        'test message',
        'prompt-id-1',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      await expect(
        (async () => {
          for await (const _ of stream) {
            // consume stream
          }
        })(),
      ).rejects.toThrow(InvalidStreamError);
    });

    it('should retry when no tool call and empty response text, and succeed if a retry succeeds', async () => {
      vi.mocked(mockContentGenerator.generateContentStream)
        .mockImplementationOnce(async () =>
          // First attempt: finish reason is present, but the stream has no
          // non-thought text, which is NO_RESPONSE_TEXT.
          (async function* () {
            yield {
              candidates: [
                {
                  content: {
                    role: 'model',
                    parts: [{ thought: true, text: 'thinking...' }],
                  },
                  finishReason: 'STOP',
                },
              ],
            } as unknown as GenerateContentResponse;
          })(),
        )
        .mockImplementationOnce(async () =>
          // Second attempt: succeeds
          (async function* () {
            yield {
              candidates: [
                {
                  content: {
                    role: 'model',
                    parts: [{ text: 'valid response after retry' }],
                  },
                  finishReason: 'STOP',
                },
              ],
            } as unknown as GenerateContentResponse;
          })(),
        );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.0-flash' },
        'test message',
        'prompt-id-1',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      const chunks: GenerateContentResponse[] = [];
      for await (const chunk of stream) {
        if (chunk.type === StreamEventType.CHUNK) {
          chunks.push(chunk.value);
        }
      }

      expect(mockContentGenerator.generateContentStream).toHaveBeenCalledTimes(
        2,
      );
      expect(mockLogContentRetry).toHaveBeenCalledTimes(1);
      expect(mockLogContentRetryFailure).not.toHaveBeenCalled();
      expect(chunks.length).toBe(2);
      expect(chunks[0].candidates?.[0]?.content?.parts?.[0]?.thought).toBe(
        true,
      );
      expect(chunks[1].candidates?.[0]?.content?.parts?.[0]?.text).toBe(
        'valid response after retry',
      );
    });

    it('should retry when no tool call and empty response text, and throw InvalidStreamError after exhausting retries', async () => {
      vi.mocked(mockContentGenerator.generateContentStream).mockImplementation(
        async () =>
          // All attempts return empty response text
          (async function* () {
            yield {
              candidates: [
                {
                  content: {
                    role: 'model',
                    parts: [{ thought: true, text: 'thinking...' }],
                  },
                  finishReason: 'STOP',
                },
              ],
            } as unknown as GenerateContentResponse;
          })(),
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.0-flash' },
        'test message',
        'prompt-id-1',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      await expect(
        (async () => {
          for await (const _ of stream) {
            // consume stream
          }
        })(),
      ).rejects.toThrow(InvalidStreamError);

      expect(mockContentGenerator.generateContentStream).toHaveBeenCalledTimes(
        4,
      );
      expect(mockLogContentRetry).toHaveBeenCalledTimes(3);
      expect(mockLogContentRetryFailure).toHaveBeenCalledTimes(1);
    });

    it('should succeed when there is finish reason and response text', async () => {
      // Setup: Stream with both finish reason and text content
      const validStream = (async function* () {
        yield {
          candidates: [
            {
              content: {
                role: 'model',
                parts: [{ text: 'valid response' }],
              },
              finishReason: 'STOP',
            },
          ],
        } as unknown as GenerateContentResponse;
      })();

      vi.mocked(mockContentGenerator.generateContentStream).mockResolvedValue(
        validStream,
      );

      const stream = await chat.sendMessageStream(
        { model: 'test-model' },
        'test message',
        'prompt-id-1',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      // Should not throw an error
      await expect(
        (async () => {
          for await (const _ of stream) {
            // consume stream
          }
        })(),
      ).resolves.not.toThrow();
    });

    it('should throw InvalidStreamError when finishReason is MALFORMED_FUNCTION_CALL', async () => {
      // Setup: Stream with MALFORMED_FUNCTION_CALL finish reason and empty response
      const streamWithMalformedFunctionCall = (async function* () {
        yield {
          candidates: [
            {
              content: {
                role: 'model',
                parts: [], // Empty parts
              },
              finishReason: 'MALFORMED_FUNCTION_CALL',
            },
          ],
        } as unknown as GenerateContentResponse;
      })();

      vi.mocked(mockContentGenerator.generateContentStream).mockResolvedValue(
        streamWithMalformedFunctionCall,
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.5-pro' },
        'test',
        'prompt-id-malformed',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      // Should throw an error
      await expect(
        (async () => {
          for await (const _ of stream) {
            // consume stream
          }
        })(),
      ).rejects.toThrow(InvalidStreamError);
    });

    it('should retry when finishReason is MALFORMED_FUNCTION_CALL', async () => {
      // 1. Mock the API to fail once with MALFORMED_FUNCTION_CALL, then succeed.
      vi.mocked(mockContentGenerator.generateContentStream)
        .mockImplementationOnce(async () =>
          (async function* () {
            yield {
              candidates: [
                {
                  content: { parts: [], role: 'model' },
                  finishReason: 'MALFORMED_FUNCTION_CALL',
                },
              ],
            } as unknown as GenerateContentResponse;
          })(),
        )
        .mockImplementationOnce(async () =>
          // Second attempt succeeds
          (async function* () {
            yield {
              candidates: [
                {
                  content: { parts: [{ text: 'Success after retry' }] },
                  finishReason: 'STOP',
                },
              ],
            } as unknown as GenerateContentResponse;
          })(),
        );

      // 2. Send a message
      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.5-pro' },
        'test retry',
        'prompt-id-retry-malformed',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      const events: StreamEvent[] = [];
      for await (const event of stream) {
        events.push(event);
      }

      // 3. Assertions
      // Should be called twice (initial + retry)
      expect(mockContentGenerator.generateContentStream).toHaveBeenCalledTimes(
        2,
      );

      // Check for a retry event
      expect(events.some((e) => e.type === StreamEventType.RETRY)).toBe(true);

      // Check for the successful content chunk
      expect(
        events.some(
          (e) =>
            e.type === StreamEventType.CHUNK &&
            e.value.candidates?.[0]?.content?.parts?.[0]?.text ===
              'Success after retry',
        ),
      ).toBe(true);
    });

    it('should throw InvalidStreamError with type MAX_TOKENS_EXCEEDED when finishReason is MAX_TOKENS and text is empty', async () => {
      vi.mocked(mockContentGenerator.generateContentStream).mockImplementation(
        async () =>
          (async function* () {
            yield {
              candidates: [
                {
                  content: { role: 'model', parts: [] },
                  finishReason: 'MAX_TOKENS',
                },
              ],
            } as unknown as GenerateContentResponse;
          })(),
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.5-pro' },
        'test',
        'prompt-id-max-tokens',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      let error: unknown;
      try {
        const chunks = [];
        for await (const chunk of stream) {
          chunks.push(chunk);
        }
      } catch (err) {
        error = err;
      }
      expect(error).toBeInstanceOf(InvalidStreamError);
      expect((error as InvalidStreamError).type).toBe('MAX_TOKENS_EXCEEDED');
    });

    it('should throw InvalidStreamError with type THINKING_ONLY_RESPONSE when response contains thoughts but text is empty', async () => {
      vi.mocked(mockContentGenerator.generateContentStream).mockImplementation(
        async () =>
          (async function* () {
            yield {
              candidates: [
                {
                  content: {
                    role: 'model',
                    parts: [{ thought: true, text: 'thinking...' }],
                  },
                  finishReason: 'STOP',
                },
              ],
            } as unknown as GenerateContentResponse;
          })(),
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.5-pro' },
        'test',
        'prompt-id-thoughts-only',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      let error: unknown;
      try {
        const chunks = [];
        for await (const chunk of stream) {
          chunks.push(chunk);
        }
      } catch (err) {
        error = err;
      }
      expect(error).toBeInstanceOf(InvalidStreamError);
      expect((error as InvalidStreamError).type).toBe('THINKING_ONLY_RESPONSE');
    });

    it('should throw InvalidStreamError when response consists only of zero-width or invisible characters', async () => {
      vi.mocked(mockContentGenerator.generateContentStream).mockImplementation(
        async () =>
          (async function* () {
            yield {
              candidates: [
                {
                  content: {
                    role: 'model',
                    parts: [{ text: '\u200B\uFEFF\u200D' }],
                  },
                  finishReason: 'STOP',
                },
              ],
            } as unknown as GenerateContentResponse;
          })(),
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.5-pro' },
        'test',
        'prompt-id-invisible-only',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      let error: unknown;
      try {
        for await (const _ of stream) {
          // consume
        }
      } catch (err) {
        error = err;
      }
      expect(error).toBeInstanceOf(InvalidStreamError);
      expect((error as InvalidStreamError).type).toBe('NO_RESPONSE_TEXT');
    });

    it('should throw InvalidStreamError when response consists only of HTML or Markdown comment blocks', async () => {
      vi.mocked(mockContentGenerator.generateContentStream).mockImplementation(
        async () =>
          (async function* () {
            yield {
              candidates: [
                {
                  content: {
                    role: 'model',
                    parts: [{ text: '<!-- invisible comment -->' }],
                  },
                  finishReason: 'STOP',
                },
              ],
            } as unknown as GenerateContentResponse;
          })(),
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.5-pro' },
        'test',
        'prompt-id-comments-only',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      let error: unknown;
      try {
        for await (const _ of stream) {
          // consume
        }
      } catch (err) {
        error = err;
      }
      expect(error).toBeInstanceOf(InvalidStreamError);
      expect((error as InvalidStreamError).type).toBe('NO_RESPONSE_TEXT');
    });

    it('should call generateContentStream with the correct parameters', async () => {
      const response = (async function* () {
        yield {
          candidates: [
            {
              content: {
                parts: [{ text: 'response' }],
                role: 'model',
              },
              finishReason: 'STOP',
              index: 0,
              safetyRatings: [],
            },
          ],
          text: () => 'response',
          usageMetadata: {
            promptTokenCount: 42,
            candidatesTokenCount: 15,
            totalTokenCount: 57,
          },
        } as unknown as GenerateContentResponse;
      })();
      vi.mocked(mockContentGenerator.generateContentStream).mockResolvedValue(
        response,
      );

      const stream = await chat.sendMessageStream(
        { model: 'test-model' },
        'hello',
        'prompt-id-1',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of stream) {
        // consume stream
      }

      expect(mockContentGenerator.generateContentStream).toHaveBeenCalledWith(
        {
          model: 'test-model',
          contents: [
            {
              role: 'user',
              parts: [{ text: 'hello' }],
            },
          ],
          config: {
            systemInstruction: '',
            tools: [],
            temperature: 0,
            thinkingConfig: {
              thinkingBudget: DEFAULT_THINKING_MODE,
            },
            abortSignal: expect.any(AbortSignal),
          },
        },
        'prompt-id-1',
        LlmRole.MAIN,
      );
    });

    it('should send an explicit model unchanged', async () => {
      vi.mocked(mockContentGenerator.generateContentStream).mockResolvedValue(
        (async function* () {
          yield {
            candidates: [
              {
                content: { parts: [{ text: 'response' }], role: 'model' },
                finishReason: 'STOP',
              },
            ],
          } as unknown as GenerateContentResponse;
        })(),
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-3.8-flash' },
        'hello',
        'prompt-id-explicit-flash',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of stream) {
        // consume stream
      }

      expect(mockContentGenerator.generateContentStream).toHaveBeenCalledWith(
        expect.objectContaining({ model: 'm31a-3.8-flash' }),
        'prompt-id-explicit-flash',
        LlmRole.MAIN,
      );
    });

    it('should use thinkingLevel and remove thinkingBudget for m31a-3 models', async () => {
      const response = (async function* () {
        yield {
          candidates: [
            {
              content: { parts: [{ text: 'response' }], role: 'model' },
              finishReason: 'STOP',
            },
          ],
        } as unknown as GenerateContentResponse;
      })();
      vi.mocked(mockContentGenerator.generateContentStream).mockResolvedValue(
        response,
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-3-test-only-model-string-for-testing' },
        'hello',
        'prompt-id-thinking-level',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of stream) {
        // consume stream
      }

      expect(mockContentGenerator.generateContentStream).toHaveBeenCalledWith(
        expect.objectContaining({
          model: 'm31a-3-test-only-model-string-for-testing',
          config: expect.objectContaining({
            thinkingConfig: {
              thinkingBudget: undefined,
              thinkingLevel: ThinkingLevel.HIGH,
            },
          }),
        }),
        'prompt-id-thinking-level',
        LlmRole.MAIN,
      );
    });

    it('should use thinkingBudget and remove thinkingLevel for non-m31a-3 models', async () => {
      const response = (async function* () {
        yield {
          candidates: [
            {
              content: { parts: [{ text: 'response' }], role: 'model' },
              finishReason: 'STOP',
            },
          ],
        } as unknown as GenerateContentResponse;
      })();
      vi.mocked(mockContentGenerator.generateContentStream).mockResolvedValue(
        response,
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.0-flash' },
        'hello',
        'prompt-id-thinking-budget',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of stream) {
        // consume stream
      }

      expect(mockContentGenerator.generateContentStream).toHaveBeenCalledWith(
        expect.objectContaining({
          model: 'm31a-2.0-flash',
          config: expect.objectContaining({
            thinkingConfig: {
              thinkingBudget: 8192,
              thinkingLevel: undefined,
            },
          }),
        }),
        'prompt-id-thinking-budget',
        LlmRole.MAIN,
      );
    });

    it('should flush transcript before tool dispatch for pure tool call with no text or thoughts', async () => {
      const pureToolCallStream = (async function* () {
        yield {
          candidates: [
            {
              content: {
                role: 'model',
                parts: [
                  {
                    functionCall: {
                      name: 'read_file',
                      args: { path: 'test.py' },
                    },
                  },
                ],
              },
            },
          ],
        } as unknown as GenerateContentResponse;
      })();

      vi.mocked(mockContentGenerator.generateContentStream).mockResolvedValue(
        pureToolCallStream,
      );

      const { default: fs } = await import('node:fs');
      const appendFileSync = vi.mocked(fs.appendFileSync);
      const writeCountBefore = appendFileSync.mock.calls.length;

      await chat.initialize();

      const stream = await chat.sendMessageStream(
        { model: 'test-model' },
        'analyze test.py',
        'prompt-id-pure-tool-flush',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of stream) {
        // consume
      }

      const newWrites = appendFileSync.mock.calls.slice(writeCountBefore);
      expect(newWrites.length).toBeGreaterThan(0);

      const m31aWrite = newWrites.find((w) => {
        try {
          const data = JSON.parse(w[1] as string);
          return data.type === 'm31a';
        } catch {
          return false;
        }
      });

      expect(m31aWrite).toBeDefined();
    });

    it('should accept a completely empty response without throwing NO_RESPONSE_TEXT if the input is a tool response (isOriginalFunctionResponse is true)', async () => {
      // Mock an empty stream response with no text/thoughts
      const responseStream = (async function* () {
        yield {
          candidates: [
            {
              content: {
                role: 'model',
                parts: [],
              },
              finishReason: 'STOP',
            },
          ],
        } as unknown as GenerateContentResponse;
      })();
      vi.mocked(mockContentGenerator.generateContentStream).mockResolvedValue(
        responseStream,
      );

      // We send a functionResponse message so that isOriginalFunctionResponse is true
      const stream = await chat.sendMessageStream(
        { model: 'test-model' },
        [
          {
            functionResponse: {
              name: 'edit_file',
              response: { success: true },
            },
          },
        ],
        'prompt-id-empty-tool-response',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      let error: unknown = undefined;
      try {
        for await (const _ of stream) {
          // consume
        }
      } catch (err) {
        error = err;
      }

      // It should NOT throw InvalidStreamError NO_RESPONSE_TEXT
      expect(error).toBeUndefined();
    });
  });

  describe('addHistory', () => {
    it('should add a new content item to the history', () => {
      const newTurn: HistoryTurn = {
        id: '1',
        content: {
          role: 'user',
          parts: [{ text: 'A new message' }],
        },
      };
      chat.addHistory(newTurn);
      const history = chat.getHistoryTurns();
      expect(history.length).toBe(1);
      expect(history[0]).toEqual(newTurn);
    });

    it('should add multiple items correctly', () => {
      const turn1: HistoryTurn = {
        id: '1',
        content: {
          role: 'user',
          parts: [{ text: 'Message 1' }],
        },
      };
      const turn2: HistoryTurn = {
        id: '2',
        content: {
          role: 'model',
          parts: [{ text: 'Message 2' }],
        },
      };
      chat.addHistory(turn1);
      chat.addHistory(turn2);
      const history = chat.getHistoryTurns();
      expect(history.length).toBe(2);
      expect(history[0]).toEqual(turn1);
      expect(history[1]).toEqual(turn2);
    });
  });

  describe('sendMessageStream with retries', () => {
    it('should yield a RETRY event when an invalid stream is encountered', async () => {
      // ARRANGE: Mock the stream to fail once, then succeed.
      vi.mocked(mockContentGenerator.generateContentStream)
        .mockImplementationOnce(async () =>
          // First attempt: An invalid stream with an empty text part.
          (async function* () {
            yield {
              candidates: [{ content: { parts: [{ text: '' }] } }],
            } as unknown as GenerateContentResponse;
          })(),
        )
        .mockImplementationOnce(async () =>
          // Second attempt (the retry): A minimal valid stream.
          (async function* () {
            yield {
              candidates: [
                {
                  content: { parts: [{ text: 'Success' }] },
                  finishReason: 'STOP',
                },
              ],
            } as unknown as GenerateContentResponse;
          })(),
        );

      // ACT: Send a message and collect all events from the stream.
      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.0-flash' },
        'test message',
        'prompt-id-yield-retry',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      const events: StreamEvent[] = [];
      for await (const event of stream) {
        events.push(event);
      }

      // ASSERT: Check that a RETRY event was present in the stream's output.
      const retryEvent = events.find((e) => e.type === StreamEventType.RETRY);

      expect(retryEvent).toBeDefined();
      expect(retryEvent?.type).toBe(StreamEventType.RETRY);
    });
    it('should retry on invalid content, succeed, and report metrics', async () => {
      // Use mockImplementationOnce to provide a fresh, promise-wrapped generator for each attempt.
      vi.mocked(mockContentGenerator.generateContentStream)
        .mockImplementationOnce(async () =>
          // First call returns an invalid stream
          (async function* () {
            yield {
              candidates: [{ content: { parts: [{ text: '' }] } }], // Invalid empty text part
            } as unknown as GenerateContentResponse;
          })(),
        )
        .mockImplementationOnce(async () =>
          // Second call returns a valid stream
          (async function* () {
            yield {
              candidates: [
                {
                  content: { parts: [{ text: 'Successful response' }] },
                  finishReason: 'STOP',
                },
              ],
            } as unknown as GenerateContentResponse;
          })(),
        );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.0-flash' },
        'test',
        'prompt-id-retry-success',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      const chunks: StreamEvent[] = [];
      for await (const chunk of stream) {
        chunks.push(chunk);
      }

      // Assertions
      expect(mockLogContentRetry).toHaveBeenCalledTimes(1);
      expect(mockLogContentRetryFailure).not.toHaveBeenCalled();
      expect(mockContentGenerator.generateContentStream).toHaveBeenCalledTimes(
        2,
      );

      // Check for a retry event
      expect(chunks.some((c) => c.type === StreamEventType.RETRY)).toBe(true);

      // Check for the successful content chunk
      expect(
        chunks.some(
          (c) =>
            c.type === StreamEventType.CHUNK &&
            c.value.candidates?.[0]?.content?.parts?.[0]?.text ===
              'Successful response',
        ),
      ).toBe(true);

      // Check that history was recorded correctly once, with no duplicates.
      const history = chat.getHistory();
      expect(history.length).toBe(2);
      expect(history[0]).toEqual({
        role: 'user',
        parts: [{ text: 'test' }],
      });
      expect(history[1]).toEqual({
        role: 'model',
        parts: [{ text: 'Successful response' }],
      });

      // Verify that token counting is not called when usageMetadata is missing
      expect(uiTelemetryService.setLastPromptTokenCount).not.toHaveBeenCalled();
    });

    it('should set temperature to 1 on retry', async () => {
      // Use mockImplementationOnce to provide a fresh, promise-wrapped generator for each attempt.
      vi.mocked(mockContentGenerator.generateContentStream)
        .mockImplementationOnce(async () =>
          // First call returns an invalid stream
          (async function* () {
            yield {
              candidates: [{ content: { parts: [{ text: '' }] } }], // Invalid empty text part
            } as unknown as GenerateContentResponse;
          })(),
        )
        .mockImplementationOnce(async () =>
          // Second call returns a valid stream
          (async function* () {
            yield {
              candidates: [
                {
                  content: { parts: [{ text: 'Successful response' }] },
                  finishReason: 'STOP',
                },
              ],
            } as unknown as GenerateContentResponse;
          })(),
        );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.0-flash' },
        'test message',
        'prompt-id-retry-temperature',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      for await (const _ of stream) {
        // consume stream
      }

      expect(mockContentGenerator.generateContentStream).toHaveBeenCalledTimes(
        2,
      );

      // First call should have original temperature
      expect(
        mockContentGenerator.generateContentStream,
      ).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          config: expect.objectContaining({
            temperature: 0,
          }),
        }),
        'prompt-id-retry-temperature',
        LlmRole.MAIN,
      );

      // Second call (retry) should have temperature 1
      expect(
        mockContentGenerator.generateContentStream,
      ).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          config: expect.objectContaining({
            temperature: 1,
          }),
        }),
        'prompt-id-retry-temperature',
        LlmRole.MAIN,
      );
    });

    it('should append nudge message on retry when InvalidStreamError occurs without altering systemInstruction', async () => {
      vi.mocked(mockContentGenerator.generateContentStream)
        .mockImplementationOnce(async () =>
          (async function* () {
            yield {
              candidates: [
                {
                  content: {
                    role: 'model',
                    parts: [{ thought: true, text: 'thinking...' }],
                  },
                  finishReason: 'STOP',
                },
              ],
            } as unknown as GenerateContentResponse;
          })(),
        )
        .mockImplementationOnce(async () =>
          (async function* () {
            yield {
              candidates: [
                {
                  content: { parts: [{ text: 'valid response after nudge' }] },
                  finishReason: 'STOP',
                },
              ],
            } as unknown as GenerateContentResponse;
          })(),
        );

      chat.setSystemInstruction('Initial instruction');

      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.5-pro' },
        'test',
        'prompt-id-retry-nudge',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      for await (const _ of stream) {
        // consume
      }

      expect(mockContentGenerator.generateContentStream).toHaveBeenCalledTimes(
        2,
      );

      // First call should have original system instruction
      expect(
        mockContentGenerator.generateContentStream,
      ).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          config: expect.objectContaining({
            systemInstruction: 'Initial instruction',
          }),
        }),
        'prompt-id-retry-nudge',
        LlmRole.MAIN,
      );

      // Second call (retry) should preserve systemInstruction and append nudge to contents
      expect(
        mockContentGenerator.generateContentStream,
      ).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          config: expect.objectContaining({
            systemInstruction: 'Initial instruction',
          }),
          contents: [
            expect.objectContaining({
              role: 'user',
              parts: [
                { text: 'test' },
                { text: '\n' + THINKING_ONLY_NUDGE_MESSAGE },
              ],
            }),
          ],
        }),
        'prompt-id-retry-nudge',
        LlmRole.MAIN,
      );
    });

    it('should re-apply nudge message on retry if a BeforeModel hook returns modifiedContents', async () => {
      vi.mocked(mockConfig.getEnableHooks).mockReturnValue(true);

      const modifiedHookContents: Content[] = [
        {
          role: 'user',
          parts: [{ text: 'hook-modified-prompt' }],
        },
      ];

      const mockHookSystem = {
        fireBeforeModelEvent: vi.fn().mockResolvedValue({
          blocked: false,
          modifiedContents: modifiedHookContents,
        }),
        fireAfterModelEvent: vi.fn().mockResolvedValue({ response: {} }),
        fireBeforeToolSelectionEvent: vi.fn().mockResolvedValue({}),
      } as unknown as HookSystem;
      mockConfig.getHookSystem = vi.fn().mockReturnValue(mockHookSystem);

      vi.mocked(mockContentGenerator.generateContentStream)
        .mockImplementationOnce(async () =>
          (async function* () {
            yield {
              candidates: [
                {
                  content: {
                    role: 'model',
                    parts: [{ thought: true, text: 'thinking...' }],
                  },
                  finishReason: 'STOP',
                },
              ],
            } as unknown as GenerateContentResponse;
          })(),
        )
        .mockImplementationOnce(async () =>
          (async function* () {
            yield {
              candidates: [
                {
                  content: { parts: [{ text: 'valid response' }] },
                  finishReason: 'STOP',
                },
              ],
            } as unknown as GenerateContentResponse;
          })(),
        );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.5-pro' },
        'original-test-prompt',
        'prompt-id-retry-hook-modified',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      for await (const _ of stream) {
        // consume
      }

      expect(mockContentGenerator.generateContentStream).toHaveBeenCalledTimes(
        2,
      );

      // The second call (retry) should have hook-modified contents WITH the nudge message appended!
      expect(
        mockContentGenerator.generateContentStream,
      ).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          contents: [
            expect.objectContaining({
              role: 'user',
              parts: [
                { text: 'hook-modified-prompt' },
                { text: '\n' + THINKING_ONLY_NUDGE_MESSAGE },
              ],
            }),
          ],
        }),
        'prompt-id-retry-hook-modified',
        LlmRole.MAIN,
      );
    });

    it('should fail after all retries on persistent invalid content and report metrics', async () => {
      vi.mocked(mockContentGenerator.generateContentStream).mockImplementation(
        async () =>
          (async function* () {
            yield {
              candidates: [
                {
                  content: {
                    parts: [{ text: '' }],
                    role: 'model',
                  },
                },
              ],
            } as unknown as GenerateContentResponse;
          })(),
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.0-flash' },
        'test',
        'prompt-id-retry-fail',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      await expect(async () => {
        for await (const _ of stream) {
          // Must loop to trigger the internal logic that throws.
        }
      }).rejects.toThrow(InvalidStreamError);

      // Should be called 4 times (initial + 3 retries)
      expect(mockContentGenerator.generateContentStream).toHaveBeenCalledTimes(
        4,
      );
      expect(mockLogContentRetry).toHaveBeenCalledTimes(3);
      expect(mockLogContentRetryFailure).toHaveBeenCalledTimes(1);

      // The un-responded user message is preserved for continuation
      // (issue #161), followed by the interrupted-response placeholder.
      const history = chat.getHistory();
      expect(history.length).toBe(2);
      expect(history[0].parts?.[0]?.text).toBe('test');
      expect(history[1].role).toBe('model');
      expect(history[1].parts?.[0]?.text).toContain(
        INTERRUPTED_RESPONSE_PLACEHOLDER,
      );
    });

    describe('API error retry behavior', () => {
      beforeEach(() => {
        // Use a more direct mock for retry testing
        mockRetryWithBackoff.mockImplementation(async (apiCall) => {
          try {
            return await apiCall();
          } catch (error) {
            // Simulate the logic of defaultShouldRetry for ApiError
            let shouldRetry = false;
            if (error instanceof ApiError && error.message) {
              if (
                error.status === 429 ||
                (error.status >= 500 && error.status < 600)
              ) {
                shouldRetry = true;
              }
              // Explicitly don't retry on these
              if (error.status === 400) {
                shouldRetry = false;
              }
            }

            if (shouldRetry) {
              // Try again
              return await apiCall();
            }
            throw error;
          }
        });
      });

      it('should not retry on 400 Bad Request errors', async () => {
        const error400 = new ApiError({ message: 'Bad Request', status: 400 });

        vi.mocked(mockContentGenerator.generateContentStream).mockRejectedValue(
          error400,
        );

        const stream = await chat.sendMessageStream(
          { model: 'm31a-2.0-flash' },
          'test message',
          'prompt-id-400',
          new AbortController().signal,
          LlmRole.MAIN,
        );

        await expect(
          (async () => {
            for await (const _ of stream) {
              /* consume stream */
            }
          })(),
        ).rejects.toThrow(error400);

        // Should only be called once (no retry)
        expect(
          mockContentGenerator.generateContentStream,
        ).toHaveBeenCalledTimes(1);
      });

      it('should retry on 429 Rate Limit errors', async () => {
        const error429 = new ApiError({ message: 'Rate Limited', status: 429 });

        vi.mocked(mockContentGenerator.generateContentStream)
          .mockRejectedValueOnce(error429)
          .mockResolvedValueOnce(
            (async function* () {
              yield {
                candidates: [
                  {
                    content: { parts: [{ text: 'Success after retry' }] },
                    finishReason: 'STOP',
                  },
                ],
              } as unknown as GenerateContentResponse;
            })(),
          );

        const stream = await chat.sendMessageStream(
          { model: 'test-model' },
          'test message',
          'prompt-id-429-retry',
          new AbortController().signal,
          LlmRole.MAIN,
        );

        const events: StreamEvent[] = [];

        for await (const event of stream) {
          events.push(event);
        }

        // Should be called twice (initial + retry)
        expect(
          mockContentGenerator.generateContentStream,
        ).toHaveBeenCalledTimes(2);

        // Should have successful content
        expect(
          events.some(
            (e) =>
              e.type === StreamEventType.CHUNK &&
              e.value.candidates?.[0]?.content?.parts?.[0]?.text ===
                'Success after retry',
          ),
        ).toBe(true);
      });

      it('should retry on 5xx server errors', async () => {
        const error500 = new ApiError({
          message: 'Internal Server Error 500',
          status: 500,
        });

        vi.mocked(mockContentGenerator.generateContentStream)
          .mockRejectedValueOnce(error500)
          .mockResolvedValueOnce(
            (async function* () {
              yield {
                candidates: [
                  {
                    content: { parts: [{ text: 'Recovered from 500' }] },
                    finishReason: 'STOP',
                  },
                ],
              } as unknown as GenerateContentResponse;
            })(),
          );

        const stream = await chat.sendMessageStream(
          { model: 'test-model' },
          'test message',
          'prompt-id-500-retry',
          new AbortController().signal,
          LlmRole.MAIN,
        );

        const events: StreamEvent[] = [];

        for await (const event of stream) {
          events.push(event);
        }

        // Should be called twice (initial + retry)
        expect(
          mockContentGenerator.generateContentStream,
        ).toHaveBeenCalledTimes(2);
      });

      it('should retry on specific fetch errors when configured', async () => {
        vi.mocked(mockConfig.getRetryFetchErrors).mockReturnValue(true);

        const fetchError = new Error(
          'exception TypeError: fetch failed sending request',
        );

        vi.mocked(mockContentGenerator.generateContentStream)
          .mockRejectedValueOnce(fetchError)
          .mockResolvedValueOnce(
            (async function* () {
              yield {
                candidates: [
                  {
                    content: { parts: [{ text: 'Success after fetch error' }] },
                    finishReason: 'STOP',
                  },
                ],
              } as unknown as GenerateContentResponse;
            })(),
          );

        mockRetryWithBackoff.mockImplementation(async (apiCall, options) => {
          try {
            return await apiCall();
          } catch (error) {
            if (
              options?.retryFetchErrors &&
              error instanceof Error &&
              error.message.includes(
                'exception TypeError: fetch failed sending request',
              )
            ) {
              return await apiCall();
            }
            throw error;
          }
        });

        const stream = await chat.sendMessageStream(
          { model: 'test-model' },
          'test message',
          'prompt-id-fetch-error-retry',
          new AbortController().signal,
          LlmRole.MAIN,
        );

        const events: StreamEvent[] = [];

        for await (const event of stream) {
          events.push(event);
        }

        expect(
          mockContentGenerator.generateContentStream,
        ).toHaveBeenCalledTimes(2);

        expect(
          events.some(
            (e) =>
              e.type === StreamEventType.CHUNK &&
              e.value.candidates?.[0]?.content?.parts?.[0]?.text ===
                'Success after fetch error',
          ),
        ).toBe(true);
      });

      afterEach(() => {
        // Reset to default behavior
        mockRetryWithBackoff.mockImplementation(async (apiCall) => apiCall());
      });
    });
  });
  it('should correctly retry and append to an existing history mid-conversation', async () => {
    // 1. Setup
    const initialHistory: Content[] = [
      { role: 'user', parts: [{ text: 'First question' }] },
      { role: 'model', parts: [{ text: 'First answer' }] },
    ];
    chat.setHistory(initialHistory);

    // 2. Mock the API to fail once with an empty stream, then succeed.
    vi.mocked(mockContentGenerator.generateContentStream)
      .mockImplementationOnce(async () =>
        (async function* () {
          yield {
            candidates: [{ content: { parts: [{ text: '' }] } }],
          } as unknown as GenerateContentResponse;
        })(),
      )
      .mockImplementationOnce(async () =>
        // Second attempt succeeds
        (async function* () {
          yield {
            candidates: [
              {
                content: { parts: [{ text: 'Second answer' }] },
                finishReason: 'STOP',
              },
            ],
          } as unknown as GenerateContentResponse;
        })(),
      );

    // 3. Send a new message
    const stream = await chat.sendMessageStream(
      { model: 'm31a-2.0-flash' },
      'Second question',
      'prompt-id-retry-existing',
      new AbortController().signal,
      LlmRole.MAIN,
    );
    for await (const _ of stream) {
      // consume stream
    }

    // 4. Assert the final history and metrics
    const history = chat.getHistory();
    expect(history.length).toBe(4);

    // Assert that the correct metrics were reported for one empty-stream retry
    expect(mockLogContentRetry).toHaveBeenCalledTimes(1);

    // Explicitly verify the structure of each part to satisfy TypeScript
    const turn1 = history[0];
    if (!turn1?.parts?.[0] || !('text' in turn1.parts[0])) {
      throw new Error('Test setup error: First turn is not a valid text part.');
    }
    expect(turn1.parts[0].text).toBe('First question');

    const turn2 = history[1];
    if (!turn2?.parts?.[0] || !('text' in turn2.parts[0])) {
      throw new Error(
        'Test setup error: Second turn is not a valid text part.',
      );
    }
    expect(turn2.parts[0].text).toBe('First answer');

    const turn3 = history[2];
    if (!turn3?.parts?.[0] || !('text' in turn3.parts[0])) {
      throw new Error('Test setup error: Third turn is not a valid text part.');
    }
    expect(turn3.parts[0].text).toBe('Second question');

    const turn4 = history[3];
    if (!turn4?.parts?.[0] || !('text' in turn4.parts[0])) {
      throw new Error(
        'Test setup error: Fourth turn is not a valid text part.',
      );
    }
    expect(turn4.parts[0].text).toBe('Second answer');
  });

  it('should retry if the model returns a completely empty stream (no chunks)', async () => {
    // 1. Mock the API to return an empty stream first, then a valid one.
    vi.mocked(mockContentGenerator.generateContentStream)
      .mockImplementationOnce(
        // First call resolves to an async generator that yields nothing.
        async () => (async function* () {})(),
      )
      .mockImplementationOnce(
        // Second call returns a valid stream.
        async () =>
          (async function* () {
            yield {
              candidates: [
                {
                  content: {
                    parts: [{ text: 'Successful response after empty' }],
                  },
                  finishReason: 'STOP',
                },
              ],
            } as unknown as GenerateContentResponse;
          })(),
      );

    // 2. Call the method and consume the stream.
    const stream = await chat.sendMessageStream(
      { model: 'm31a-2.0-flash' },
      'test empty stream',
      'prompt-id-empty-stream',
      new AbortController().signal,
      LlmRole.MAIN,
    );
    const chunks: StreamEvent[] = [];
    for await (const chunk of stream) {
      chunks.push(chunk);
    }

    // 3. Assert the results.
    expect(mockContentGenerator.generateContentStream).toHaveBeenCalledTimes(2);
    expect(
      chunks.some(
        (c) =>
          c.type === StreamEventType.CHUNK &&
          c.value.candidates?.[0]?.content?.parts?.[0]?.text ===
            'Successful response after empty',
      ),
    ).toBe(true);

    const history = chat.getHistory();
    expect(history.length).toBe(2);

    // Explicitly verify the structure of each part to satisfy TypeScript
    const turn1 = history[0];
    if (!turn1?.parts?.[0] || !('text' in turn1.parts[0])) {
      throw new Error('Test setup error: First turn is not a valid text part.');
    }
    expect(turn1.parts[0].text).toBe('test empty stream');

    const turn2 = history[1];
    if (!turn2?.parts?.[0] || !('text' in turn2.parts[0])) {
      throw new Error(
        'Test setup error: Second turn is not a valid text part.',
      );
    }
    expect(turn2.parts[0].text).toBe('Successful response after empty');
  });
  it('should queue a subsequent sendMessageStream call until the first stream is fully consumed', async () => {
    // 1. Create a promise to manually control the stream's lifecycle
    let continueFirstStream: () => void;
    const firstStreamContinuePromise = new Promise<void>((resolve) => {
      continueFirstStream = resolve;
    });

    // 2. Mock the API to return controllable async generators
    const firstStreamGenerator = (async function* () {
      yield {
        candidates: [
          { content: { parts: [{ text: 'first response part 1' }] } },
        ],
      } as unknown as GenerateContentResponse;
      await firstStreamContinuePromise; // Pause the stream
      yield {
        candidates: [
          {
            content: { parts: [{ text: ' part 2' }] },
            finishReason: 'STOP',
          },
        ],
      } as unknown as GenerateContentResponse;
    })();

    const secondStreamGenerator = (async function* () {
      yield {
        candidates: [
          {
            content: { parts: [{ text: 'second response' }] },
            finishReason: 'STOP',
          },
        ],
      } as unknown as GenerateContentResponse;
    })();

    vi.mocked(mockContentGenerator.generateContentStream)
      .mockResolvedValueOnce(firstStreamGenerator)
      .mockResolvedValueOnce(secondStreamGenerator);

    // 3. Start the first stream and consume only the first chunk to pause it
    const firstStream = await chat.sendMessageStream(
      { model: 'test-model' },
      'first',
      'prompt-1',
      new AbortController().signal,
      LlmRole.MAIN,
    );
    const firstStreamIterator = firstStream[Symbol.asyncIterator]();
    await firstStreamIterator.next();

    // 4. While the first stream is paused, start the second call. It will block.
    const secondStreamPromise = chat.sendMessageStream(
      { model: 'test-model' },
      'second',
      'prompt-2',
      new AbortController().signal,
      LlmRole.MAIN,
    );

    // 5. Assert that only one API call has been made so far.
    expect(mockContentGenerator.generateContentStream).toHaveBeenCalledTimes(1);

    // 6. Unblock and fully consume the first stream to completion.
    continueFirstStream!();
    await firstStreamIterator.next(); // Consume the rest of the stream
    await firstStreamIterator.next(); // Finish the iterator

    // 7. Now that the first stream is done, await the second promise to get its generator.
    const secondStream = await secondStreamPromise;

    // 8. Start consuming the second stream, which triggers its internal API call.
    const secondStreamIterator = secondStream[Symbol.asyncIterator]();
    await secondStreamIterator.next();

    // 9. The second API call should now have been made.
    expect(mockContentGenerator.generateContentStream).toHaveBeenCalledTimes(2);

    // 10. FIX: Fully consume the second stream to ensure recordHistory is called.
    await secondStreamIterator.next(); // This finishes the iterator.

    // 11. Final check on history.
    const history = chat.getHistory();
    expect(history.length).toBe(4);

    const turn4 = history[3];
    if (!turn4?.parts?.[0] || !('text' in turn4.parts[0])) {
      throw new Error(
        'Test setup error: Fourth turn is not a valid text part.',
      );
    }
    expect(turn4.parts[0].text).toBe('second response');
  });

  describe('Fallback Integration (Retries)', () => {
    const error429 = new ApiError({
      message: 'API Error 429: Quota exceeded',
      status: 429,
    });

    // Define the simulated behavior for retryWithBackoff for these tests.
    // This simulation tries the apiCall, if it fails, it calls the callback,
    // and then tries the apiCall again if the callback returns true.
    const simulateRetryBehavior = async <T>(
      apiCall: () => Promise<T>,
      options: Partial<RetryOptions>,
    ) => {
      try {
        return await apiCall();
      } catch (error) {
        if (options.onPersistent429) {
          // We simulate the "persistent" trigger here for simplicity.
          const shouldRetry = await options.onPersistent429(
            options.authType,
            error,
          );
          if (shouldRetry) {
            return apiCall();
          }
        }
        throw error; // Stop if callback returns false/null or doesn't exist
      }
    };

    beforeEach(() => {
      mockRetryWithBackoff.mockImplementation(simulateRetryBehavior);
    });

    afterEach(() => {
      mockRetryWithBackoff.mockImplementation(async (apiCall) => apiCall());
    });

    it('should call handleFallback with the specific failed model and retry if handler returns true', async () => {
      const authType = AuthType.USE_NVIDIA_NIM;
      vi.mocked(mockConfig.getContentGeneratorConfig).mockReturnValue({
        authType,
      });

      vi.mocked(mockContentGenerator.generateContentStream)
        .mockRejectedValueOnce(error429) // Attempt 1 fails
        .mockResolvedValueOnce(
          // Attempt 2 succeeds
          (async function* () {
            yield {
              candidates: [
                {
                  content: { parts: [{ text: 'Success on retry' }] },
                  finishReason: 'STOP',
                },
              ],
            } as unknown as GenerateContentResponse;
          })(),
        );

      mockHandleFallback.mockImplementation(
        async () => true, // Signal retry
      );

      const stream = await chat.sendMessageStream(
        { model: 'test-model' },
        'trigger 429',
        'prompt-id-fb1',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      // Consume stream to trigger logic
      for await (const _ of stream) {
        // no-op
      }

      expect(mockContentGenerator.generateContentStream).toHaveBeenCalledTimes(
        2,
      );
      expect(mockHandleFallback).toHaveBeenCalledTimes(1);
      expect(mockHandleFallback).toHaveBeenCalledWith(
        mockConfig,
        'test-model',
        authType,
        error429,
      );

      const history = chat.getHistory();
      const modelTurn = history[1];
      expect(modelTurn.parts![0].text).toBe('Success on retry');
    });
  });

  it('should discard valid partial content from a failed attempt upon retry', async () => {
    // Mock the stream to fail on the first attempt after yielding some valid content.
    vi.mocked(mockContentGenerator.generateContentStream)
      .mockImplementationOnce(async () =>
        // First attempt: yields one valid chunk, then one invalid chunk
        (async function* () {
          yield {
            candidates: [
              {
                content: {
                  parts: [{ text: 'This valid part should be discarded' }],
                },
              },
            ],
          } as unknown as GenerateContentResponse;
          yield {
            candidates: [{ content: { parts: [{ text: '' }] } }], // Invalid chunk triggers retry
          } as unknown as GenerateContentResponse;
        })(),
      )
      .mockImplementationOnce(async () =>
        // Second attempt (the retry): succeeds
        (async function* () {
          yield {
            candidates: [
              {
                content: {
                  parts: [{ text: 'Successful final response' }],
                },
                finishReason: 'STOP',
              },
            ],
          } as unknown as GenerateContentResponse;
        })(),
      );

    // Send a message and consume the stream
    const stream = await chat.sendMessageStream(
      { model: 'm31a-2.0-flash' },
      'test message',
      'prompt-id-discard-test',
      new AbortController().signal,
      LlmRole.MAIN,
    );
    const events: StreamEvent[] = [];
    for await (const event of stream) {
      events.push(event);
    }

    // Check that a retry happened
    expect(mockContentGenerator.generateContentStream).toHaveBeenCalledTimes(2);
    expect(events.some((e) => e.type === StreamEventType.RETRY)).toBe(true);

    // Check the final recorded history
    const history = chat.getHistory();
    expect(history.length).toBe(2); // user turn + final model turn

    const modelTurn = history[1];
    // The model turn should only contain the text from the successful attempt
    expect(modelTurn.parts![0].text).toBe('Successful final response');
    // It should NOT contain any text from the failed attempt
    expect(modelTurn.parts![0].text).not.toContain(
      'This valid part should be discarded',
    );
  });

  describe('stripThoughtsFromHistory', () => {
    it('should strip thought signatures', () => {
      chat.setHistory([
        {
          role: 'user',
          parts: [{ text: 'hello' }],
        },
        {
          role: 'model',
          parts: [
            { text: 'thinking...', thoughtSignature: 'thought-123' },
            {
              functionCall: { name: 'test', args: {} },
              thoughtSignature: 'thought-456',
            },
          ],
        },
      ]);

      chat.stripThoughtsFromHistory();

      expect(chat.getHistory()).toEqual([
        {
          role: 'user',
          parts: [{ text: 'hello' }],
        },
        {
          role: 'model',
          parts: [
            { text: 'thinking...' },
            {
              functionCall: {
                name: 'test',
                args: {},
                id: expect.stringMatching(/^synth_test_/),
              },
            },
          ],
        },
      ]);
    });
  });

  describe('thought leakage in getHistoryTurns', () => {
    it('should completely filter out thought parts from getHistoryTurns when context management is enabled', () => {
      vi.mocked(mockConfig.isContextManagementEnabled).mockReturnValue(true);

      chat.setHistory([
        {
          role: 'user',
          parts: [{ text: 'hello' }],
        },
        {
          role: 'model',
          parts: [
            { text: 'internal monologue', thought: true } as unknown as Part,
            { text: 'actual conversational response' },
          ],
        },
      ]);

      const turns = chat.getHistoryTurns(true);

      expect(turns).toHaveLength(2);
      const modelTurn = turns[1];
      expect(modelTurn.content.parts).toHaveLength(1);
      expect(modelTurn.content.parts![0]).toEqual({
        text: 'actual conversational response',
      });
    });

    it('should completely filter out thought parts from getHistoryTurns when context management is disabled but model is m31a-2/modern', () => {
      vi.mocked(mockConfig.isContextManagementEnabled).mockReturnValue(false);
      vi.mocked(mockConfig.getModel).mockReturnValue('m31a-2.5-pro');

      chat.setHistory([
        {
          role: 'user',
          parts: [{ text: 'hello' }],
        },
        {
          role: 'model',
          parts: [
            { text: 'internal monologue', thought: true } as unknown as Part,
            { text: 'actual conversational response' },
          ],
        },
      ]);

      const turns = chat.getHistoryTurns(true);

      expect(turns).toHaveLength(2);
      const modelTurn = turns[1];
      expect(modelTurn.content.parts).toHaveLength(1);
      expect(modelTurn.content.parts![0]).toEqual({
        text: 'actual conversational response',
      });
    });

    it('should completely filter out thought parts from getHistoryTurns when model supports modern features', () => {
      vi.mocked(mockConfig.isContextManagementEnabled).mockReturnValue(false);
      vi.mocked(mockConfig.getModel).mockReturnValue(
        'nvidia/nemotron-3-ultra-550b-a55b',
      );

      chat.setHistory([
        {
          role: 'user',
          parts: [{ text: 'hello' }],
        },
        {
          role: 'model',
          parts: [
            { text: 'internal monologue', thought: true } as unknown as Part,
            { text: 'actual conversational response' },
          ],
        },
      ]);

      const turns = chat.getHistoryTurns(true);

      expect(turns).toHaveLength(2);
      const modelTurn = turns[1];
      expect(modelTurn.content.parts).toHaveLength(1);
      expect(modelTurn.content.parts![0]).toEqual({
        text: 'actual conversational response',
      });
    });

    it('should completely filter out model turns that end up with empty parts after stripping thoughts', () => {
      vi.mocked(mockConfig.isContextManagementEnabled).mockReturnValue(false);
      vi.mocked(mockConfig.getModel).mockReturnValue('m31a-2.5-pro');

      chat.setHistory([
        {
          role: 'user',
          parts: [{ text: 'hello' }],
        },
        {
          role: 'model',
          parts: [
            { text: 'internal monologue', thought: true } as unknown as Part,
          ],
        },
      ]);

      const turns = chat.getHistoryTurns(true);

      // Since the model turn contains only a thought part, it should be filtered out entirely.
      expect(turns).toHaveLength(1);
      expect(turns[0].content.role).toBe('user');
    });

    it('should coalesce consecutive user turns when an intermediate model turn is stripped', () => {
      vi.mocked(mockConfig.isContextManagementEnabled).mockReturnValue(false);
      vi.mocked(mockConfig.getModel).mockReturnValue('m31a-2.5-pro');

      chat.setHistory([
        { role: 'user', parts: [{ text: 'Question 1' }] },
        {
          role: 'model',
          parts: [{ text: 'thinking...', thought: true } as unknown as Part],
        },
        { role: 'user', parts: [{ text: 'Question 2' }] },
      ]);

      const turns = chat.getHistoryTurns(true);

      // The model turn contains only a thought part, so it is stripped.
      // The two adjacent user turns must be coalesced into one user turn.
      expect(turns).toHaveLength(1);
      expect(turns[0].content.role).toBe('user');
      expect(turns[0].content.parts).toHaveLength(2);
      expect(turns[0].content.parts![0].text).toBe('Question 1');
      expect(turns[0].content.parts![1].text).toBe('Question 2');
    });

    it('should inject a synthetic thoughtSignature onto a functionCall left signature-less after stripping a thought part that carried it (regression test for #28604)', () => {
      vi.mocked(mockConfig.isContextManagementEnabled).mockReturnValue(false);
      vi.mocked(mockConfig.getModel).mockReturnValue('m31a-2.5-pro');

      chat.setHistory([
        { role: 'user', parts: [{ text: 'activate the skill' }] },
        {
          role: 'model',
          parts: [
            {
              text: 'internal monologue',
              thought: true,
              thoughtSignature: 'real-sig-from-api',
            } as unknown as Part,
            {
              functionCall: { name: 'activate_skill', args: {} },
            },
          ],
        },
        {
          role: 'user',
          parts: [
            { functionResponse: { name: 'activate_skill', response: {} } },
          ],
        },
      ]);

      const turns = chat.getHistoryTurns(true);

      const modelTurn = turns[1];
      expect(modelTurn.content.parts).toHaveLength(1);
      expect(modelTurn.content.parts![0].functionCall?.name).toBe(
        'activate_skill',
      );
      expect(modelTurn.content.parts![0].thoughtSignature).toBe(
        SYNTHETIC_THOUGHT_SIGNATURE,
      );
    });

    it('should leave an existing thoughtSignature on a functionCall untouched when stripping thoughts', () => {
      vi.mocked(mockConfig.isContextManagementEnabled).mockReturnValue(false);
      vi.mocked(mockConfig.getModel).mockReturnValue('m31a-2.5-pro');

      chat.setHistory([
        { role: 'user', parts: [{ text: 'activate the skill' }] },
        {
          role: 'model',
          parts: [
            {
              text: 'internal monologue',
              thought: true,
              thoughtSignature: 'real-sig-from-api',
            } as unknown as Part,
            {
              functionCall: { name: 'activate_skill', args: {} },
              thoughtSignature: 'existing-sig-on-call',
            },
          ],
        },
      ]);

      const turns = chat.getHistoryTurns(true);

      const modelTurn = turns[1];
      expect(modelTurn.content.parts![0].thoughtSignature).toBe(
        'existing-sig-on-call',
      );
    });
  });

  describe('ensureActiveLoopHasThoughtSignatures', () => {
    it('should add thoughtSignature to the first functionCall in each model turn of the active loop', () => {
      const chat = new M31aChat(mockConfig, '', [], []);
      const history: Content[] = [
        { role: 'user', parts: [{ text: 'Old message' }] },
        {
          role: 'model',
          parts: [{ functionCall: { name: 'old_tool', args: {} } }],
        },
        { role: 'user', parts: [{ text: 'Find a restaurant' }] }, // active loop starts here
        {
          role: 'model',
          parts: [
            { functionCall: { name: 'find_restaurant', args: {} } }, // This one gets a signature
            { functionCall: { name: 'find_restaurant_2', args: {} } }, // This one does NOT
          ],
        },
        {
          role: 'user',
          parts: [
            { functionResponse: { name: 'find_restaurant', response: {} } },
          ],
        },
        {
          role: 'model',
          parts: [
            {
              functionCall: { name: 'tool_with_sig', args: {} },
              thoughtSignature: 'existing-sig',
            },
            { functionCall: { name: 'another_tool', args: {} } }, // This one does NOT get a signature
          ],
        },
      ];

      const newContents = chat.ensureActiveLoopHasThoughtSignatures(history);

      // Model turns across history get a synthetic signature on their first function call
      expect(newContents[1]?.parts?.[0]?.thoughtSignature).toBe(
        SYNTHETIC_THOUGHT_SIGNATURE,
      );

      // Inside active loop, first model turn
      // First function call gets a signature
      expect(newContents[3]?.parts?.[0]?.thoughtSignature).toBe(
        SYNTHETIC_THOUGHT_SIGNATURE,
      );
      // Second function call does NOT
      expect(newContents[3]?.parts?.[1]).not.toHaveProperty('thoughtSignature');

      // User functionResponse part - unchanged (this is not a model turn)
      expect(newContents[4]?.parts?.[0]).not.toHaveProperty('thoughtSignature');

      // Inside active loop, second model turn
      // First function call already has a signature, so nothing changes
      expect(newContents[5]?.parts?.[0]?.thoughtSignature).toBe('existing-sig');
      // Second function call does NOT get a signature
      expect(newContents[5]?.parts?.[1]).not.toHaveProperty('thoughtSignature');
    });

    it('should skip a user turn that has text alongside a functionResponse when locating the active loop', () => {
      const chat = new M31aChat(mockConfig, '', [], []);
      // `coalesceConsecutiveRoles` can merge a function response turn with the
      // prompt that follows it, producing a user turn holding both.
      const history: Content[] = [
        { role: 'user', parts: [{ text: 'First prompt' }] },
        {
          role: 'model',
          parts: [
            { text: 'Working on it' },
            { functionCall: { name: 'some_tool', args: {} } },
          ],
        },
        {
          role: 'user',
          parts: [
            { functionResponse: { name: 'some_tool', response: {} } },
            { text: 'Second prompt' },
          ],
        },
      ];

      const newContents = chat.ensureActiveLoopHasThoughtSignatures(history);

      // The merged turn must not be taken as the loop start, otherwise the
      // model turn before it is left unsigned while the API still validates it.
      expect(newContents[1]?.parts?.[1]?.thoughtSignature).toBe(
        SYNTHETIC_THOUGHT_SIGNATURE,
      );
    });

    it('should add thoughtSignature even if there is no user text message', () => {
      const chat = new M31aChat(mockConfig, '', [], []);
      const history: Content[] = [
        {
          role: 'user',
          parts: [{ functionResponse: { name: 'tool1', response: {} } }],
        },
        {
          role: 'model',
          parts: [{ functionCall: { name: 'tool2', args: {} } }],
        },
      ];
      const newContents = chat.ensureActiveLoopHasThoughtSignatures(history);
      expect(newContents[1]?.parts?.[0]?.thoughtSignature).toBe(
        SYNTHETIC_THOUGHT_SIGNATURE,
      );
    });

    it('should handle an empty history', () => {
      const chat = new M31aChat(mockConfig, '', []);
      const history: Content[] = [];
      const newContents = chat.ensureActiveLoopHasThoughtSignatures(history);
      expect(newContents).toBe(history);
    });

    it('should handle history with only a user message', () => {
      const chat = new M31aChat(mockConfig, '', []);
      const history: Content[] = [{ role: 'user', parts: [{ text: 'Hello' }] }];
      const newContents = chat.ensureActiveLoopHasThoughtSignatures(history);
      expect(newContents).toBe(history);
    });

    it('should return the original array reference without cloning if all model function calls are already signed or none exist', () => {
      const chat = new M31aChat(mockConfig, '', []);
      const history: Content[] = [
        { role: 'user', parts: [{ text: 'Hello' }] },
        { role: 'model', parts: [{ text: 'Hi' }] },
        {
          role: 'model',
          parts: [
            {
              functionCall: { name: 'signed_tool', args: {} },
              thoughtSignature: 'existing-signature',
            },
          ],
        },
      ];
      const result = chat.ensureActiveLoopHasThoughtSignatures(history);
      expect(result).toBe(history);
    });

    it('reproduction: should ensure historical model turns outside the active loop have thoughtSignature on first functionCall', () => {
      const chat = new M31aChat(mockConfig, '', [], []);
      const history: Content[] = [
        { role: 'user', parts: [{ text: 'Old search prompt' }] },
        {
          role: 'model',
          parts: [
            { functionCall: { name: 'default_api:grep_search', args: {} } },
          ],
        },
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: 'default_api:grep_search',
                response: { result: 'found 5 matches' },
              },
            },
          ],
        },
        { role: 'model', parts: [{ text: 'I found 5 matches.' }] },
        { role: 'user', parts: [{ text: 'Now replace the first occurrence' }] },
      ];

      const newContents = chat.ensureActiveLoopHasThoughtSignatures(history);

      // Model turn 1 (default_api:grep_search) is outside the active loop (which starts at index 4),
      // but the M31A API still validates all function calls in history.
      expect(newContents[1]?.parts?.[0]?.thoughtSignature).toBe(
        SYNTHETIC_THOUGHT_SIGNATURE,
      );
    });

    it('reproduction: should send thoughtSignature for historical model tool calls when sending a new prompt in sendMessageStream', async () => {
      const initialHistory: Content[] = [
        { role: 'user', parts: [{ text: 'Search for files' }] },
        {
          role: 'model',
          parts: [
            { functionCall: { name: 'default_api:grep_search', args: {} } },
          ],
        },
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: 'default_api:grep_search',
                response: { result: 'found files' },
              },
            },
          ],
        },
        { role: 'model', parts: [{ text: 'I found the files.' }] },
      ];
      chat.setHistory(initialHistory);

      let capturedContents: Content[] = [];
      vi.mocked(mockContentGenerator.generateContentStream).mockImplementation(
        async (req) => {
          capturedContents = req.contents as Content[];
          return (async function* () {
            yield {
              candidates: [
                {
                  content: { role: 'model', parts: [{ text: 'done' }] },
                  finishReason: 'STOP',
                },
              ],
            } as unknown as GenerateContentResponse;
          })();
        },
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.5-pro' },
        'Now edit the file',
        'prompt-historical-tool',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of stream) {
        // consume stream
      }

      // Check capturedContents at position 1 (default_api:grep_search):
      expect(capturedContents[1]?.parts?.[0]?.thoughtSignature).toBe(
        SYNTHETIC_THOUGHT_SIGNATURE,
      );
    });
  });

  describe('Availability Service Integration', () => {
    let mockAvailabilityService: ModelAvailabilityService;

    beforeEach(async () => {
      mockAvailabilityService = createAvailabilityServiceMock();
      vi.mocked(mockConfig.getModelAvailabilityService).mockReturnValue(
        mockAvailabilityService,
      );

      // Stateful mock for activeModel
      let activeModel = 'model-a';
      vi.mocked(mockConfig.getActiveModel).mockImplementation(
        () => activeModel,
      );
      vi.mocked(mockConfig.setActiveModel).mockImplementation((model) => {
        activeModel = model;
      });

      vi.spyOn(policyHelpers, 'resolvePolicyChain').mockReturnValue([
        {
          model: 'model-a',
          isLastResort: false,
          actions: {},
          stateTransitions: {},
        },
        {
          model: 'model-b',
          isLastResort: false,
          actions: {},
          stateTransitions: {},
        },
        {
          model: 'model-c',
          isLastResort: true,
          actions: {},
          stateTransitions: {},
        },
      ]);
    });

    it('should mark healthy on successful stream', async () => {
      vi.mocked(mockAvailabilityService.selectFirstAvailable).mockReturnValue({
        selectedModel: 'model-b',
        skipped: [],
      });
      // Simulate selection happening upstream
      mockConfig.setActiveModel('model-b');

      vi.mocked(mockContentGenerator.generateContentStream).mockResolvedValue(
        (async function* () {
          yield {
            candidates: [
              {
                content: { parts: [{ text: 'Response' }], role: 'model' },
                finishReason: 'STOP',
              },
            ],
          } as unknown as GenerateContentResponse;
        })(),
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-pro' },
        'test',
        'prompt-healthy',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of stream) {
        // consume
      }

      expect(mockAvailabilityService.markHealthy).toHaveBeenCalledWith(
        'model-b',
      );
    });

    it('caps retries to a single attempt when selection is sticky', async () => {
      vi.mocked(mockAvailabilityService.selectFirstAvailable).mockReturnValue({
        selectedModel: 'model-a',
        attempts: 1,
        skipped: [],
      });

      vi.mocked(mockContentGenerator.generateContentStream).mockResolvedValue(
        (async function* () {
          yield {
            candidates: [
              {
                content: { parts: [{ text: 'Response' }], role: 'model' },
                finishReason: 'STOP',
              },
            ],
          } as unknown as GenerateContentResponse;
        })(),
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-pro' },
        'test',
        'prompt-sticky-once',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of stream) {
        // consume
      }

      expect(mockRetryWithBackoff).toHaveBeenCalledWith(
        expect.any(Function),
        expect.objectContaining({ maxAttempts: 1 }),
      );
      expect(mockAvailabilityService.consumeStickyAttempt).toHaveBeenCalledWith(
        'model-a',
      );
    });

    it('should pass attempted model to onPersistent429 callback which calls handleFallback', async () => {
      vi.mocked(mockAvailabilityService.selectFirstAvailable).mockReturnValue({
        selectedModel: 'model-a',
        skipped: [],
      });
      // Simulate selection happening upstream
      mockConfig.setActiveModel('model-a');

      // Simulate retry logic behavior: catch error, call onPersistent429
      const error = new TerminalQuotaError('Quota', {
        code: 429,
        message: 'quota',
        details: [],
      });
      vi.mocked(mockContentGenerator.generateContentStream).mockRejectedValue(
        error,
      );

      // We need retryWithBackoff to trigger the callback
      mockRetryWithBackoff.mockImplementation(async (apiCall, options) => {
        try {
          await apiCall();
        } catch (e) {
          if (options?.onPersistent429) {
            await options.onPersistent429(AuthType.USE_NVIDIA_NIM, e);
          }
          throw e; // throw anyway to end test
        }
      });

      const consume = async () => {
        const stream = await chat.sendMessageStream(
          { model: 'm31a-pro' },
          'test',
          'prompt-fallback-arg',
          new AbortController().signal,
          LlmRole.MAIN,
        );
        for await (const _ of stream) {
          // consume
        }
      };

      await expect(consume()).rejects.toThrow();

      // handleFallback is called with the ATTEMPTED model (model-a), not the requested one (m31a-pro)
      expect(mockHandleFallback).toHaveBeenCalledWith(
        expect.anything(),
        'model-a',
        expect.anything(),
        error,
      );
    });

    it('re-resolves generateContentConfig when active model changes between retries', async () => {
      // Availability enabled with stateful active model
      let activeModel = 'model-a';
      vi.mocked(mockConfig.getActiveModel).mockImplementation(
        () => activeModel,
      );
      vi.mocked(mockConfig.setActiveModel).mockImplementation((model) => {
        activeModel = model;
      });

      // Different configs per model
      vi.mocked(
        mockConfig.modelConfigService.getResolvedConfig,
      ).mockImplementation((key) => {
        if (key.model === 'model-a') {
          return makeResolvedModelConfig('model-a', { temperature: 0.1 });
        }
        if (key.model === 'model-b') {
          return makeResolvedModelConfig('model-b', { temperature: 0.9 });
        }
        // Default for the initial requested model in this test
        return makeResolvedModelConfig('model-a', { temperature: 0.1 });
      });

      // First attempt uses model-a, then simulate availability switching to model-b
      mockRetryWithBackoff.mockImplementation(async (apiCall) => {
        await apiCall(); // first attempt
        activeModel = 'model-b'; // simulate switch before retry
        return apiCall(); // second attempt
      });

      // Generators for each attempt
      const firstResponse = (async function* () {
        yield {
          candidates: [
            {
              content: { parts: [{ text: 'first' }], role: 'model' },
              finishReason: 'STOP',
            },
          ],
        } as unknown as GenerateContentResponse;
      })();
      const secondResponse = (async function* () {
        yield {
          candidates: [
            {
              content: { parts: [{ text: 'second' }], role: 'model' },
              finishReason: 'STOP',
            },
          ],
        } as unknown as GenerateContentResponse;
      })();
      vi.mocked(mockContentGenerator.generateContentStream)
        .mockResolvedValueOnce(firstResponse)
        .mockResolvedValueOnce(secondResponse);

      const stream = await chat.sendMessageStream(
        { model: 'm31a-pro' },
        'test',
        'prompt-config-refresh',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      // Consume to drive both attempts
      for await (const _ of stream) {
        // consume
      }

      expect(
        mockContentGenerator.generateContentStream,
      ).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          model: 'model-a',
          config: expect.objectContaining({
            temperature: 0.1,
          }),
        }),
        expect.any(String),
        LlmRole.MAIN,
      );
      expect(
        mockContentGenerator.generateContentStream,
      ).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          model: 'model-b',
          config: expect.objectContaining({
            temperature: 0.9,
          }),
        }),
        expect.any(String),
        LlmRole.MAIN,
      );
    });

    it('re-selects fallback model on retry when retry_once marks attempted model unavailable without changing activeModel', async () => {
      let activeModel = 'model-a';
      vi.mocked(mockConfig.getActiveModel).mockImplementation(
        () => activeModel,
      );
      vi.mocked(mockConfig.setActiveModel).mockImplementation((model) => {
        activeModel = model;
      });

      vi.mocked(
        mockConfig.modelConfigService.getResolvedConfig,
      ).mockImplementation((key) => {
        if (key.model === 'nvidia/nemotron-3-ultra-550b-a55b') {
          return makeResolvedModelConfig('nvidia/nemotron-3-ultra-550b-a55b', {
            temperature: 0.8,
          });
        }
        if (key.model === 'flash') {
          return makeResolvedModelConfig('flash', { temperature: 0.5 });
        }
        return makeResolvedModelConfig('model-a', { temperature: 0.2 });
      });

      vi.mocked(mockAvailabilityService.selectFirstAvailable)
        .mockReturnValueOnce({ selectedModel: 'model-a', skipped: [] })
        .mockReturnValueOnce({ selectedModel: 'flash', skipped: [] });
      vi.mocked(mockAvailabilityService.snapshot).mockImplementation(
        (model) => ({
          available: model !== 'model-a',
        }),
      );

      mockRetryWithBackoff.mockImplementation(async (apiCall) => {
        await apiCall(); // Attempt 1 uses model-a
        // retry_once does NOT mutate activeModel before the retry; only availability changes
        return apiCall(); // Attempt 2 should re-select model-b
      });

      const firstResponse = (async function* () {
        yield {
          candidates: [
            {
              content: { parts: [{ text: 'first' }], role: 'model' },
              finishReason: 'STOP',
            },
          ],
        } as unknown as GenerateContentResponse;
      })();
      const secondResponse = (async function* () {
        yield {
          candidates: [
            {
              content: { parts: [{ text: 'second' }], role: 'model' },
              finishReason: 'STOP',
            },
          ],
        } as unknown as GenerateContentResponse;
      })();
      vi.mocked(mockContentGenerator.generateContentStream)
        .mockResolvedValueOnce(firstResponse)
        .mockResolvedValueOnce(secondResponse);

      const stream = await chat.sendMessageStream(
        { model: 'm31a-pro', isChatModel: true },
        'test',
        'prompt-retry-once-reselect',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of stream) {
        // consume
      }

      expect(
        mockContentGenerator.generateContentStream,
      ).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          model: 'model-a',
          config: expect.objectContaining({ temperature: 0.2 }),
        }),
        expect.any(String),
        LlmRole.MAIN,
      );
      expect(
        mockContentGenerator.generateContentStream,
      ).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          model: 'nvidia/nemotron-3-ultra-550b-a55b',
          config: expect.objectContaining({ temperature: 0.8 }),
        }),
        expect.any(String),
        LlmRole.MAIN,
      );
    });
  });

  describe('Hook execution control', () => {
    let mockHookSystem: HookSystem;
    beforeEach(() => {
      vi.mocked(mockConfig.getEnableHooks).mockReturnValue(true);

      mockHookSystem = {
        fireBeforeModelEvent: vi.fn().mockResolvedValue({ blocked: false }),
        fireAfterModelEvent: vi.fn().mockResolvedValue({ response: {} }),
        fireBeforeToolSelectionEvent: vi.fn().mockResolvedValue({}),
      } as unknown as HookSystem;
      mockConfig.getHookSystem = vi.fn().mockReturnValue(mockHookSystem);
    });

    it('should yield AGENT_EXECUTION_STOPPED when BeforeModel hook stops execution', async () => {
      vi.mocked(mockHookSystem.fireBeforeModelEvent).mockResolvedValue({
        blocked: true,
        stopped: true,
        reason: 'stopped by hook',
      });

      const stream = await chat.sendMessageStream(
        { model: 'm31a-pro' },
        'test',
        'prompt-id',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      const events: StreamEvent[] = [];
      for await (const event of stream) {
        events.push(event);
      }

      expect(events).toHaveLength(1);
      expect(events[0]).toEqual({
        type: StreamEventType.AGENT_EXECUTION_STOPPED,
        reason: 'stopped by hook',
      });
    });

    it('should yield AGENT_EXECUTION_BLOCKED and synthetic response when BeforeModel hook blocks execution', async () => {
      const syntheticResponse = {
        candidates: [{ content: { parts: [{ text: 'blocked' }] } }],
      } as GenerateContentResponse;

      vi.mocked(mockHookSystem.fireBeforeModelEvent).mockResolvedValue({
        blocked: true,
        reason: 'blocked by hook',
        syntheticResponse,
      });

      const stream = await chat.sendMessageStream(
        { model: 'm31a-pro' },
        'test',
        'prompt-id',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      const events: StreamEvent[] = [];
      for await (const event of stream) {
        events.push(event);
      }

      expect(events).toHaveLength(2);
      expect(events[0]).toEqual({
        type: StreamEventType.AGENT_EXECUTION_BLOCKED,
        reason: 'blocked by hook',
      });
      expect(events[1]).toEqual({
        type: StreamEventType.CHUNK,
        value: syntheticResponse,
      });
    });

    it('should yield AGENT_EXECUTION_STOPPED when AfterModel hook stops execution', async () => {
      // Mock content generator to return a stream
      vi.mocked(mockContentGenerator.generateContentStream).mockResolvedValue(
        (async function* () {
          yield {
            candidates: [{ content: { parts: [{ text: 'response' }] } }],
          } as unknown as GenerateContentResponse;
        })(),
      );

      vi.mocked(mockHookSystem.fireAfterModelEvent).mockResolvedValue({
        response: {} as GenerateContentResponse,
        stopped: true,
        reason: 'stopped by after hook',
      });

      const stream = await chat.sendMessageStream(
        { model: 'm31a-pro' },
        'test',
        'prompt-id',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      const events: StreamEvent[] = [];
      for await (const event of stream) {
        events.push(event);
      }

      expect(events).toContainEqual({
        type: StreamEventType.AGENT_EXECUTION_STOPPED,
        reason: 'stopped by after hook',
      });
    });

    it('should yield AGENT_EXECUTION_BLOCKED and response when AfterModel hook blocks execution', async () => {
      const response = {
        candidates: [{ content: { parts: [{ text: 'response' }] } }],
      } as unknown as GenerateContentResponse;

      // Mock content generator to return a stream
      vi.mocked(mockContentGenerator.generateContentStream).mockResolvedValue(
        (async function* () {
          yield response;
        })(),
      );

      vi.mocked(mockHookSystem.fireAfterModelEvent).mockResolvedValue({
        response,
        blocked: true,
        reason: 'blocked by after hook',
      });

      const stream = await chat.sendMessageStream(
        { model: 'm31a-pro' },
        'test',
        'prompt-id',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      const events: StreamEvent[] = [];
      for await (const event of stream) {
        events.push(event);
      }

      expect(events).toContainEqual({
        type: StreamEventType.AGENT_EXECUTION_BLOCKED,
        reason: 'blocked by after hook',
      });
      // Should also contain the chunk (hook response)
      expect(events).toContainEqual({
        type: StreamEventType.CHUNK,
        value: response,
      });
    });
  });

  describe('automated binary injection', () => {
    it('should expand history with synthetic turns when __binary_injection__ is detected', async () => {
      const audioParts = [
        {
          functionResponse: {
            id: 'call-123',
            name: 'read_file',
            response: {
              output: 'Success',
              [BINARY_INJECTION_KEY]: [
                { inlineData: { mimeType: 'audio/mpeg', data: 'base64' } },
              ],
            },
          },
        },
      ];

      // Mock API to capture the history it receives
      let capturedContents: Content[] = [];
      vi.mocked(mockContentGenerator.generateContentStream).mockImplementation(
        async (req) => {
          capturedContents = req.contents as Content[];
          return (async function* () {
            yield {
              candidates: [
                {
                  content: { parts: [{ text: 'Analysis done' }] },
                  finishReason: 'STOP',
                },
              ],
            } as unknown as GenerateContentResponse;
          })();
        },
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-pro' },
        audioParts,
        'test-id',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      for await (const _ of stream) {
        // No-op
      }

      // Verify durable synthetic turns in agentHistory
      const recorded = chat.agentHistory.get();
      expect(recorded[0].content.role).toBe('user');
      expect(recorded[0].content.parts![0].functionResponse!.response).toEqual({
        output: 'Success',
      });
      expect(recorded[1].content.role).toBe('model');
      expect(recorded[1].content.parts![0].text).toContain(
        'Binary content received',
      );
      expect(recorded[1].content.parts![0].thoughtSignature).toBe(
        SYNTHETIC_THOUGHT_SIGNATURE,
      );
      expect(recorded[2].content.role).toBe('user');
      expect(recorded[2].content.parts![0].inlineData!.mimeType).toBe(
        'audio/mpeg',
      );

      // Outbound request strips synthetic thought ack and coalesces the user parts
      expect(capturedContents).toHaveLength(1);
      expect(capturedContents[0].role).toBe('user');
      expect(capturedContents[0].parts).toHaveLength(2);
      expect(capturedContents[0].parts![0].functionResponse!.response).toEqual({
        output: 'Success',
      });
      expect(capturedContents[0].parts![1].inlineData!.mimeType).toBe(
        'audio/mpeg',
      );
    });

    it('should handle multiple parallel binary injections', async () => {
      const parallelParts = [
        {
          functionResponse: {
            id: 'call-1',
            name: 'read_file',
            response: {
              output: 'Success 1',
              [BINARY_INJECTION_KEY]: [
                { inlineData: { mimeType: 'audio/mpeg', data: 'audio1' } },
              ],
            },
          },
        },
        {
          functionResponse: {
            id: 'call-2',
            name: 'read_file',
            response: {
              output: 'Success 2',
              [BINARY_INJECTION_KEY]: [
                { inlineData: { mimeType: 'video/mp4', data: 'video2' } },
              ],
            },
          },
        },
      ];

      let capturedContents: Content[] = [];
      vi.mocked(mockContentGenerator.generateContentStream).mockImplementation(
        async (req) => {
          capturedContents = req.contents as Content[];
          return (async function* () {
            yield {
              candidates: [
                {
                  content: { parts: [{ text: 'Done' }] },
                  finishReason: 'STOP',
                },
              ],
            } as unknown as GenerateContentResponse;
          })();
        },
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-pro' },
        parallelParts,
        'test-id',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      for await (const _ of stream) {
        // No-op
      }

      // Outbound request strips synthetic thought ack and coalesces cleaned responses + binary parts
      expect(capturedContents).toHaveLength(1);
      expect(capturedContents[0].parts).toHaveLength(4);
      expect(capturedContents[0].parts![0].functionResponse!.response).toEqual({
        output: 'Success 1',
      });
      expect(capturedContents[0].parts![1].functionResponse!.response).toEqual({
        output: 'Success 2',
      });
      expect(capturedContents[0].parts![2].inlineData!.mimeType).toBe(
        'audio/mpeg',
      );
      expect(capturedContents[0].parts![3].inlineData!.mimeType).toBe(
        'video/mp4',
      );
    });

    it('should preserve all synthetic binary injection turns when the stream fails', async () => {
      const initialHistoryLength = chat.agentHistory.length;
      const audioParts = [
        {
          functionResponse: {
            id: 'call-123',
            name: 'read_file',
            response: {
              output: 'Success',
              [BINARY_INJECTION_KEY]: [
                { inlineData: { mimeType: 'audio/mpeg', data: 'base64' } },
              ],
            },
          },
        },
      ];

      // Setup: Stream that throws an error
      vi.mocked(mockContentGenerator.generateContentStream).mockRejectedValue(
        new Error('API error during binary injection stream'),
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-pro' },
        audioParts,
        'test-id',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      await expect(
        (async () => {
          for await (const _ of stream) {
            // consume stream
          }
        })(),
      ).rejects.toThrow('API error during binary injection stream');

      // Verify that history has been preserved: all 3 synthetic binary
      // injection turns are kept, plus the placeholder model turn closing
      // the failed stream (issue #161).
      expect(chat.agentHistory.length).toBe(initialHistoryLength + 4);
      const binaryTurns = chat.agentHistory.get();
      const binaryMarkerText =
        binaryTurns[initialHistoryLength + 3].content.parts?.[0]?.text ?? '';
      expect(binaryMarkerText).toContain(INTERRUPTED_RESPONSE_PLACEHOLDER);
      expect(binaryMarkerText).toContain(
        'API error during binary injection stream',
      );
    });
  });

  describe('recordCompletedToolCalls', () => {
    it('should use originalRequestName and originalRequestArgs if present', () => {
      const completedCall: CompletedToolCall = {
        status: CoreToolCallStatus.Success,
        request: {
          callId: 'call-1',
          name: 'tail-tool',
          args: { tail: 'args' },
          originalRequestName: 'original-tool',
          originalRequestArgs: { original: 'args' },
          isClientInitiated: false,
          prompt_id: 'p1',
        },
        response: {
          callId: 'call-1',
          responseParts: [{ text: 'response' }],
          resultDisplay: undefined,
          error: undefined,
          errorType: undefined,
        },
        tool: new MockTool({ name: 'mock-tool' }),
        invocation: new MockTool({ name: 'mock-tool' }).build({ key: 'value' }),
      };

      const spy = vi.spyOn(chat.getChatRecordingService(), 'recordToolCalls');

      chat.recordCompletedToolCalls('test-model', [completedCall]);

      expect(spy).toHaveBeenCalledWith('test-model', [
        expect.objectContaining({
          id: 'call-1',
          name: 'original-tool',
          args: { original: 'args' },
          result: [{ text: 'response' }],
        }),
      ]);
    });

    it('should fall back to request name and args if original are not present', () => {
      const completedCall: CompletedToolCall = {
        status: CoreToolCallStatus.Success,
        request: {
          callId: 'call-1',
          name: 'tool-name',
          args: { key: 'value' },
          isClientInitiated: false,
          prompt_id: 'p1',
        },
        response: {
          callId: 'call-1',
          responseParts: [{ text: 'response' }],
          resultDisplay: undefined,
          error: undefined,
          errorType: undefined,
        },
        tool: new MockTool({ name: 'mock-tool' }),
        invocation: new MockTool({ name: 'mock-tool' }).build({ key: 'value' }),
      };

      const spy = vi.spyOn(chat.getChatRecordingService(), 'recordToolCalls');

      chat.recordCompletedToolCalls('test-model', [completedCall]);

      expect(spy).toHaveBeenCalledWith('test-model', [
        expect.objectContaining({
          id: 'call-1',
          name: 'tool-name',
          args: { key: 'value' },
          result: [{ text: 'response' }],
        }),
      ]);
    });
  });

  describe('stripToolCallIdPrefixes', () => {
    it('should strip tool name prefix matching the tool name', () => {
      const contents: Content[] = [
        {
          role: 'model',
          parts: [
            {
              functionCall: {
                id: 'my_tool__call_123',
                name: 'my_tool',
                args: {},
              },
            },
          ],
        },
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                id: 'my_tool__call_123',
                name: 'my_tool',
                response: { result: 'success' },
              },
            },
          ],
        },
      ];

      const stripped = stripToolCallIdPrefixes(contents);
      expect(stripped[0].parts![0].functionCall!.id).toBe('call_123');
      expect(stripped[1].parts![0].functionResponse!.id).toBe('call_123');
    });

    it('should correctly handle tool names that contain double underscores', () => {
      const contents: Content[] = [
        {
          role: 'model',
          parts: [
            {
              functionCall: {
                id: 'my__custom__tool__call_abc',
                name: 'my__custom__tool',
                args: {},
              },
            },
          ],
        },
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                id: 'my__custom__tool__call_abc',
                name: 'my__custom__tool',
                response: { result: 'success' },
              },
            },
          ],
        },
      ];

      const stripped = stripToolCallIdPrefixes(contents);
      expect(stripped[0].parts![0].functionCall!.id).toBe('call_abc');
      expect(stripped[1].parts![0].functionResponse!.id).toBe('call_abc');
    });

    it('should not strip if prefix does not match the tool name', () => {
      const contents: Content[] = [
        {
          role: 'model',
          parts: [
            {
              functionCall: {
                id: 'other_tool__call_123',
                name: 'my_tool',
                args: {},
              },
            },
          ],
        },
      ];

      const stripped = stripToolCallIdPrefixes(contents);
      expect(stripped[0].parts![0].functionCall!.id).toBe(
        'other_tool__call_123',
      );
    });

    it('should correctly handle fallback to generic_tool when name is missing or has whitespace', () => {
      const contents: Content[] = [
        {
          role: 'model',
          parts: [
            {
              functionCall: {
                id: 'generic_tool__call_123',
                name: '  ',
                args: {},
              },
            },
          ],
        },
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                id: 'generic_tool__call_123',
                name: undefined as unknown as string,
                response: { result: 'success' },
              },
            },
          ],
        },
      ];

      const stripped = stripToolCallIdPrefixes(contents);
      expect(stripped[0].parts![0].functionCall!.id).toBe('call_123');
      expect(stripped[1].parts![0].functionResponse!.id).toBe('call_123');
    });

    it('should preserve functionResponse parts when stripping prefix', () => {
      const contents: Content[] = [
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                id: 'my_tool__call_123',
                name: 'my_tool',
                response: { result: 'success' },
                parts: [{ inlineData: { mimeType: 'image/png', data: 'abc' } }],
              },
            },
          ],
        },
      ];

      const stripped = stripToolCallIdPrefixes(contents);
      expect(stripped[0].parts![0].functionResponse!.id).toBe('call_123');
      expect(stripped[0].parts![0].functionResponse!.parts).toEqual([
        { inlineData: { mimeType: 'image/png', data: 'abc' } },
      ]);
    });

    it('should remove turns whose parts become empty after removing empty text parts', () => {
      const contents: Content[] = [
        {
          role: 'user',
          parts: [{ text: 'valid message' }],
        },
        {
          role: 'user',
          parts: [{ text: '' }],
        },
      ];

      const stripped = stripToolCallIdPrefixes(contents);
      expect(stripped).toHaveLength(1);
      expect(stripped[0].parts).toEqual([{ text: 'valid message' }]);
    });
  });

  describe('coalesceConsecutiveRoles', () => {
    it('should return empty history if empty array is passed', () => {
      expect(coalesceConsecutiveRoles([])).toEqual([]);
    });

    it('should not modify history when roles alternate correctly', () => {
      const history: HistoryTurn[] = [
        { id: '1', content: { role: 'user', parts: [{ text: 'hello' }] } },
        { id: '2', content: { role: 'model', parts: [{ text: 'hi' }] } },
        {
          id: '3',
          content: { role: 'user', parts: [{ text: 'how are you?' }] },
        },
      ];
      expect(coalesceConsecutiveRoles(history)).toEqual(history);
    });

    it('should coalesce consecutive user turns', () => {
      const history: HistoryTurn[] = [
        { id: '1', content: { role: 'user', parts: [{ text: 'hello' }] } },
        { id: '2', content: { role: 'user', parts: [{ text: 'world' }] } },
      ];
      expect(coalesceConsecutiveRoles(history)).toEqual([
        {
          id: '1',
          content: {
            role: 'user',
            parts: [{ text: 'hello' }, { text: 'world' }],
          },
        },
      ]);
    });

    it('should handle undefined or missing parts gracefully', () => {
      const history: HistoryTurn[] = [
        { id: '1', content: { role: 'user' } },
        { id: '2', content: { role: 'user', parts: [{ text: 'world' }] } },
      ];
      expect(coalesceConsecutiveRoles(history)).toEqual([
        {
          id: '1',
          content: {
            role: 'user',
            parts: [{ text: 'world' }],
          },
        },
      ]);
    });

    it('should not coalesce turns if roles are undefined', () => {
      const history: HistoryTurn[] = [
        { id: '1', content: { parts: [{ text: 'hello' }] } },
        { id: '2', content: { parts: [{ text: 'world' }] } },
      ];
      expect(coalesceConsecutiveRoles(history)).toEqual(history);
    });
  });

  describe('stripThoughts', () => {
    it('should return empty history if empty array is passed', () => {
      expect(stripThoughts([])).toEqual([]);
    });

    it('should strip thought parts and keep the turn if other parts remain', () => {
      const history: HistoryTurn[] = [
        {
          id: '1',
          content: {
            role: 'model',
            parts: [
              { text: 'internal monologue', thought: true } as unknown as Part,
              { text: 'visible response' },
            ],
          },
        },
      ];
      expect(stripThoughts(history)).toEqual([
        {
          id: '1',
          content: {
            role: 'model',
            parts: [{ text: 'visible response' }],
          },
        },
      ]);
    });

    it('should completely remove a turn if all its parts are thought parts', () => {
      const history: HistoryTurn[] = [
        {
          id: '1',
          content: {
            role: 'user',
            parts: [{ text: 'hello' }],
          },
        },
        {
          id: '2',
          content: {
            role: 'model',
            parts: [
              { text: 'internal monologue', thought: true } as unknown as Part,
            ],
          },
        },
      ];
      expect(stripThoughts(history)).toEqual([
        {
          id: '1',
          content: {
            role: 'user',
            parts: [{ text: 'hello' }],
          },
        },
      ]);
    });

    it('should preserve turns that do not have parts arrays', () => {
      const history: HistoryTurn[] = [{ id: '1', content: { role: 'user' } }];
      expect(stripThoughts(history)).toEqual(history);
    });

    it('should preserve top-level metadata when stripping thoughts', () => {
      const history: HistoryTurn[] = [
        {
          id: '1',
          content: {
            role: 'model',
            parts: [
              { text: 'internal monologue', thought: true } as unknown as Part,
              { text: 'visible response' },
            ],
          },
          // top-level turn metadata
          timestamp: '2026-07-23T00:00:00.000Z',
          metadata: { some: 'value' },
        } as unknown as HistoryTurn,
      ];
      const stripped = stripThoughts(history);
      expect(stripped).toHaveLength(1);
      expect(stripped[0]).toHaveProperty(
        'timestamp',
        '2026-07-23T00:00:00.000Z',
      );
      expect(stripped[0]).toHaveProperty('metadata', { some: 'value' });
    });
  });

  describe('isValidContent via curated history', () => {
    it('should strip turns with truly empty text parts and no other keys', () => {
      const chat = new M31aChat(mockConfig, '', [], []);
      chat.setHistory([
        { role: 'user', parts: [{ text: 'User prompt' }] },
        { role: 'model', parts: [{ text: '' }] },
      ]);
      // Curated history should strip the invalid model turn
      const history = chat.getHistory(true);
      expect(history).toHaveLength(1);
      expect(history[0].role).toBe('user');
    });

    it('should preserve turns with empty text parts that contain functionCall', () => {
      const chat = new M31aChat(mockConfig, '', [], []);
      chat.setHistory([
        { role: 'user', parts: [{ text: 'User prompt' }] },
        {
          role: 'model',
          parts: [
            {
              text: '',
              functionCall: { name: 'test_tool', args: {} },
            },
          ],
        },
      ]);
      // Curated history should preserve the valid model turn because of functionCall
      const history = chat.getHistory(true);
      expect(history).toHaveLength(2);
      expect(history[1].role).toBe('model');
    });

    it('should preserve turns with empty text parts that contain functionResponse, inlineData, or fileData', () => {
      const chat = new M31aChat(mockConfig, '', [], []);
      chat.setHistory([
        { role: 'user', parts: [{ text: 'User prompt' }] },
        {
          role: 'model',
          parts: [
            {
              text: '',
              functionResponse: { name: 'test_tool', response: {} },
            },
          ],
        },
      ]);
      const history = chat.getHistory(true);
      expect(history).toHaveLength(2);
      expect(history[1].role).toBe('model');
    });

    it('should preserve turns with empty text parts that contain executableCode or codeExecutionResult', () => {
      const chat = new M31aChat(mockConfig, '', [], []);
      chat.setHistory([
        { role: 'user', parts: [{ text: 'User prompt' }] },
        {
          role: 'model',
          parts: [
            {
              text: '',
              executableCode: {
                language: Language.PYTHON,
                code: 'print("test")',
              },
            },
          ],
        },
      ]);
      const history = chat.getHistory(true);
      expect(history).toHaveLength(2);
      expect(history[1].role).toBe('model');
    });

    it('should strip turns where all parts only contain thoughtSignature or empty text', () => {
      const chat = new M31aChat(mockConfig, '', [], []);
      chat.setHistory([
        { role: 'user', parts: [{ text: 'User prompt' }] },
        {
          role: 'model',
          parts: [{ thoughtSignature: 'sig-only' } as Part],
        },
      ]);
      const history = chat.getHistory(true);
      expect(history).toHaveLength(1);
      expect(history[0].role).toBe('user');
    });

    it('should preserve turns that contain valid parts alongside a trailing thoughtSignature-only part', () => {
      const chat = new M31aChat(mockConfig, '', [], []);
      chat.setHistory([
        { role: 'user', parts: [{ text: 'User prompt' }] },
        {
          role: 'model',
          parts: [
            { text: 'Valid response text' },
            { thoughtSignature: 'sig-trailing' } as Part,
          ],
        },
      ]);
      const history = chat.getHistory(true);
      expect(history).toHaveLength(2);
      expect(history[1].role).toBe('model');
    });
  });

  describe('applyRetryNudge', () => {
    it('should return original contents if nudge message is empty', () => {
      const contents: Content[] = [
        { role: 'user', parts: [{ text: 'Hello' }] },
      ];
      const result = applyRetryNudge(contents, '');
      expect(result).toEqual(contents);
    });

    it('should append THINKING_ONLY_NUDGE_MESSAGE to the final user turn', () => {
      const contents: Content[] = [
        { role: 'user', parts: [{ text: 'Hello' }] },
      ];
      const result = applyRetryNudge(contents, THINKING_ONLY_NUDGE_MESSAGE);
      expect(result).toHaveLength(1);
      expect(result[0].parts).toHaveLength(2);
      expect(result[0].parts![0].text).toBe('Hello');
      expect(result[0].parts![1].text).toBe('\n' + THINKING_ONLY_NUDGE_MESSAGE);
    });

    it('should append NO_RESPONSE_TEXT_NUDGE_MESSAGE to the final user turn', () => {
      const contents: Content[] = [
        { role: 'user', parts: [{ text: 'Hello' }] },
      ];
      const result = applyRetryNudge(contents, NO_RESPONSE_TEXT_NUDGE_MESSAGE);
      expect(result).toHaveLength(1);
      expect(result[0].parts).toHaveLength(2);
      expect(result[0].parts![0].text).toBe('Hello');
      expect(result[0].parts![1].text).toBe(
        '\n' + NO_RESPONSE_TEXT_NUDGE_MESSAGE,
      );
    });

    it('should create a new user turn if history is empty', () => {
      const result = applyRetryNudge([], THINKING_ONLY_NUDGE_MESSAGE);
      expect(result).toHaveLength(1);
      expect(result[0].role).toBe('user');
      expect(result[0].parts).toEqual([{ text: THINKING_ONLY_NUDGE_MESSAGE }]);
    });

    it('should create a new user turn if the last turn is from model', () => {
      const contents: Content[] = [
        { role: 'model', parts: [{ text: 'AI response' }] },
      ];
      const result = applyRetryNudge(contents, NO_RESPONSE_TEXT_NUDGE_MESSAGE);
      expect(result).toHaveLength(2);
      expect(result[0]).toEqual(contents[0]);
      expect(result[1].role).toBe('user');
      expect(result[1].parts).toEqual([
        { text: NO_RESPONSE_TEXT_NUDGE_MESSAGE },
      ]);
    });

    it('should insert synthetic model turn and dedicated user turn if the last turn is user with functionResponse', () => {
      const contents: Content[] = [
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: 'Edit',
                response: { result: 'success' },
              },
            },
          ],
        },
      ];
      const result = applyRetryNudge(contents, NO_RESPONSE_TEXT_NUDGE_MESSAGE);
      expect(result).toHaveLength(3);
      expect(result[0]).toEqual(contents[0]);
      expect(result[1].role).toBe('model');
      expect(result[1].parts).toEqual([
        { text: '[Tool execution completed.]' },
      ]);
      expect(result[2].role).toBe('user');
      expect(result[2].parts).toEqual([
        { text: NO_RESPONSE_TEXT_NUDGE_MESSAGE },
      ]);
    });

    it('should not duplicate the nudge message if it is already present in contents', () => {
      const contents: Content[] = [
        {
          role: 'user',
          parts: [{ text: 'Hello\n' + THINKING_ONLY_NUDGE_MESSAGE }],
        },
      ];
      const result = applyRetryNudge(contents, THINKING_ONLY_NUDGE_MESSAGE);
      expect(result).toEqual(contents);
    });
  });

  describe('Terminal user turn invariant enforcement and request contents integrity', () => {
    it('should ensure request contents end with a valid user turn when history ends with a model turn after rewind and trailing turn thoughts are stripped', async () => {
      chat.setHistory([
        { role: 'user', parts: [{ text: 'Read package.json' }] },
        {
          role: 'model',
          parts: [{ text: 'Here is the summary of package.json.' }],
        },
      ]);

      let capturedContents: Content[] | undefined;
      vi.mocked(mockContentGenerator.generateContentStream).mockImplementation(
        async (params) => {
          capturedContents = params.contents as Content[];
          return (async function* (): AsyncGenerator<GenerateContentResponse> {
            yield {
              candidates: [
                {
                  content: {
                    role: 'model',
                    parts: [{ text: 'Response' }],
                  },
                  finishReason: 'STOP' as unknown as undefined,
                },
              ],
            } as unknown as GenerateContentResponse;
          })();
        },
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.5-pro' },
        [{ text: 'internal reasoning only', thought: true } as Part],
        'prompt-after-rewind',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      for await (const _ of stream) {
        // consume
      }

      expect(capturedContents).toBeDefined();
      const lastContent = capturedContents![capturedContents!.length - 1];
      expect(lastContent.role).toBe('user');
      expect(lastContent.parts?.length).toBeGreaterThan(0);
    });

    it('should ensure request contents end with a valid user turn after interrupted tool turn closure', async () => {
      chat.setHistory([
        { role: 'user', parts: [{ text: 'Search for files' }] },
        {
          role: 'model',
          parts: [
            {
              functionCall: {
                id: 'call_1',
                name: 'grep_search',
                args: { query: 'files' },
              },
              thoughtSignature: 'skip_thought_signature_validator',
            },
          ],
        },
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                id: 'call_1',
                name: 'grep_search',
                response: { output: 'file.txt' },
              },
            },
          ],
        },
      ]);

      let capturedContents: Content[] | undefined;
      vi.mocked(mockContentGenerator.generateContentStream).mockImplementation(
        async (params) => {
          capturedContents = params.contents as Content[];
          return (async function* (): AsyncGenerator<GenerateContentResponse> {
            yield {
              candidates: [
                {
                  content: {
                    role: 'model',
                    parts: [{ text: 'Response' }],
                  },
                  finishReason: 'STOP' as unknown as undefined,
                },
              ],
            } as unknown as GenerateContentResponse;
          })();
        },
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.5-pro' },
        [{ text: '' }],
        'prompt-after-interrupt',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      for await (const _ of stream) {
        // consume
      }

      expect(capturedContents).toBeDefined();
      const lastContent = capturedContents![capturedContents!.length - 1];
      expect(lastContent.role).toBe('user');
      expect(lastContent.parts?.length).toBeGreaterThan(0);
      expect(
        capturedContents!.some((c) =>
          c.parts?.some((p) => p.text === INTERRUPTED_RESPONSE_PLACEHOLDER),
        ),
      ).toBe(true);
    });

    it('should not skip recording user turn when context management is enabled and preceding turn is a model turn with matching text', async () => {
      vi.mocked(mockConfig.isContextManagementEnabled).mockReturnValue(true);

      const turns: HistoryTurn[] = [
        { id: 'u1', content: { role: 'user', parts: [{ text: 'Say yes' }] } },
        { id: 'm1', content: { role: 'model', parts: [{ text: 'yes' }] } },
      ];
      chat.setHistory(turns);

      let capturedContents: Content[] | undefined;
      vi.mocked(mockContentGenerator.generateContentStream).mockImplementation(
        async (params) => {
          capturedContents = params.contents as Content[];
          return (async function* (): AsyncGenerator<GenerateContentResponse> {
            yield {
              candidates: [
                {
                  content: {
                    role: 'model',
                    parts: [{ text: 'Response' }],
                  },
                  finishReason: 'STOP' as unknown as undefined,
                },
              ],
            } as unknown as GenerateContentResponse;
          })();
        },
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.5-pro' },
        'yes',
        'prompt-cm-dedup',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      for await (const _ of stream) {
        // consume
      }

      expect(capturedContents).toBeDefined();
      const lastContent = capturedContents![capturedContents!.length - 1];
      expect(lastContent.role).toBe('user');
      expect(lastContent.parts).toEqual([{ text: 'yes' }]);
    });

    it('should ensure request contents end with a valid user turn when apiHistoryOverride has a thought-only trailing turn', async () => {
      const apiHistoryOverride: Content[] = [
        { role: 'user', parts: [{ text: 'Initial question' }] },
        { role: 'model', parts: [{ text: 'Initial answer' }] },
        {
          role: 'user',
          parts: [{ text: 'internal thought only', thought: true } as Part],
        },
      ];

      let capturedContents: Content[] | undefined;
      vi.mocked(mockContentGenerator.generateContentStream).mockImplementation(
        async (params) => {
          capturedContents = params.contents as Content[];
          return (async function* (): AsyncGenerator<GenerateContentResponse> {
            yield {
              candidates: [
                {
                  content: {
                    role: 'model',
                    parts: [{ text: 'Response' }],
                  },
                  finishReason: 'STOP' as unknown as undefined,
                },
              ],
            } as unknown as GenerateContentResponse;
          })();
        },
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.5-pro' },
        'Follow-up question',
        'prompt-override',
        new AbortController().signal,
        LlmRole.MAIN,
        undefined,
        apiHistoryOverride,
      );

      for await (const _ of stream) {
        // consume
      }

      expect(capturedContents).toBeDefined();
      const lastContent = capturedContents![capturedContents!.length - 1];
      expect(lastContent.role).toBe('user');
      expect(lastContent.parts?.length).toBeGreaterThan(0);
    });

    it('should synthesize functionResponse with generic_tool fallback when trailing functionCall has missing or whitespace name', async () => {
      chat.setHistory([
        { role: 'user', parts: [{ text: 'Run tool' }] },
        {
          role: 'model',
          parts: [
            {
              functionCall: {
                id: 'call_fallback',
                name: '   ',
                args: {},
              },
            },
          ],
        },
      ]);

      let capturedContents: Content[] | undefined;
      vi.mocked(mockContentGenerator.generateContentStream).mockImplementation(
        async (params) => {
          capturedContents = params.contents as Content[];
          return (async function* (): AsyncGenerator<GenerateContentResponse> {
            yield {
              candidates: [
                {
                  content: {
                    role: 'model',
                    parts: [{ text: 'Response' }],
                  },
                  finishReason: 'STOP' as unknown as undefined,
                },
              ],
            } as unknown as GenerateContentResponse;
          })();
        },
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.5-pro' },
        [{ text: '' }],
        'prompt-tool-fallback',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      for await (const _ of stream) {
        // consume
      }

      expect(capturedContents).toBeDefined();
      expect(capturedContents![2]).toEqual({
        role: 'user',
        parts: [
          {
            functionResponse: {
              name: 'generic_tool',
              id: 'call_fallback',
              response: {
                error: INTERRUPTED_TOOL_RESPONSE_ERROR,
              },
            },
          },
        ],
      });
      const lastTurn = capturedContents![capturedContents!.length - 1];
      expect(lastTurn).toEqual({
        role: 'user',
        parts: [{ text: CONTINUE_PROMPT_TEXT }],
      });
    });

    it('should synthesize matching functionResponse before follow-up user text prompt when preceding turn has unclosed functionCall', async () => {
      chat.setHistory([
        { role: 'user', parts: [{ text: 'Please read the file' }] },
        {
          role: 'model',
          parts: [
            {
              functionCall: {
                id: 'call_read',
                name: 'read_file',
                args: { path: 'foo.ts' },
              },
            },
          ],
        },
      ]);

      let capturedContents: Content[] | undefined;
      vi.mocked(mockContentGenerator.generateContentStream).mockImplementation(
        async (params) => {
          capturedContents = params.contents as Content[];
          return (async function* (): AsyncGenerator<GenerateContentResponse> {
            yield {
              candidates: [
                {
                  content: {
                    role: 'model',
                    parts: [{ text: 'Understood, doing something else.' }],
                  },
                  finishReason: 'STOP' as unknown as undefined,
                },
              ],
            } as unknown as GenerateContentResponse;
          })();
        },
      );

      const recordMessageSpy = vi.spyOn(
        chat.getChatRecordingService(),
        'recordMessage',
      );
      const recordSyntheticMessageSpy = vi.spyOn(
        chat.getChatRecordingService(),
        'recordSyntheticMessage',
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.5-pro' },
        [{ text: 'Nevermind, do something else.' }],
        'prompt-followup',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      for await (const _ of stream) {
        // consume
      }

      expect(capturedContents).toBeDefined();
      expect(capturedContents).toEqual([
        { role: 'user', parts: [{ text: 'Please read the file' }] },
        {
          role: 'model',
          parts: [
            {
              functionCall: {
                id: 'call_read',
                name: 'read_file',
                args: { path: 'foo.ts' },
              },
              thoughtSignature: SYNTHETIC_THOUGHT_SIGNATURE,
            },
          ],
        },
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: 'read_file',
                id: 'call_read',
                response: { error: INTERRUPTED_TOOL_RESPONSE_ERROR },
              },
            },
          ],
        },
        {
          role: 'model',
          parts: [{ text: INTERRUPTED_RESPONSE_PLACEHOLDER }],
        },
        {
          role: 'user',
          parts: [{ text: 'Nevermind, do something else.' }],
        },
      ]);

      // The synthetic response and the user's prompt are recorded as separate
      // messages; the prompt is not mixed with functionResponse parts.
      expect(recordSyntheticMessageSpy).toHaveBeenCalledWith('user', [
        {
          functionResponse: {
            name: 'read_file',
            id: 'call_read',
            response: { error: INTERRUPTED_TOOL_RESPONSE_ERROR },
          },
        },
      ]);
      expect(recordMessageSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'user',
          content: [{ text: 'Nevermind, do something else.' }],
        }),
      );
    });

    it('should re-coalesce adjacent turns of same role when interior empty user turn is stripped', () => {
      const input: Content[] = [
        {
          role: 'model',
          parts: [{ text: 'Step 1 output' }],
        },
        {
          role: 'user',
          parts: [{ text: '' }],
        },
        {
          role: 'model',
          parts: [{ text: 'Step 2 output' }],
        },
      ];

      const stripped = stripToolCallIdPrefixes(input);
      expect(stripped.length).toBe(1);
      expect(stripped[0].role).toBe('model');
      expect(stripped[0].parts).toEqual([
        { text: 'Step 1 output' },
        { text: 'Step 2 output' },
      ]);
    });

    it('should not add synthetic turns to history or the session log across retries', async () => {
      const recordSyntheticMessageSpy = vi.spyOn(
        chat.getChatRecordingService(),
        'recordSyntheticMessage',
      );
      const apiHistoryOverride: Content[] = [
        { role: 'user', parts: [{ text: 'Initial question' }] },
        { role: 'model', parts: [{ text: 'Initial answer' }] },
      ];

      const capturedContents: Content[][] = [];
      vi.mocked(mockContentGenerator.generateContentStream)
        // Attempt 1: thought-only response triggers a mid-stream retry.
        .mockImplementationOnce(async (params) => {
          capturedContents.push(params.contents as Content[]);
          return (async function* () {
            yield {
              candidates: [
                {
                  content: {
                    role: 'model',
                    parts: [{ thought: true, text: 'thinking' }],
                  },
                  finishReason: 'STOP',
                },
              ],
            } as unknown as GenerateContentResponse;
          })();
        })
        // Attempt 2: valid response.
        .mockImplementationOnce(async (params) => {
          capturedContents.push(params.contents as Content[]);
          return (async function* () {
            yield {
              candidates: [
                {
                  content: { role: 'model', parts: [{ text: 'Answer' }] },
                  finishReason: 'STOP',
                },
              ],
            } as unknown as GenerateContentResponse;
          })();
        });

      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.0-flash' },
        'Follow-up question',
        'prompt-retry-normalization',
        new AbortController().signal,
        LlmRole.MAIN,
        undefined,
        apiHistoryOverride,
      );
      for await (const _ of stream) {
        // consume
      }

      expect(capturedContents).toHaveLength(2);
      expect(capturedContents[0].at(-1)).toEqual({
        role: 'user',
        parts: [{ text: CONTINUE_PROMPT_TEXT }],
      });
      expect(recordSyntheticMessageSpy).not.toHaveBeenCalled();
      expect(chat.getHistory()).toEqual([
        { role: 'user', parts: [{ text: 'Follow-up question' }] },
        { role: 'model', parts: [{ text: 'Answer' }] },
      ]);
      expect(apiHistoryOverride).toHaveLength(2);
    });

    it('should populate a trailing empty model turn after a tool response in place', async () => {
      chat.setHistory([
        { id: 'u1', content: { role: 'user', parts: [{ text: 'Search' }] } },
        {
          id: 'm1',
          content: {
            role: 'model',
            parts: [{ functionCall: { id: 'c1', name: 'grep', args: {} } }],
          },
        },
        {
          id: 'u2',
          content: {
            role: 'user',
            parts: [
              {
                functionResponse: {
                  id: 'c1',
                  name: 'grep',
                  response: { output: 'ok' },
                },
              },
            ],
          },
        },
        { id: 'm2', content: { role: 'model', parts: [] } },
      ]);
      const updateSpy = vi.spyOn(
        chat.getChatRecordingService(),
        'updateMessagesFromHistory',
      );
      vi.mocked(mockContentGenerator.generateContentStream).mockResolvedValue(
        (async function* () {
          yield {
            candidates: [
              {
                content: { role: 'model', parts: [{ text: 'Done' }] },
                finishReason: 'STOP',
              },
            ],
          } as unknown as GenerateContentResponse;
        })(),
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.0-flash' },
        'Next prompt',
        'prompt-empty-model-turn',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of stream) {
        // consume
      }

      const turns = chat.getHistoryTurns();
      expect(turns.map((t) => t.id).slice(0, 4)).toEqual([
        'u1',
        'm1',
        'u2',
        'm2',
      ]);
      expect(turns[3].content.parts).toEqual([
        { text: INTERRUPTED_RESPONSE_PLACEHOLDER },
      ]);
      expect(turns[4].content).toEqual({
        role: 'user',
        parts: [{ text: 'Next prompt' }],
      });
      expect(updateSpy).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({
            id: 'm2',
            content: {
              role: 'model',
              parts: [{ text: INTERRUPTED_RESPONSE_PLACEHOLDER }],
            },
          }),
        ]),
      );
    });

    it('should replace an empty trailing user turn once and keep history in sync', async () => {
      chat.setHistory([
        { role: 'user', parts: [{ text: 'Hi' }] },
        { role: 'model', parts: [{ text: 'Hello' }] },
      ]);
      vi.mocked(mockContentGenerator.generateContentStream).mockResolvedValue(
        (async function* () {
          yield {
            candidates: [
              {
                content: { role: 'model', parts: [{ text: 'Continuing' }] },
                finishReason: 'STOP',
              },
            ],
          } as unknown as GenerateContentResponse;
        })(),
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-2.0-flash' },
        [{ text: '' }],
        'prompt-empty-user-turn',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of stream) {
        // consume
      }

      expect(chat.getHistory()).toEqual([
        { role: 'user', parts: [{ text: 'Hi' }] },
        { role: 'model', parts: [{ text: 'Hello' }] },
        { role: 'user', parts: [{ text: CONTINUE_PROMPT_TEXT }] },
        { role: 'model', parts: [{ text: 'Continuing' }] },
      ]);
    });

    it('should close an unanswered tool response turn when the trailing model turn only has empty text with thoughtSignature (issue #30074)', async () => {
      chat.setHistory([
        {
          id: 'u1',
          content: { role: 'user', parts: [{ text: 'Describe image.png' }] },
        },
        {
          id: 'm1',
          content: {
            role: 'model',
            parts: [
              {
                functionCall: {
                  id: 'read_file__call_1',
                  name: 'read_file',
                  args: { file_path: 'image.png' },
                },
                thoughtSignature: 'sig-call',
              },
            ],
          },
        },
      ]);

      // Turn 1: Send the image tool response; model stream yields only an empty text part with a thoughtSignature on STOP.
      vi.mocked(
        mockContentGenerator.generateContentStream,
      ).mockResolvedValueOnce(
        (async function* () {
          yield {
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [
                    {
                      text: '',
                      thoughtSignature: 'sig-empty-stop',
                    } as Part,
                  ],
                },
                finishReason: 'STOP',
              },
            ],
          } as unknown as GenerateContentResponse;
        })(),
      );

      const toolResponseStream = await chat.sendMessageStream(
        { model: 'nvidia/nemotron-3-ultra-550b-a55b' },
        [
          {
            functionResponse: {
              id: 'read_file__call_1',
              name: 'read_file',
              response: { output: 'Binary content provided (image/png).' },
              parts: [
                {
                  inlineData: {
                    mimeType: 'image/png',
                    data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
                  },
                },
              ],
            },
          },
        ],
        'prompt-image-read',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of toolResponseStream) {
        // consume
      }

      // Turn 2: Empty response nudge sends 'Please continue.'
      let capturedNudgeContents: Content[] | undefined;
      vi.mocked(
        mockContentGenerator.generateContentStream,
      ).mockImplementationOnce(async (params) => {
        capturedNudgeContents = params.contents as Content[];
        return (async function* () {
          yield {
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [{ text: 'The image is a 1x1 pixel PNG.' }],
                },
                finishReason: 'STOP',
              },
            ],
          } as unknown as GenerateContentResponse;
        })();
      });

      const nudgeStream = await chat.sendMessageStream(
        { model: 'nvidia/nemotron-3-ultra-550b-a55b' },
        [{ text: CONTINUE_PROMPT_TEXT }],
        'prompt-image-read',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of nudgeStream) {
        // consume
      }

      expect(capturedNudgeContents).toBeDefined();
      expect(capturedNudgeContents!.at(-2)).toEqual({
        role: 'model',
        parts: [{ text: INTERRUPTED_RESPONSE_PLACEHOLDER }],
      });
      expect(capturedNudgeContents!.at(-1)).toEqual({
        role: 'user',
        parts: [{ text: CONTINUE_PROMPT_TEXT }],
      });
    });

    it('should populate a pre-existing trailing model turn containing only empty text and thoughtSignature in place', async () => {
      chat.setHistory([
        {
          id: 'u1',
          content: { role: 'user', parts: [{ text: 'Read image' }] },
        },
        {
          id: 'm1',
          content: {
            role: 'model',
            parts: [
              { functionCall: { id: 'c1', name: 'read_file', args: {} } },
            ],
          },
        },
        {
          id: 'u2',
          content: {
            role: 'user',
            parts: [
              {
                functionResponse: {
                  id: 'c1',
                  name: 'read_file',
                  response: { output: 'ok' },
                },
              },
            ],
          },
        },
        {
          id: 'm2',
          content: {
            role: 'model',
            parts: [{ text: '', thoughtSignature: 'sig-only' } as Part],
          },
        },
      ]);

      let capturedContents: Content[] | undefined;
      vi.mocked(
        mockContentGenerator.generateContentStream,
      ).mockImplementationOnce(async (params) => {
        capturedContents = params.contents as Content[];
        return (async function* () {
          yield {
            candidates: [
              {
                content: { role: 'model', parts: [{ text: 'Done' }] },
                finishReason: 'STOP',
              },
            ],
          } as unknown as GenerateContentResponse;
        })();
      });

      const stream = await chat.sendMessageStream(
        { model: 'nvidia/nemotron-3-ultra-550b-a55b' },
        'Next prompt',
        'prompt-thought-sig-model-turn',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of stream) {
        // consume
      }

      expect(capturedContents).toBeDefined();
      expect(capturedContents!.at(-2)).toEqual({
        role: 'model',
        parts: [{ text: INTERRUPTED_RESPONSE_PLACEHOLDER }],
      });
      expect(capturedContents!.at(-1)).toEqual({
        role: 'user',
        parts: [{ text: 'Next prompt' }],
      });
    });

    it('should guarantee terminal user turn even when stripToolCallIdPrefixes removes a trailing user turn with only thoughtSignature', async () => {
      const apiHistoryOverride: Content[] = [
        { role: 'user', parts: [{ text: 'Initial question' }] },
        { role: 'model', parts: [{ text: 'Initial answer' }] },
        {
          role: 'user',
          parts: [{ text: '', thoughtSignature: 'sig-empty' } as Part],
        },
      ];

      let capturedContents: Content[] | undefined;
      vi.mocked(
        mockContentGenerator.generateContentStream,
      ).mockImplementationOnce(async (params) => {
        capturedContents = params.contents as Content[];
        return (async function* () {
          yield {
            candidates: [
              {
                content: { role: 'model', parts: [{ text: 'Response' }] },
                finishReason: 'STOP',
              },
            ],
          } as unknown as GenerateContentResponse;
        })();
      });

      const stream = await chat.sendMessageStream(
        { model: 'nvidia/nemotron-3-ultra-550b-a55b' },
        'Follow-up',
        'prompt-strip-then-ensure',
        new AbortController().signal,
        LlmRole.MAIN,
        undefined,
        apiHistoryOverride,
      );
      for await (const _ of stream) {
        // consume
      }

      expect(capturedContents).toBeDefined();
      expect(capturedContents!.at(-1)).toEqual({
        role: 'user',
        parts: [{ text: CONTINUE_PROMPT_TEXT }],
      });
    });

    it('should preserve role alternation and terminal user turn when apiHistoryOverride has an empty thoughtSignature model turn after a tool response', async () => {
      const apiHistoryOverride: Content[] = [
        { role: 'user', parts: [{ text: 'Describe image.png' }] },
        {
          role: 'model',
          parts: [
            {
              functionCall: {
                id: 'read_file__call_1',
                name: 'read_file',
                args: { file_path: 'image.png' },
              },
              thoughtSignature: 'sig-call',
            },
          ],
        },
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                id: 'read_file__call_1',
                name: 'read_file',
                response: { output: 'Binary content provided (1 item(s)).' },
              },
            },
            {
              inlineData: {
                mimeType: 'image/png',
                data: 'base64data',
              },
            },
          ],
        },
        {
          role: 'model',
          parts: [{ text: '', thoughtSignature: 'sig-empty' } as Part],
        },
      ];

      let capturedContents: Content[] | undefined;
      vi.mocked(
        mockContentGenerator.generateContentStream,
      ).mockImplementationOnce(async (params) => {
        capturedContents = params.contents as Content[];
        return (async function* () {
          yield {
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [{ text: 'Image description' }],
                },
                finishReason: 'STOP',
              },
            ],
          } as unknown as GenerateContentResponse;
        })();
      });

      const stream = await chat.sendMessageStream(
        { model: 'nvidia/nemotron-3-ultra-550b-a55b' },
        CONTINUE_PROMPT_TEXT,
        'prompt-override-empty-model-after-tool',
        new AbortController().signal,
        LlmRole.MAIN,
        undefined,
        apiHistoryOverride,
      );
      for await (const _ of stream) {
        // consume
      }

      expect(capturedContents).toBeDefined();
      expect(capturedContents!.at(-2)).toEqual({
        role: 'model',
        parts: [{ text: INTERRUPTED_RESPONSE_PLACEHOLDER }],
      });
      expect(capturedContents!.at(-1)).toEqual({
        role: 'user',
        parts: [{ text: CONTINUE_PROMPT_TEXT }],
      });
    });

    it('should prevent fusing a follow-up user turn into a tool response turn when stripToolCallIdPrefixes encounters an interior empty model turn', () => {
      const contents: Content[] = [
        { role: 'user', parts: [{ text: 'Describe image.png' }] },
        {
          role: 'model',
          parts: [
            {
              functionCall: {
                id: 'read_file__call_1',
                name: 'read_file',
                args: { file_path: 'image.png' },
              },
            },
          ],
        },
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                id: 'read_file__call_1',
                name: 'read_file',
                response: { output: 'Binary content provided (1 item(s)).' },
              },
            },
          ],
        },
        {
          role: 'model',
          parts: [{ text: '', thoughtSignature: 'sig-empty' } as Part],
        },
        {
          role: 'user',
          parts: [{ text: 'Please summarize the image.' }],
        },
      ];

      const stripped = stripToolCallIdPrefixes(contents);
      expect(stripped).toHaveLength(5);
      expect(stripped[2]).toEqual({
        role: 'user',
        parts: [
          {
            functionResponse: {
              id: 'call_1',
              name: 'read_file',
              response: { output: 'Binary content provided (1 item(s)).' },
            },
          },
        ],
      });
      expect(stripped[3]).toEqual({
        role: 'model',
        parts: [{ text: INTERRUPTED_RESPONSE_PLACEHOLDER }],
      });
      expect(stripped[4]).toEqual({
        role: 'user',
        parts: [{ text: 'Please summarize the image.' }],
      });
    });
  });

  describe('ensureTerminalUserTurn', () => {
    it('returns the same array when the last turn is a user turn with content', () => {
      const contents: Content[] = [
        { role: 'model', parts: [{ text: 'a' }] },
        { role: 'user', parts: [{ text: 'b' }] },
      ];
      expect(ensureTerminalUserTurn(contents)).toBe(contents);
    });

    it('replaces the parts of a trailing user turn without content', () => {
      const contents: Content[] = [
        { role: 'model', parts: [{ text: 'a' }] },
        { role: 'user', parts: [{ text: '' }] },
      ];
      const snapshot = structuredClone(contents);
      expect(ensureTerminalUserTurn(contents)).toEqual([
        { role: 'model', parts: [{ text: 'a' }] },
        { role: 'user', parts: [{ text: CONTINUE_PROMPT_TEXT }] },
      ]);
      expect(contents).toEqual(snapshot);
    });

    it('appends matching responses after a trailing model function call turn', () => {
      const contents: Content[] = [
        { role: 'user', parts: [{ text: 'go' }] },
        {
          role: 'model',
          parts: [
            { text: 'Running tools' },
            { functionCall: { id: 'read_file__1', name: 'read_file' } },
            { functionCall: { id: '2', name: ' ' } },
          ],
        },
      ];
      expect(ensureTerminalUserTurn(contents).at(-1)).toEqual({
        role: 'user',
        parts: [
          {
            functionResponse: {
              name: 'read_file',
              id: 'read_file__1',
              response: { error: INTERRUPTED_TOOL_RESPONSE_ERROR },
            },
          },
          {
            functionResponse: {
              name: 'generic_tool',
              id: '2',
              response: { error: INTERRUPTED_TOOL_RESPONSE_ERROR },
            },
          },
        ],
      });
      expect(contents).toHaveLength(2);
    });

    it('appends a continuation prompt after a trailing model text turn or for empty contents', () => {
      expect(
        ensureTerminalUserTurn([{ role: 'model', parts: [{ text: 'a' }] }]),
      ).toEqual([
        { role: 'model', parts: [{ text: 'a' }] },
        { role: 'user', parts: [{ text: CONTINUE_PROMPT_TEXT }] },
      ]);
      expect(ensureTerminalUserTurn([])).toEqual([
        { role: 'user', parts: [{ text: CONTINUE_PROMPT_TEXT }] },
      ]);
    });
  });

  describe('discardTrailingUnansweredToolCallTurn', () => {
    it('removes only the trailing model function call turn and keeps turn ids', () => {
      chat.setHistory([
        { id: 'u1', content: { role: 'user', parts: [{ text: 'go' }] } },
        {
          id: 'm1',
          content: {
            role: 'model',
            parts: [{ functionCall: { id: 'c1', name: 'a', args: {} } }],
          },
        },
        {
          id: 'u2',
          content: {
            role: 'user',
            parts: [
              { functionResponse: { id: 'c1', name: 'a', response: {} } },
            ],
          },
        },
        {
          id: 'm2',
          content: {
            role: 'model',
            parts: [{ functionCall: { id: 'c2', name: 'b', args: {} } }],
          },
        },
      ]);

      expect(chat.discardTrailingUnansweredToolCallTurn()).toBe(true);
      expect(chat.getHistoryTurns().map((t) => t.id)).toEqual([
        'u1',
        'm1',
        'u2',
      ]);
    });

    it('does nothing when the last turn is not a model function call turn', () => {
      chat.setHistory([
        { id: 'u1', content: { role: 'user', parts: [{ text: 'go' }] } },
        { id: 'm1', content: { role: 'model', parts: [{ text: 'done' }] } },
      ]);

      expect(chat.discardTrailingUnansweredToolCallTurn()).toBe(false);
      expect(chat.getHistoryTurns().map((t) => t.id)).toEqual(['u1', 'm1']);
    });
  });

  describe('stripToolCallIdPrefixes field preservation', () => {
    it('keeps every functionCall and functionResponse field when stripping prefixes', () => {
      const result = stripToolCallIdPrefixes([
        {
          role: 'model',
          parts: [
            {
              functionCall: {
                id: 'tool__1',
                name: 'tool',
                args: { a: 1 },
                willContinue: true,
              } as Part['functionCall'],
            },
          ],
        },
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                id: 'tool__1',
                name: 'tool',
                response: { ok: true },
                willContinue: true,
                parts: [
                  {
                    inlineData: {
                      mimeType: 'image/png',
                      data: 'base64data',
                    },
                  },
                ],
              },
            },
          ],
        },
      ]);

      expect(result[0].parts![0].functionCall).toEqual({
        id: '1',
        name: 'tool',
        args: { a: 1 },
        willContinue: true,
      });
      expect(result[1].parts![0].functionResponse).toEqual({
        id: '1',
        name: 'tool',
        response: { ok: true },
        willContinue: true,
        parts: [
          {
            inlineData: {
              mimeType: 'image/png',
              data: 'base64data',
            },
          },
        ],
      });
    });

    it('drops parts that only contain empty text and thoughtSignature while keeping thoughtSignature on functionCall parts', () => {
      const result = stripToolCallIdPrefixes([
        {
          role: 'user',
          parts: [{ text: 'Read file' }],
        },
        {
          role: 'model',
          parts: [
            {
              text: '',
              functionCall: {
                id: 'read_file__1',
                name: 'read_file',
                args: { file_path: 'a.png' },
              },
              thoughtSignature: 'sig-keep',
            } as Part,
            {
              text: '',
              thoughtSignature: 'sig-drop',
            } as Part,
            {
              thoughtSignature: 'sig-drop-no-text',
            } as Part,
          ],
        },
      ]);

      expect(result).toHaveLength(2);
      expect(result[1].parts).toEqual([
        {
          functionCall: {
            id: '1',
            name: 'read_file',
            args: { file_path: 'a.png' },
          },
          thoughtSignature: 'sig-keep',
        },
      ]);
    });
  });

  describe('coalesceConsecutiveContents', () => {
    it('does not merge adjacent contents without a role', () => {
      const contents: Content[] = [
        { parts: [{ text: 'a' }] },
        { parts: [{ text: 'b' }] },
      ];
      expect(coalesceConsecutiveContents(contents)).toEqual(contents);
    });
  });

  describe('interrupted thought-only turns and resumed session durability (issue #29829)', () => {
    it('rebuilds toolCalls and thoughts via convertSessionToClientHistory when initialized from resumedSessionData without history', () => {
      const resumedSessionData = {
        filePath: '/tmp/session.jsonl',
        conversation: {
          sessionId: 'resumed-session',
          projectHash: 'hash',
          startTime: '2026-01-01T00:00:00.000Z',
          lastUpdated: '2026-01-01T00:01:00.000Z',
          messages: [
            {
              id: 'u1',
              type: 'user',
              timestamp: '2026-01-01T00:00:01.000Z',
              content: 'Read foo.ts',
            },
            {
              id: 'm1',
              type: 'm31a',
              timestamp: '2026-01-01T00:00:02.000Z',
              content: '',
              thoughts: [
                {
                  subject: 'Inspecting file',
                  description: 'Checking foo.ts contents',
                  timestamp: '2026-01-01T00:00:02.000Z',
                },
              ],
              toolCalls: [
                {
                  id: 'read_file_1',
                  name: 'read_file',
                  args: { file_path: 'foo.ts' },
                  result: 'export const x = 1;',
                  status: 'success',
                  timestamp: '2026-01-01T00:00:03.000Z',
                },
              ],
            },
          ],
        },
      } as unknown as ResumedSessionData;

      const resumedChat = new M31aChat(
        mockConfig,
        '',
        [],
        [],
        resumedSessionData,
      );

      const turns = resumedChat.agentHistory.get();
      expect(turns).toHaveLength(3);
      expect(turns[0].content).toEqual({
        role: 'user',
        parts: [{ text: 'Read foo.ts' }],
      });
      expect(turns[1].content.role).toBe('model');
      expect(turns[1].content.parts).toEqual([
        {
          text: '**Inspecting file** Checking foo.ts contents',
          thought: true,
        },
        expect.objectContaining({
          functionCall: {
            id: 'read_file_1',
            name: 'read_file',
            args: { file_path: 'foo.ts' },
          },
        }),
      ]);
      expect(turns[2].content).toEqual({
        role: 'user',
        parts: [
          {
            functionResponse: {
              id: 'read_file_1',
              name: 'read_file',
              response: { output: 'export const x = 1;' },
            },
          },
        ],
      });
    });

    it('safely handles resumedSessionData with undefined messages without throwing', () => {
      const malformedResumedSessionData = {
        filePath: '/tmp/corrupt-session.jsonl',
        conversation: {
          sessionId: 'corrupt-session',
          projectHash: 'hash',
          startTime: '2026-01-01T00:00:00.000Z',
          lastUpdated: '2026-01-01T00:01:00.000Z',
          messages: undefined,
        },
      } as unknown as ResumedSessionData;

      const resumedChat = new M31aChat(
        mockConfig,
        '',
        [],
        [],
        malformedResumedSessionData,
      );

      expect(resumedChat.agentHistory.get()).toEqual([]);
    });

    it('replaces a trailing thought-only model turn after a tool response with INTERRUPTED_RESPONSE_PLACEHOLDER instead of fusing the next user prompt', async () => {
      chat.setHistory([
        { id: 'u1', content: { role: 'user', parts: [{ text: 'Run check' }] } },
        {
          id: 'm1',
          content: {
            role: 'model',
            parts: [
              {
                functionCall: {
                  id: 'run_shell_command__1',
                  name: 'run_shell_command',
                  args: { command: 'npm test' },
                },
                thoughtSignature: 'sig-1',
              },
            ],
          },
        },
        {
          id: 'u2',
          content: {
            role: 'user',
            parts: [
              {
                functionResponse: {
                  id: 'run_shell_command__1',
                  name: 'run_shell_command',
                  response: { output: 'PASS' },
                },
              },
            ],
          },
        },
        {
          id: 'm2-interrupted-thinking',
          content: {
            role: 'model',
            parts: [
              {
                text: '**Analyzing results** Reviewing test output...',
                thought: true,
              } as Part,
            ],
          },
        },
      ]);

      let capturedContents: Content[] | undefined;
      vi.mocked(
        mockContentGenerator.generateContentStream,
      ).mockImplementationOnce(async (params) => {
        capturedContents = params.contents as Content[];
        return (async function* () {
          yield {
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [{ text: 'All tests pass.' }],
                },
                finishReason: 'STOP',
              },
            ],
          } as unknown as GenerateContentResponse;
        })();
      });

      const stream = await chat.sendMessageStream(
        { model: 'nvidia/nemotron-3-ultra-550b-a55b' },
        'What should we do next?',
        'prompt-after-interrupted-thinking',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of stream) {
        // consume
      }

      expect(capturedContents).toBeDefined();
      expect(capturedContents).toHaveLength(5);
      expect(capturedContents![3]).toEqual({
        role: 'model',
        parts: [{ text: INTERRUPTED_RESPONSE_PLACEHOLDER }],
      });
      expect(capturedContents![4]).toEqual({
        role: 'user',
        parts: [{ text: 'What should we do next?' }],
      });
    });

    it('carries the interruption cause into the placeholder when the next send closes an unanswered tool response (issue #161)', async () => {
      chat.setHistory([
        { id: 'u1', content: { role: 'user', parts: [{ text: 'Run check' }] } },
        {
          id: 'm1',
          content: {
            role: 'model',
            parts: [
              {
                functionCall: {
                  id: 'run_shell_command__1',
                  name: 'run_shell_command',
                  args: { command: 'npm test' },
                },
                thoughtSignature: 'sig-1',
              },
            ],
          },
        },
        {
          id: 'u2',
          content: {
            role: 'user',
            parts: [
              {
                functionResponse: {
                  id: 'run_shell_command__1',
                  name: 'run_shell_command',
                  response: { output: 'PASS' },
                },
              },
            ],
          },
        },
      ]);

      // First send: stream aborts mid-generation after the tool response.
      const abortController = new AbortController();
      const abortingStream = (async function* () {
        yield {
          candidates: [
            {
              content: { role: 'model', parts: [{ text: 'some text' }] },
            },
          ],
        } as unknown as GenerateContentResponse;
        abortController.abort();
        throw new Error('User aborted a request.');
      })();
      vi.mocked(
        mockContentGenerator.generateContentStream,
      ).mockResolvedValueOnce(abortingStream);

      const abortedStream = await chat.sendMessageStream(
        { model: 'm31a-2.0-flash' },
        'continue after tool result',
        'prompt-id-abort-cause',
        abortController.signal,
        LlmRole.MAIN,
      );
      await expect(
        (async () => {
          for await (const _ of abortedStream) {
            // consume to trigger the abort
          }
        })(),
      ).rejects.toThrow();

      // The placeholder inserted at send start (closing the unanswered tool
      // response) survives rollback and now carries the terminal cause.
      const placeholderTurnAfterAbort = chat.agentHistory
        .get()
        .find((t) =>
          t.content.parts?.some((p) =>
            p.text?.startsWith(INTERRUPTED_RESPONSE_PLACEHOLDER),
          ),
        );
      expect(placeholderTurnAfterAbort).toBeDefined();
      expect(placeholderTurnAfterAbort!.content.parts![0].text).toContain(
        '(cause: cancelled',
      );
      expect(placeholderTurnAfterAbort!.content.parts![0].text).toContain(
        'User aborted a request.',
      );

      // Next user send replays the cause-carrying placeholder unchanged and
      // keeps the new prompt as its own final turn.
      let capturedContents: Content[] | undefined;
      vi.mocked(
        mockContentGenerator.generateContentStream,
      ).mockImplementationOnce(async (params) => {
        capturedContents = params.contents as Content[];
        return (async function* () {
          yield {
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [{ text: 'Resumed.' }],
                },
                finishReason: 'STOP',
              },
            ],
          } as unknown as GenerateContentResponse;
        })();
      });

      const resumedStream = await chat.sendMessageStream(
        { model: 'm31a-2.0-flash' },
        'What should we do next?',
        'prompt-id-after-abort-cause',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of resumedStream) {
        // consume
      }

      const placeholderTurn = capturedContents?.find(
        (c) =>
          c.role === 'model' &&
          c.parts?.some((p) =>
            p.text?.startsWith(INTERRUPTED_RESPONSE_PLACEHOLDER),
          ),
      );
      expect(placeholderTurn).toBeDefined();
      const placeholderText = placeholderTurn!.parts![0].text!;
      expect(placeholderText).toContain('(cause: cancelled');
      expect(placeholderText).toContain('User aborted a request.');
      // The next user prompt remains its own final turn.
      expect(capturedContents!.at(-1)).toEqual({
        role: 'user',
        parts: [{ text: 'What should we do next?' }],
      });
    });

    it('normalizes a trailing thought-only user turn to CONTINUE_PROMPT_TEXT in ensureTerminalUserTurn', () => {
      const contents: Content[] = [
        { role: 'user', parts: [{ text: 'Hello' }] },
        { role: 'model', parts: [{ text: 'Hi there' }] },
        {
          role: 'user',
          parts: [{ text: 'Internal thought only', thought: true } as Part],
        },
      ];
      expect(ensureTerminalUserTurn(contents)).toEqual([
        { role: 'user', parts: [{ text: 'Hello' }] },
        { role: 'model', parts: [{ text: 'Hi there' }] },
        { role: 'user', parts: [{ text: CONTINUE_PROMPT_TEXT }] },
      ]);
    });

    it('handles nullish Part entries and missing parts arrays safely in ensureTerminalUserTurn and stripThoughts', () => {
      const contentsWithSparseParts: Content[] = [
        { role: 'user', parts: [{ text: 'Hello' }] },
        { role: 'model', parts: [{ text: 'Hi there' }] },
        {
          role: 'user',
          parts: [
            undefined as unknown as Part,
            null as unknown as Part,
            { text: 'Internal thought only', thought: true } as Part,
          ],
        },
      ];
      expect(ensureTerminalUserTurn(contentsWithSparseParts)).toEqual([
        { role: 'user', parts: [{ text: 'Hello' }] },
        { role: 'model', parts: [{ text: 'Hi there' }] },
        { role: 'user', parts: [{ text: CONTINUE_PROMPT_TEXT }] },
      ]);

      const contentsWithoutParts: Content[] = [
        { role: 'user', parts: [{ text: 'Hello' }] },
        { role: 'model', parts: [{ text: 'Hi there' }] },
        { role: 'user' },
      ];
      expect(ensureTerminalUserTurn(contentsWithoutParts)).toEqual([
        { role: 'user', parts: [{ text: 'Hello' }] },
        { role: 'model', parts: [{ text: 'Hi there' }] },
        { role: 'user', parts: [{ text: CONTINUE_PROMPT_TEXT }] },
      ]);

      const stripped = stripThoughts([
        {
          id: 'fr1',
          content: {
            role: 'user',
            parts: [
              undefined as unknown as Part,
              {
                functionResponse: {
                  id: 'call_1',
                  name: 'read_file',
                  response: { output: 'ok' },
                },
              },
            ],
          },
        },
        {
          id: 'm1',
          content: {
            role: 'model',
            parts: [
              null as unknown as Part,
              { text: 'Thinking...', thought: true } as Part,
            ],
          },
        },
      ]);
      expect(stripped).toHaveLength(2);
      expect(stripped[1].content).toEqual({
        role: 'model',
        parts: [{ text: INTERRUPTED_RESPONSE_PLACEHOLDER }],
      });
    });

    it('preserves durable repair of pre-existing broken history when the next sendMessageStream fails', async () => {
      chat.setHistory([
        { id: 'u1', content: { role: 'user', parts: [{ text: 'Run tool' }] } },
        {
          id: 'm1',
          content: {
            role: 'model',
            parts: [
              {
                functionCall: {
                  id: 'call_unanswered',
                  name: 'read_file',
                  args: { file_path: 'a.ts' },
                },
              },
            ],
          },
        },
      ]);

      vi.mocked(
        mockContentGenerator.generateContentStream,
      ).mockRejectedValueOnce(new Error('Transient network failure'));

      const stream = await chat.sendMessageStream(
        { model: 'nvidia/nemotron-3-ultra-550b-a55b' },
        'New user message after crash',
        'prompt-fail-after-repair',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      await expect(
        (async () => {
          for await (const _ of stream) {
            // consume
          }
        })(),
      ).rejects.toThrow('Transient network failure');

      // The closing synthetic functionResponse + interrupted model turn
      // remain intact, and the failed send's own user prompt is preserved
      // with its placeholder model turn for continuation (issue #161).
      const turnsAfterFailure = chat.agentHistory.get();
      expect(turnsAfterFailure).toHaveLength(6);
      expect(turnsAfterFailure[2].content).toEqual({
        role: 'user',
        parts: [
          {
            functionResponse: {
              id: 'call_unanswered',
              name: 'read_file',
              response: { error: INTERRUPTED_TOOL_RESPONSE_ERROR },
            },
          },
        ],
      });
      expect(turnsAfterFailure[3].content).toEqual({
        role: 'model',
        parts: [
          {
            // The durable repair placeholder now also carries the failed
            // send's terminal cause (issue #161).
            text: `${INTERRUPTED_RESPONSE_PLACEHOLDER} (cause: failed: Transient network failure)`,
          },
        ],
      });
      expect(turnsAfterFailure[4].content).toEqual({
        role: 'user',
        parts: [{ text: 'New user message after crash' }],
      });
      expect(turnsAfterFailure[5].content).toEqual({
        role: 'model',
        parts: [
          {
            text: `${INTERRUPTED_RESPONSE_PLACEHOLDER} (cause: failed: Transient network failure)`,
          },
        ],
      });
    });

    it('immediately persists Scheduled tool calls when the model stream completes with a functionCall', async () => {
      const recordToolCallsSpy = vi.spyOn(
        chat.getChatRecordingService(),
        'recordToolCalls',
      );

      vi.mocked(
        mockContentGenerator.generateContentStream,
      ).mockResolvedValueOnce(
        (async function* () {
          yield {
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [
                    { text: 'Running work.sh' },
                    {
                      functionCall: {
                        id: 'call-work-sh',
                        name: 'run_shell_command',
                        args: { command: 'bash work.sh' },
                      },
                    },
                  ],
                },
                finishReason: 'STOP',
              },
            ],
          } as unknown as GenerateContentResponse;
        })(),
      );

      const stream = await chat.sendMessageStream(
        { model: 'nvidia/nemotron-3-ultra-550b-a55b' },
        'Run work.sh',
        'prompt-persist-scheduled',
        new AbortController().signal,
        LlmRole.MAIN,
      );

      for await (const _ of stream) {
        // consume stream
      }

      expect(recordToolCallsSpy).toHaveBeenCalledWith(expect.any(String), [
        expect.objectContaining({
          id: 'call-work-sh',
          name: 'run_shell_command',
          args: { command: 'bash work.sh' },
          status: CoreToolCallStatus.Scheduled,
        }),
      ]);
    });

    it('preserves role alternation on modern models when an empty or thoughtSignature-only model turn after ReadFile is followed by addHistory or getHistory(true) (issue #29574)', async () => {
      vi.spyOn(mockConfig, 'getModel').mockReturnValue(
        'nvidia/nemotron-3-ultra-550b-a55b',
      );
      chat.setHistory([
        {
          id: 'u1',
          content: { role: 'user', parts: [{ text: 'Describe image.png' }] },
        },
        {
          id: 'm1',
          content: {
            role: 'model',
            parts: [
              {
                functionCall: {
                  id: 'read_file__call_1',
                  name: 'read_file',
                  args: { file_path: 'image.png' },
                },
                thoughtSignature: 'sig-call',
              },
            ],
          },
        },
      ]);

      vi.mocked(
        mockContentGenerator.generateContentStream,
      ).mockResolvedValueOnce(
        (async function* () {
          yield {
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [
                    {
                      text: '',
                      thoughtSignature: 'sig-empty-stop',
                    },
                  ],
                },
                finishReason: 'STOP',
              },
            ],
          } as unknown as GenerateContentResponse;
        })(),
      );

      const toolResponseStream = await chat.sendMessageStream(
        { model: 'nvidia/nemotron-3-ultra-550b-a55b' },
        [
          {
            functionResponse: {
              id: 'read_file__call_1',
              name: 'read_file',
              response: { output: 'Binary content provided (1 item(s)).' },
              parts: [
                {
                  inlineData: {
                    mimeType: 'image/png',
                    data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
                  },
                },
              ],
            },
          },
        ],
        'prompt-image-read-29574',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of toolResponseStream) {
        // consume
      }

      // Simulate IDE context or follow-up user turn appended via addHistory before the next sendMessageStream
      chat.addHistory({
        role: 'user',
        parts: [{ text: ' IDE context update' }],
      });

      const curated = chat.getHistory(true);
      expect(curated).toHaveLength(5);
      expect(curated[3]).toEqual({
        role: 'model',
        parts: [{ text: INTERRUPTED_RESPONSE_PLACEHOLDER }],
      });
      expect(curated[4]).toEqual({
        role: 'user',
        parts: [{ text: ' IDE context update' }],
      });

      let capturedContents: Content[] | undefined;
      vi.mocked(
        mockContentGenerator.generateContentStream,
      ).mockImplementationOnce(async (params) => {
        capturedContents = params.contents as Content[];
        return (async function* () {
          yield {
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [{ text: 'The image is a 1x1 pixel PNG.' }],
                },
                finishReason: 'STOP',
              },
            ],
          } as unknown as GenerateContentResponse;
        })();
      });

      const followUpStream = await chat.sendMessageStream(
        { model: 'nvidia/nemotron-3-ultra-550b-a55b' },
        [{ text: 'What is in the image?' }],
        'prompt-followup-29574',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of followUpStream) {
        // consume
      }

      expect(capturedContents).toBeDefined();
      expect(capturedContents).toHaveLength(5);
      expect(capturedContents![2].role).toBe('user');
      expect(
        capturedContents![2].parts?.some((p) => !!p.functionResponse),
      ).toBe(true);
      expect(
        capturedContents![2].parts?.some((p) =>
          p.text?.includes('What is in the image?'),
        ),
      ).toBe(false);
      expect(capturedContents![3]).toEqual({
        role: 'model',
        parts: [{ text: INTERRUPTED_RESPONSE_PLACEHOLDER }],
      });
      expect(capturedContents![4]).toEqual({
        role: 'user',
        parts: [
          { text: ' IDE context update' },
          { text: 'What is in the image?' },
        ],
      });
    });

    it('preserves INTERRUPTED_RESPONSE_PLACEHOLDER in getHistory(true) when an interior model turn after ReadFile has only empty text and thoughtSignature (issue #29574)', () => {
      vi.spyOn(mockConfig, 'getModel').mockReturnValue(
        'nvidia/nemotron-3-ultra-550b-a55b',
      );
      chat.setHistory([
        {
          id: 'u1',
          content: { role: 'user', parts: [{ text: 'Describe image.png' }] },
        },
        {
          id: 'm1',
          content: {
            role: 'model',
            parts: [
              {
                functionCall: {
                  id: 'read_file__call_1',
                  name: 'read_file',
                  args: { file_path: 'image.png' },
                },
                thoughtSignature: 'sig-call',
              },
            ],
          },
        },
        {
          id: 'u2',
          content: {
            role: 'user',
            parts: [
              {
                functionResponse: {
                  id: 'read_file__call_1',
                  name: 'read_file',
                  response: { output: 'Binary content provided (1 item(s)).' },
                },
              },
            ],
          },
        },
        {
          id: 'm2',
          content: {
            role: 'model',
            parts: [{ text: '', thoughtSignature: 'sig-empty' }],
          },
        },
        {
          id: 'u3',
          content: {
            role: 'user',
            parts: [{ text: 'Please describe it now.' }],
          },
        },
      ]);

      const curated = chat.getHistory(true);
      expect(curated).toHaveLength(5);
      expect(curated[3]).toEqual({
        role: 'model',
        parts: [{ text: INTERRUPTED_RESPONSE_PLACEHOLDER }],
      });
      expect(curated[4]).toEqual({
        role: 'user',
        parts: [{ text: 'Please describe it now.' }],
      });
    });

    it('closes an empty model turn after a BINARY_INJECTION_KEY ReadFile tool response before sending the next user turn (issue #29574)', async () => {
      vi.spyOn(mockConfig, 'getModel').mockReturnValue('m31a-2.5-flash');
      chat.setHistory([
        {
          id: 'u1',
          content: { role: 'user', parts: [{ text: 'Describe image.png' }] },
        },
        {
          id: 'm1',
          content: {
            role: 'model',
            parts: [
              {
                functionCall: {
                  id: 'read_file__call_1',
                  name: 'read_file',
                  args: { file_path: 'image.png' },
                },
              },
            ],
          },
        },
      ]);

      vi.mocked(
        mockContentGenerator.generateContentStream,
      ).mockResolvedValueOnce(
        (async function* () {
          yield {
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [],
                },
                finishReason: 'STOP',
              },
            ],
          } as unknown as GenerateContentResponse;
        })(),
      );

      const toolResponseStream = await chat.sendMessageStream(
        { model: 'm31a-2.5-flash' },
        [
          {
            functionResponse: {
              id: 'read_file__call_1',
              name: 'read_file',
              response: {
                output: 'Binary content provided (1 item(s)).',
                [BINARY_INJECTION_KEY]: [
                  {
                    inlineData: {
                      mimeType: 'image/png',
                      data: 'base64data',
                    },
                  },
                ],
              },
            },
          },
        ],
        'prompt-binary-injection-29574',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of toolResponseStream) {
        // consume
      }

      let capturedContents: Content[] | undefined;
      vi.mocked(
        mockContentGenerator.generateContentStream,
      ).mockImplementationOnce(async (params) => {
        capturedContents = params.contents as Content[];
        return (async function* () {
          yield {
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [{ text: 'Described binary image.' }],
                },
                finishReason: 'STOP',
              },
            ],
          } as unknown as GenerateContentResponse;
        })();
      });

      const followUpStream = await chat.sendMessageStream(
        { model: 'm31a-2.5-flash' },
        'Tell me more about it',
        'prompt-binary-followup-29574',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of followUpStream) {
        // consume
      }

      expect(capturedContents).toBeDefined();
      expect(capturedContents).toHaveLength(5);
      expect(capturedContents![2]).toEqual({
        role: 'user',
        parts: [
          {
            functionResponse: {
              id: 'call_1',
              name: 'read_file',
              response: { output: 'Binary content provided (1 item(s)).' },
            },
          },
          {
            inlineData: {
              mimeType: 'image/png',
              data: 'base64data',
            },
          },
        ],
      });
      expect(capturedContents![3]).toEqual({
        role: 'model',
        parts: [{ text: INTERRUPTED_RESPONSE_PLACEHOLDER }],
      });
      expect(capturedContents![4]).toEqual({
        role: 'user',
        parts: [{ text: 'Tell me more about it' }],
      });
    });
  });

  describe('layered retries with typed classification', () => {
    const transient503 = () =>
      new ApiError({ message: 'Service Unavailable', status: 503 });

    // eslint-disable-next-line require-yield
    async function* throwingStream(): AsyncGenerator<GenerateContentResponse> {
      throw transient503();
    }

    it('retries a transient whole turn when no visible content was emitted', async () => {
      vi.mocked(mockContentGenerator.generateContentStream)
        .mockImplementationOnce(async () => throwingStream())
        .mockImplementationOnce(async () =>
          (async function* () {
            yield {
              candidates: [
                {
                  content: {
                    role: 'model',
                    parts: [{ text: 'whole turn recovered' }],
                  },
                  finishReason: 'STOP',
                },
              ],
            } as unknown as GenerateContentResponse;
          })(),
        );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-pro' },
        'test message',
        'prompt-whole-turn-retry',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      const events: StreamEvent[] = [];
      for await (const event of stream) {
        events.push(event);
      }

      expect(mockContentGenerator.generateContentStream).toHaveBeenCalledTimes(
        2,
      );
      expect(events).toContainEqual({ type: StreamEventType.RETRY });
      expect(
        events.some(
          (event) =>
            event.type === StreamEventType.CHUNK &&
            event.value.candidates?.[0]?.content?.parts?.[0]?.text ===
              'whole turn recovered',
        ),
      ).toBe(true);
    });

    it('preserves legacy mid-stream retry after visible content', async () => {
      vi.mocked(mockContentGenerator.generateContentStream)
        .mockImplementationOnce(async () =>
          (async function* () {
            yield {
              candidates: [
                {
                  content: { role: 'model', parts: [{ text: 'partial' }] },
                },
              ],
            } as unknown as GenerateContentResponse;
            throw transient503();
          })(),
        )
        .mockImplementationOnce(async () =>
          (async function* () {
            yield {
              candidates: [
                {
                  content: { role: 'model', parts: [{ text: 'finished' }] },
                  finishReason: 'STOP',
                },
              ],
            } as unknown as GenerateContentResponse;
          })(),
        );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-pro' },
        'test message',
        'prompt-visible-content-retry',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of stream) {
        // consume
      }

      expect(mockContentGenerator.generateContentStream).toHaveBeenCalledTimes(
        2,
      );
    });

    it('applies a one-shot conciseness nudge after a MAX_TOKENS cut-off', async () => {
      const captured: Array<Content[] | undefined> = [];
      vi.mocked(mockContentGenerator.generateContentStream)
        .mockImplementationOnce(async (params) => {
          captured.push(params.contents as Content[]);
          return (async function* () {
            yield {
              candidates: [
                {
                  content: { role: 'model', parts: [{ text: '' }] },
                  finishReason: 'MAX_TOKENS',
                },
              ],
            } as unknown as GenerateContentResponse;
          })();
        })
        .mockImplementationOnce(async (params) => {
          captured.push(params.contents as Content[]);
          return (async function* () {
            yield {
              candidates: [
                {
                  content: {
                    role: 'model',
                    parts: [{ text: 'concise answer' }],
                  },
                  finishReason: 'STOP',
                },
              ],
            } as unknown as GenerateContentResponse;
          })();
        });

      const stream = await chat.sendMessageStream(
        { model: 'm31a-pro' },
        'test message',
        'prompt-max-tokens-nudge',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of stream) {
        // consume
      }

      expect(captured).toHaveLength(2);
      expect(JSON.stringify(captured[0])).not.toContain(
        MAX_TOKENS_NUDGE_MESSAGE,
      );
      expect(JSON.stringify(captured[1])).toContain(MAX_TOKENS_NUDGE_MESSAGE);
      expect(mockContentGenerator.generateContentStream).toHaveBeenCalledTimes(
        2,
      );
    });

    it('nudges once for a context-window overflow and then stands down', async () => {
      const captured: Array<Content[] | undefined> = [];
      const overflow = () =>
        new ApiError({
          message: 'context length exceeded: reduce the prompt length',
          status: 400,
        });
      // eslint-disable-next-line require-yield
      async function* failingStream(): AsyncGenerator<GenerateContentResponse> {
        throw overflow();
      }

      vi.mocked(mockContentGenerator.generateContentStream).mockImplementation(
        async (params) => {
          captured.push(params.contents as Content[]);
          return failingStream();
        },
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-pro' },
        'test message',
        'prompt-context-overflow-nudge',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      await expect(
        (async () => {
          for await (const _ of stream) {
            // consume
          }
        })(),
      ).rejects.toThrow();

      // Exactly one compaction nudge retry, not the full 4-attempt loop.
      expect(captured).toHaveLength(2);
      expect(JSON.stringify(captured[1])).toContain(
        CONTEXT_WINDOW_COMPACTION_NUDGE_MESSAGE,
      );
    });

    it('does not multiply request and stream retries for a persistent transient error', async () => {
      vi.mocked(mockContentGenerator.generateContentStream).mockImplementation(
        async () => throwingStream(),
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-pro' },
        'test message',
        'prompt-no-multiply',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      await expect(
        (async () => {
          for await (const _ of stream) {
            // consume
          }
        })(),
      ).rejects.toThrow();

      // 1 initial attempt + 3 stream-recovery retries, not 10 * 4.
      expect(mockContentGenerator.generateContentStream).toHaveBeenCalledTimes(
        4,
      );
    });
  });

  describe('incremental session persistence', () => {
    function textChunk(text: string, finishReason?: string) {
      return {
        candidates: [
          {
            content: { role: 'model', parts: [{ text }] },
            ...(finishReason ? { finishReason } : {}),
          },
        ],
      } as unknown as GenerateContentResponse;
    }

    it('journals streamed chunks incrementally and completes the turn', async () => {
      await chat.initialize();
      const service = chat.getChatRecordingService();
      vi.mocked(mockContentGenerator.generateContentStream).mockImplementation(
        async () =>
          (async function* () {
            yield textChunk('Hello ');
            yield textChunk('brave ');
            yield textChunk('world', 'STOP');
          })(),
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-pro' },
        'greet me',
        'prompt-incremental-ok',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of stream) {
        // consume
      }

      const conversation = service.getConversation();
      const modelMessages = (conversation?.messages ?? []).filter(
        (m) => m.type === 'm31a',
      );
      expect(modelMessages).toHaveLength(1);
      const modelMsg = modelMessages[0];
      if (modelMsg.type === 'm31a') {
        expect(modelMsg.content).toBe('Hello brave world');
        expect(modelMsg.turnStatus).toBe('completed');
      }
      expect(conversation?.assistantAttempts?.map((a) => a.status)).toEqual([
        'completed',
      ]);
      // File journal (mock fs map) contains an incremental delta record.
      const filePath = service.getConversationFilePath()!;
      const journal = mockFileSystem.get(filePath) ?? '';
      expect(journal).toContain('$assistantDelta');
      expect(journal).toContain('Hello ');
    });

    it('preserves a mid-stream failed attempt as superseded after a successful retry', async () => {
      await chat.initialize();
      const service = chat.getChatRecordingService();
      vi.mocked(mockContentGenerator.generateContentStream)
        .mockImplementationOnce(async () =>
          (async function* () {
            // Visible text, then stream ends with no finish reason.
            yield textChunk('Let me inspect the project: ');
            yield textChunk('partial findings');
          })(),
        )
        .mockImplementationOnce(async () =>
          (async function* () {
            yield textChunk('Inspection complete.', 'STOP');
          })(),
        );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-pro' },
        'inspect the project',
        'prompt-incremental-retry',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of stream) {
        // consume
      }

      const conversation = service.getConversation();
      expect(conversation?.assistantAttempts?.map((a) => a.status)).toEqual([
        'superseded',
        'completed',
      ]);
      expect(conversation?.assistantAttempts?.[0].content).toBe(
        'Let me inspect the project: partial findings',
      );
      const modelMessages = (conversation?.messages ?? []).filter(
        (m) => m.type === 'm31a',
      );
      expect(modelMessages).toHaveLength(1);
      const only = modelMessages[0];
      if (only.type === 'm31a') {
        expect(only.content).toBe('Inspection complete.');
        expect(only.turnStatus).toBe('completed');
      }
      // Canonical model history contains only the successful answer.
      const curated = chat.getHistory(true);
      const modelTexts = curated
        .filter((c) => c.role === 'model')
        .map((c) => (c.parts ?? []).map((p) => p.text ?? '').join(''));
      expect(modelTexts).toEqual(['Inspection complete.']);
      // RETRY was surfaced to the UI stream consumer.
      expect(mockContentGenerator.generateContentStream).toHaveBeenCalledTimes(
        2,
      );
    });

    it('preserves prompt and partial text on cancellation, marked cancelled', async () => {
      await chat.initialize();
      const service = chat.getChatRecordingService();
      const controller = new AbortController();
      vi.mocked(mockContentGenerator.generateContentStream).mockImplementation(
        async () =>
          (async function* () {
            yield textChunk('first part ');
            controller.abort();
            yield textChunk('second part that may or may not land');
            throw Object.assign(new Error('aborted'), {
              name: 'AbortError',
            });
          })(),
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-pro' },
        'cancel this request',
        'prompt-incremental-cancel',
        controller.signal,
        LlmRole.MAIN,
      );
      await expect(
        (async () => {
          for await (const _ of stream) {
            // consume
          }
        })(),
      ).rejects.toThrow();

      const conversation = service.getConversation();
      const userMessages = (conversation?.messages ?? []).filter(
        (m) => m.type === 'user',
      );
      expect(userMessages).toHaveLength(1);
      const modelMessages = (conversation?.messages ?? []).filter(
        (m) => m.type === 'm31a',
      );
      expect(modelMessages).toHaveLength(1);
      const cancelled = modelMessages[0];
      if (cancelled.type === 'm31a') {
        expect(cancelled.turnStatus).toBe('cancelled');
        // Canonical content now carries the partial text annexed with the
        // interruption marker, matching model-facing history (issue #161).
        expect(JSON.stringify(cancelled.content)).toContain('first part');
        expect(JSON.stringify(cancelled.content)).toContain(
          INTERRUPTED_RESPONSE_PLACEHOLDER,
        );
      }
      expect(conversation?.assistantAttempts?.[0].status).toBe('cancelled');
      // Agent (model) history preserves the user prompt + interrupted
      // model turn (issue #161); the journal keeps the preserved turn
      // even after a subsequent history sync.
      service.updateMessagesFromHistory(chat.agentHistory.get());
      const afterSync = service.getConversation();
      expect(
        (afterSync?.messages ?? []).some((m) => m.id === cancelled.id),
      ).toBe(true);
    });

    it('keeps the last failed attempt inspectable when retries are exhausted', async () => {
      await chat.initialize();
      const service = chat.getChatRecordingService();
      vi.mocked(mockContentGenerator.generateContentStream).mockImplementation(
        async () =>
          (async function* () {
            yield textChunk('doomed partial output');
            // No finish reason: every attempt fails validation.
          })(),
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-pro' },
        'this will fail',
        'prompt-incremental-exhausted',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      await expect(
        (async () => {
          for await (const _ of stream) {
            // consume
          }
        })(),
      ).rejects.toThrow(InvalidStreamError);

      const conversation = service.getConversation();
      const attempts = conversation?.assistantAttempts ?? [];
      expect(attempts.length).toBeGreaterThan(0);
      // All but the last attempt were superseded by a retry; the last failed.
      expect(
        attempts.slice(0, -1).every((a) => a.status === 'superseded'),
      ).toBe(true);
      expect(attempts.at(-1)?.status).toBe('failed');
      expect(attempts.at(-1)?.content).toBe('doomed partial output');
      const modelMsg = (conversation?.messages ?? []).find(
        (m) => m.type === 'm31a',
      );
      if (modelMsg?.type === 'm31a') {
        expect(modelMsg.turnStatus).toBe('failed');
        // Canonical content carries the partial output annexed with the
        // interruption marker (issue #161).
        expect(modelMsg.content).toEqual([
          {
            text: expect.stringContaining('doomed partial output'),
          },
        ]);
        expect(JSON.stringify(modelMsg.content)).toContain(
          INTERRUPTED_RESPONSE_PLACEHOLDER,
        );
      } else {
        throw new Error('expected failed canonical m31a message');
      }
      // The partial output IS in curated model history now, marked as
      // interrupted, so a follow-up "Continue" can resume from it.
      const curatedTexts = chat
        .getHistory(true)
        .map((c) => (c.parts ?? []).map((p) => p.text ?? '').join(''));
      expect(
        curatedTexts.some(
          (t) =>
            t.startsWith('doomed partial output') &&
            t.includes(INTERRUPTED_RESPONSE_PLACEHOLDER),
        ),
      ).toBe(true);
    });

    it('supersedes partial output after a mid-stream network failure and recovers on retry', async () => {
      await chat.initialize();
      const service = chat.getChatRecordingService();
      const error503 = new ApiError({
        message: 'Service Unavailable',
        status: 503,
      });
      vi.mocked(mockContentGenerator.generateContentStream)
        .mockImplementationOnce(async () =>
          (async function* () {
            yield textChunk('network partial ');
            yield textChunk('before the drop');
            throw error503;
          })(),
        )
        .mockImplementationOnce(async () =>
          (async function* () {
            yield textChunk('recovered after network failure', 'STOP');
          })(),
        );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-pro' },
        'survive a network drop',
        'prompt-incremental-network',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of stream) {
        // consume
      }

      const conversation = service.getConversation();
      expect(conversation?.assistantAttempts?.map((a) => a.status)).toEqual([
        'superseded',
        'completed',
      ]);
      expect(conversation?.assistantAttempts?.[0].content).toBe(
        'network partial before the drop',
      );
      const modelMsg = (conversation?.messages ?? []).find(
        (m) => m.type === 'm31a',
      );
      if (modelMsg?.type === 'm31a') {
        expect(modelMsg.content).toBe('recovered after network failure');
      } else {
        throw new Error('expected canonical m31a message after network retry');
      }
    });

    it('preserves the prompt and an empty cancelled turn when cancelled before the first chunk', async () => {
      await chat.initialize();
      const service = chat.getChatRecordingService();
      const controller = new AbortController();
      vi.mocked(mockContentGenerator.generateContentStream).mockImplementation(
        async () =>
          // eslint-disable-next-line require-yield
          (async function* () {
            controller.abort();
            throw Object.assign(new Error('aborted'), {
              name: 'AbortError',
            });
          })(),
      );

      const stream = await chat.sendMessageStream(
        { model: 'm31a-pro' },
        'cancel before any output',
        'prompt-incremental-cancel-early',
        controller.signal,
        LlmRole.MAIN,
      );
      await expect(
        (async () => {
          for await (const _ of stream) {
            // consume
          }
        })(),
      ).rejects.toThrow();

      const conversation = service.getConversation();
      expect(
        (conversation?.messages ?? []).some((m) => m.type === 'user'),
      ).toBe(true);
      const modelMsg = (conversation?.messages ?? []).find(
        (m) => m.type === 'm31a',
      );
      if (modelMsg?.type === 'm31a') {
        expect(modelMsg.turnStatus).toBe('cancelled');
        // No text was received, so canonical content is the interruption
        // placeholder (issue #161).
        expect(modelMsg.content).toEqual([
          { text: expect.stringContaining(INTERRUPTED_RESPONSE_PLACEHOLDER) },
        ]);
      } else {
        throw new Error('expected cancelled m31a shell');
      }
      expect(conversation?.assistantAttempts?.[0]).toMatchObject({
        status: 'cancelled',
        content: '',
      });
      // Canonical in-memory history preserves the prompt plus the
      // placeholder model turn for continuation (issue #161).
      expect(chat.agentHistory.length).toBe(2);
      expect(chat.agentHistory.get()[1].content.role).toBe('model');
    });

    it('sends original task and partial progress to the model on Continue after a provider error (issue #161)', async () => {
      await chat.initialize();
      vi.mocked(mockContentGenerator.generateContentStream).mockImplementation(
        async () =>
          (async function* () {
            yield textChunk('step 1 done; step 2 in progress');
            throw new Error('provider stream dropped');
          })(),
      );

      const failedStream = await chat.sendMessageStream(
        { model: 'm31a-pro' },
        'original long task',
        'prompt-161-provider-error',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      await expect(
        (async () => {
          for await (const _ of failedStream) {
            // consume to trigger the provider error
          }
        })(),
      ).rejects.toThrow('provider stream dropped');

      let capturedContents: Content[] | undefined;
      vi.mocked(
        mockContentGenerator.generateContentStream,
      ).mockImplementationOnce(async (params) => {
        capturedContents = params.contents as Content[];
        return (async function* () {
          yield textChunk('resumed and finished', 'STOP');
        })();
      });

      const resumedStream = await chat.sendMessageStream(
        { model: 'm31a-pro' },
        'Continue please',
        'prompt-161-provider-error-continue',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of resumedStream) {
        // consume
      }

      // The next request carries the original task, the partial progress
      // marked as interrupted, and "Continue" as its own final turn —
      // the two user turns are not coalesced together.
      expect(capturedContents).toHaveLength(3);
      expect(capturedContents![0]).toEqual({
        role: 'user',
        parts: [{ text: 'original long task' }],
      });
      expect(capturedContents![1].role).toBe('model');
      const resumedMarkerText = capturedContents![1].parts?.[0]?.text ?? '';
      expect(resumedMarkerText).toContain('step 1 done; step 2 in progress');
      expect(resumedMarkerText).toContain(INTERRUPTED_RESPONSE_PLACEHOLDER);
      expect(resumedMarkerText).toContain('provider stream dropped');
      expect(capturedContents![2]).toEqual({
        role: 'user',
        parts: [{ text: 'Continue please' }],
      });
    });

    it('restores equivalent continuation context from the journal after restart (issue #161)', async () => {
      await chat.initialize();
      const service = chat.getChatRecordingService();
      vi.mocked(mockContentGenerator.generateContentStream).mockImplementation(
        async () =>
          (async function* () {
            yield textChunk('restart partial progress');
            throw new Error('provider stream dropped');
          })(),
      );

      const failedStream = await chat.sendMessageStream(
        { model: 'm31a-pro' },
        'original long task',
        'prompt-161-restart',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      await expect(
        (async () => {
          for await (const _ of failedStream) {
            // consume
          }
        })(),
      ).rejects.toThrow('provider stream dropped');

      // Simulate close/reopen: rebuild model-facing history purely from
      // the persisted journal messages.
      const journalMessages = service.getConversation()?.messages ?? [];
      const restored = convertSessionToClientHistory(journalMessages);
      const roleAndText = (turns: typeof restored) =>
        turns.map((t) => [
          t.content.role,
          (t.content.parts ?? []).map((p) => p.text ?? '').join(''),
        ]);
      expect(roleAndText(restored)).toEqual(
        roleAndText(chat.getHistoryTurns(true)),
      );
      expect(restored).toHaveLength(2);
      expect(restored[1].content.parts?.[0]?.text).toContain(
        'restart partial progress',
      );

      const restartedChat = new M31aChat(mockConfig);
      restartedChat.setHistory(restored);
      let capturedContents: Content[] | undefined;
      vi.mocked(
        mockContentGenerator.generateContentStream,
      ).mockImplementationOnce(async (params) => {
        capturedContents = params.contents as Content[];
        return (async function* () {
          yield textChunk('continued after restart', 'STOP');
        })();
      });

      const resumedStream = await restartedChat.sendMessageStream(
        { model: 'm31a-pro' },
        'Continue please',
        'prompt-161-restart-continue',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of resumedStream) {
        // consume
      }

      expect(capturedContents).toHaveLength(3);
      expect(capturedContents![0].parts?.[0]?.text).toBe('original long task');
      expect(capturedContents![1].parts?.[0]?.text).toContain(
        'restart partial progress',
      );
      expect(capturedContents![2]).toEqual({
        role: 'user',
        parts: [{ text: 'Continue please' }],
      });
    });

    it('preserves continuation context across a model switch after interruption (issue #161)', async () => {
      await chat.initialize();
      const service = chat.getChatRecordingService();
      vi.mocked(mockContentGenerator.generateContentStream).mockImplementation(
        async () =>
          (async function* () {
            yield textChunk('progress under first model');
            throw new Error('provider stream dropped');
          })(),
      );

      const failedStream = await chat.sendMessageStream(
        { model: 'm31a-2.0-flash' },
        'original long task',
        'prompt-161-model-after',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      await expect(
        (async () => {
          for await (const _ of failedStream) {
            // consume
          }
        })(),
      ).rejects.toThrow('provider stream dropped');
      expect(service.getConversation()?.assistantAttempts?.[0].model).toBe(
        'm31a-2.0-flash',
      );

      mockConfig.setModel('m31a-3-pro');
      let capturedModel: unknown;
      let capturedContents: Content[] | undefined;
      vi.mocked(
        mockContentGenerator.generateContentStream,
      ).mockImplementationOnce(async (params) => {
        capturedModel = params.model;
        capturedContents = params.contents as Content[];
        return (async function* () {
          yield textChunk('continued under new model', 'STOP');
        })();
      });

      const resumedStream = await chat.sendMessageStream(
        { model: 'm31a-3-pro' },
        'Continue please',
        'prompt-161-model-after-continue',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of resumedStream) {
        // consume
      }

      expect(capturedModel).toBe('m31a-3-pro');
      expect(capturedContents).toHaveLength(3);
      expect(capturedContents![0].parts?.[0]?.text).toBe('original long task');
      expect(capturedContents![1].parts?.[0]?.text).toContain(
        'progress under first model',
      );
    });

    it('does not mix turns when the model switches during an active stream (issue #161)', async () => {
      await chat.initialize();
      const service = chat.getChatRecordingService();
      vi.mocked(mockContentGenerator.generateContentStream).mockImplementation(
        async () =>
          (async function* () {
            yield textChunk('partial under original model');
            // The user switches model mid-stream; the in-flight turn must
            // stay attributed to (and preserved under) the original model.
            mockConfig.setModel('m31a-3-pro');
            throw new Error('provider stream dropped');
          })(),
      );

      const failedStream = await chat.sendMessageStream(
        { model: 'm31a-2.0-flash' },
        'original long task',
        'prompt-161-model-during',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      await expect(
        (async () => {
          for await (const _ of failedStream) {
            // consume
          }
        })(),
      ).rejects.toThrow('provider stream dropped');

      expect(service.getConversation()?.assistantAttempts?.[0].model).toBe(
        'm31a-2.0-flash',
      );
      const turnsAfterFailure = chat.agentHistory.get();
      expect(turnsAfterFailure).toHaveLength(2);
      expect(turnsAfterFailure[1].content.parts?.[0]?.text).toContain(
        'partial under original model',
      );
    });

    it('preserves completed tool results in history when the continuation stream is interrupted (issue #161)', async () => {
      vi.mocked(
        mockContentGenerator.generateContentStream,
      ).mockImplementationOnce(async () =>
        (async function* () {
          yield {
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [
                    {
                      functionCall: {
                        id: 'call-161',
                        name: 'run_shell_command',
                        args: { command: 'npm test' },
                      },
                    },
                  ],
                },
                finishReason: 'STOP',
              },
            ],
          } as unknown as GenerateContentResponse;
        })(),
      );

      const toolStream = await chat.sendMessageStream(
        { model: 'm31a-pro' },
        'run the tests',
        'prompt-161-tool',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of toolStream) {
        // consume: tool call completes, model turn enters history
      }

      vi.mocked(mockContentGenerator.generateContentStream).mockImplementation(
        async () =>
          (async function* () {
            yield textChunk('analyzing pass output');
            throw new Error('provider stream dropped');
          })(),
      );
      const failedStream = await chat.sendMessageStream(
        { model: 'm31a-pro' },
        [
          {
            functionResponse: {
              id: 'call-161',
              name: 'run_shell_command',
              response: { output: 'PASS' },
            },
          },
        ],
        'prompt-161-tool',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      await expect(
        (async () => {
          for await (const _ of failedStream) {
            // consume
          }
        })(),
      ).rejects.toThrow('provider stream dropped');

      const turns = chat.agentHistory.get();
      expect(turns).toHaveLength(4);
      const allParts = turns.flatMap((t) => t.content.parts ?? []);
      expect(
        allParts.filter((p) => p.functionCall?.id === 'call-161'),
      ).toHaveLength(1);
      expect(
        allParts.filter((p) => p.functionResponse?.id === 'call-161'),
      ).toHaveLength(1);
      expect(turns[3].content.parts?.[0]?.text).toContain(
        'analyzing pass output',
      );

      let capturedContents: Content[] | undefined;
      vi.mocked(
        mockContentGenerator.generateContentStream,
      ).mockImplementationOnce(async (params) => {
        capturedContents = params.contents as Content[];
        return (async function* () {
          yield textChunk('summarized the pass', 'STOP');
        })();
      });
      const resumedStream = await chat.sendMessageStream(
        { model: 'm31a-pro' },
        'Continue please',
        'prompt-161-tool-continue',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of resumedStream) {
        // consume
      }
      const capturedParts = (capturedContents ?? []).flatMap(
        (c) => c.parts ?? [],
      );
      expect(
        capturedParts.filter((p) => p.functionCall?.id === 'call-161'),
      ).toHaveLength(1);
      expect(
        capturedParts.filter((p) => p.functionResponse?.id === 'call-161'),
      ).toHaveLength(1);
      expect(capturedContents!.at(-1)).toEqual({
        role: 'user',
        parts: [{ text: 'Continue please' }],
      });
    });

    it('closes an unanswered tool call with an interrupted response when the user continues instead (issue #161)', async () => {
      vi.mocked(
        mockContentGenerator.generateContentStream,
      ).mockImplementationOnce(async () =>
        (async function* () {
          yield {
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [
                    {
                      functionCall: {
                        id: 'call-161-unanswered',
                        name: 'run_shell_command',
                        args: { command: 'npm test' },
                      },
                    },
                  ],
                },
                finishReason: 'STOP',
              },
            ],
          } as unknown as GenerateContentResponse;
        })(),
      );
      const toolStream = await chat.sendMessageStream(
        { model: 'm31a-pro' },
        'run the tests',
        'prompt-161-tool-unanswered',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of toolStream) {
        // consume: model turn with the tool call enters history, but the
        // tool never executes (interrupted before execution).
      }

      let capturedContents: Content[] | undefined;
      vi.mocked(
        mockContentGenerator.generateContentStream,
      ).mockImplementationOnce(async (params) => {
        capturedContents = params.contents as Content[];
        return (async function* () {
          yield textChunk('acknowledged interruption', 'STOP');
        })();
      });
      const resumedStream = await chat.sendMessageStream(
        { model: 'm31a-pro' },
        'Continue please',
        'prompt-161-tool-unanswered-continue',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of resumedStream) {
        // consume
      }

      const capturedParts = (capturedContents ?? []).flatMap(
        (c) => c.parts ?? [],
      );
      expect(
        capturedParts.filter(
          (p) => p.functionCall?.id === 'call-161-unanswered',
        ),
      ).toHaveLength(1);
      // The unexecuted call is closed with an interrupted response, so
      // the model cannot mistake it for a completed result.
      expect(
        capturedParts.filter(
          (p) =>
            p.functionResponse?.response?.['error'] ===
            INTERRUPTED_TOOL_RESPONSE_ERROR,
        ),
      ).toHaveLength(1);
      expect(capturedContents!.at(-1)).toEqual({
        role: 'user',
        parts: [{ text: 'Continue please' }],
      });
    });

    it('preserves continuation context with context management enabled (issue #161)', async () => {
      vi.mocked(mockConfig.isContextManagementEnabled).mockReturnValue(true);
      await chat.initialize();
      vi.mocked(mockContentGenerator.generateContentStream).mockImplementation(
        async () =>
          (async function* () {
            yield textChunk('cm partial progress');
            throw new Error('provider stream dropped');
          })(),
      );

      const failedStream = await chat.sendMessageStream(
        { model: 'm31a-pro' },
        'cm original task',
        'prompt-161-cm',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      await expect(
        (async () => {
          for await (const _ of failedStream) {
            // consume
          }
        })(),
      ).rejects.toThrow('provider stream dropped');

      const turns = chat.agentHistory.get();
      expect(
        turns.filter(
          (t) =>
            t.content.role === 'user' &&
            t.content.parts?.some((p) => p.text === 'cm original task'),
        ),
      ).toHaveLength(1);
      expect(turns.at(-1)?.content.role).toBe('model');
      expect(turns.at(-1)?.content.parts?.[0]?.text).toContain(
        'cm partial progress',
      );

      // With context management the client records the follow-up user
      // turn and syncs history before sending; simulate that hand-off.
      chat.setHistory([
        ...turns,
        {
          id: 'cm-continue-user',
          content: { role: 'user', parts: [{ text: 'Continue please' }] },
        },
      ]);
      let capturedContents: Content[] | undefined;
      vi.mocked(
        mockContentGenerator.generateContentStream,
      ).mockImplementationOnce(async (params) => {
        capturedContents = params.contents as Content[];
        return (async function* () {
          yield textChunk('cm resumed', 'STOP');
        })();
      });
      const resumedStream = await chat.sendMessageStream(
        { model: 'm31a-pro' },
        'Continue please',
        'prompt-161-cm-continue',
        new AbortController().signal,
        LlmRole.MAIN,
      );
      for await (const _ of resumedStream) {
        // consume
      }

      expect(capturedContents).toHaveLength(3);
      expect(capturedContents![0].parts?.[0]?.text).toBe('cm original task');
      expect(capturedContents![1].parts?.[0]?.text).toContain(
        'cm partial progress',
      );
      expect(capturedContents![2]).toEqual({
        role: 'user',
        parts: [{ text: 'Continue please' }],
      });
    });

    it('delegates orderly-shutdown flush to the recording service', async () => {
      await chat.initialize();
      const service = chat.getChatRecordingService();
      const flushSpy = vi.spyOn(service, 'flushAllAssistantTurns');
      expect(chat.flushAssistantTurn()).toBe(true);
      expect(flushSpy).toHaveBeenCalledTimes(1);
      flushSpy.mockRestore();
    });

    it('journals incrementally through the Turn adapter used by the legacy UI stream', async () => {
      await chat.initialize();
      const service = chat.getChatRecordingService();
      vi.mocked(mockContentGenerator.generateContentStream).mockImplementation(
        async () =>
          (async function* () {
            yield textChunk('via ');
            yield textChunk('turn adapter', 'STOP');
          })(),
      );

      const turn = new Turn(chat, 'prompt-turn-adapter');
      const events = [];
      for await (const event of turn.run(
        { model: 'm31a-pro' },
        'adapter prompt',
        new AbortController().signal,
      )) {
        events.push(event);
      }
      expect(events.some((e) => e.type === M31aEventType.Content)).toBe(true);

      const conversation = service.getConversation();
      expect(conversation?.assistantAttempts?.map((a) => a.status)).toEqual([
        'completed',
      ]);
      const modelMsg = (conversation?.messages ?? []).find(
        (m) => m.type === 'm31a',
      );
      if (modelMsg?.type === 'm31a') {
        expect(modelMsg.content).toBe('via turn adapter');
        expect(modelMsg.turnStatus).toBe('completed');
      } else {
        throw new Error('expected m31a message via Turn adapter');
      }
    });
  });
});
