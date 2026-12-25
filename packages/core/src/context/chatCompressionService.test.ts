import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  ChatCompressionService,
  isValidStateSnapshot,
  findCompressSplitPoint,
  modelStringToModelConfigAlias,
  collapseOlderFunctionResponses,
  RECENT_TURNS_PROTECTED,
  COMPACTION_PRECOMPUTE_LEAD_TOKENS,
  shouldPrecomputeCompression,
  CompactionPrecomputer,
  ProactiveCompactionLifecycle,
  computeHistoryFingerprint,
  isPreparedCompactionValid,
  COMPRESSION_VERIFIED_NO_CHANGES,
  type CompactionPreparation,
} from './chatCompressionService.js';
import type { Content, GenerateContentResponse, Part } from '@m31a/genai';
import { CompressionStatus } from '../core/turn.js';
import type { BaseLlmClient } from '../core/baseLlmClient.js';
import type { M31aChat } from '../core/m31aChat.js';
import type { Config } from '../config/config.js';
import * as fileUtils from '../utils/fileUtils.js';
import { getInitialChatHistory } from '../utils/environmentContext.js';

const { TOOL_OUTPUTS_DIR } = fileUtils;
import * as tokenCalculation from '../utils/tokenCalculation.js';
import { tokenLimit } from '../core/tokenLimits.js';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

vi.mock('../telemetry/loggers.js');
vi.mock('../utils/environmentContext.js');
vi.mock('../core/tokenLimits.js');

describe('isValidStateSnapshot', () => {
  it('accepts the complete state snapshot envelope and XML comments', () => {
    expect(
      isValidStateSnapshot(`<state_snapshot>
<overall_goal>Keep the engineering task moving without losing source facts.</overall_goal>
<active_constraints>Respect explicit user requirements.</active_constraints>
<key_knowledge>Preserve paths, identifiers, and verified tool output.</key_knowledge>
<artifact_trail>Record changes and their reasons.</artifact_trail>
<file_system_state>Keep the current workspace state.</file_system_state>
<recent_actions>Summarize observed actions.</recent_actions>
<task_state>Keep unfinished work visible.</task_state>
</state_snapshot>`),
    ).toBe(true);
    expect(
      isValidStateSnapshot(`<state_snapshot><!-- prompt comment -->
<overall_goal>Goal</overall_goal>
<active_constraints>Rules</active_constraints>
<key_knowledge>Facts</key_knowledge>
<artifact_trail>Changes</artifact_trail>
<file_system_state>Files</file_system_state>
<recent_actions>Actions</recent_actions>
<task_state>Tasks</task_state>
</state_snapshot>`),
    ).toBe(true);
  });

  it('rejects incomplete, malformed, and oversized snapshots', () => {
    expect(
      isValidStateSnapshot(
        '<state_snapshot><overall_goal>goal</overall_goal></state_snapshot>',
      ),
    ).toBe(false);
    expect(
      isValidStateSnapshot(`<state_snapshot>
<overall_goal>Keep the engineering task moving without losing source facts.</overall_goal>
<active_constraints>Respect explicit user requirements.</active_constraints>
<key_knowledge>Preserve paths, identifiers, and verified tool output.</key_knowledge>
<artifact_trail>Record changes and their reasons.</artifact_trail>
<file_system_state>Keep the current workspace state.</file_system_state>
<recent_actions>Summarize observed actions.</recent_actions>
<task_state>Keep unfinished work visible.</recent_actions>
</state_snapshot>`),
    ).toBe(false);
    expect(
      isValidStateSnapshot(`<state_snapshot>
<overall_goal>Keep the engineering task moving without losing source facts.</overall_goal>
<active_constraints>Respect explicit user requirements.</active_constraints>
<key_knowledge>Preserve paths, identifiers, and verified tool output.</key_knowledge>
<artifact_trail>Record changes and their reasons.</artifact_trail>
<file_system_state>Keep the current workspace state.</file_system_state>
<recent_actions>Summarize observed actions.</recent_actions>
<task_state>Keep unfinished work visible.</task_state>
</state_snapshot>${'x'.repeat(256 * 1024)}`),
    ).toBe(false);
  });
});

describe('findCompressSplitPoint', () => {
  it('should throw an error for non-positive numbers', () => {
    expect(() => findCompressSplitPoint([], 0)).toThrow(
      'Fraction must be between 0 and 1',
    );
  });

  it('should throw an error for a fraction greater than or equal to 1', () => {
    expect(() => findCompressSplitPoint([], 1)).toThrow(
      'Fraction must be between 0 and 1',
    );
  });

  it('should handle an empty history', () => {
    expect(findCompressSplitPoint([], 0.5)).toBe(0);
  });

  it('should handle a fraction in the middle', () => {
    const history: Content[] = [
      { role: 'user', parts: [{ text: 'This is the first message.' }] }, // JSON length: 66 (19%)
      { role: 'model', parts: [{ text: 'This is the second message.' }] }, // JSON length: 68 (40%)
      { role: 'user', parts: [{ text: 'This is the third message.' }] }, // JSON length: 66 (60%)
      { role: 'model', parts: [{ text: 'This is the fourth message.' }] }, // JSON length: 68 (80%)
      { role: 'user', parts: [{ text: 'This is the fifth message.' }] }, // JSON length: 65 (100%)
    ];
    expect(findCompressSplitPoint(history, 0.5)).toBe(4);
  });

  it('should handle a fraction of last index', () => {
    const history: Content[] = [
      { role: 'user', parts: [{ text: 'This is the first message.' }] }, // JSON length: 66 (19%)
      { role: 'model', parts: [{ text: 'This is the second message.' }] }, // JSON length: 68 (40%)
      { role: 'user', parts: [{ text: 'This is the third message.' }] }, // JSON length: 66 (60%)
      { role: 'model', parts: [{ text: 'This is the fourth message.' }] }, // JSON length: 68 (80%)
      { role: 'user', parts: [{ text: 'This is the fifth message.' }] }, // JSON length: 65 (100%)
    ];
    expect(findCompressSplitPoint(history, 0.9)).toBe(4);
  });

  it('should handle a fraction of after last index', () => {
    const history: Content[] = [
      { role: 'user', parts: [{ text: 'This is the first message.' }] }, // JSON length: 66 (24%)
      { role: 'model', parts: [{ text: 'This is the second message.' }] }, // JSON length: 68 (50%)
      { role: 'user', parts: [{ text: 'This is the third message.' }] }, // JSON length: 66 (74%)
      { role: 'model', parts: [{ text: 'This is the fourth message.' }] }, // JSON length: 68 (100%)
    ];
    expect(findCompressSplitPoint(history, 0.8)).toBe(4);
  });

  it('should return earlier splitpoint if no valid ones are after threshold', () => {
    const history: Content[] = [
      { role: 'user', parts: [{ text: 'This is the first message.' }] },
      { role: 'model', parts: [{ text: 'This is the second message.' }] },
      { role: 'user', parts: [{ text: 'This is the third message.' }] },
      { role: 'model', parts: [{ functionCall: { name: 'foo', args: {} } }] },
    ];
    // Can't return 4 because the previous item has a function call.
    expect(findCompressSplitPoint(history, 0.99)).toBe(2);
  });

  it('should handle a history with only one item', () => {
    const historyWithEmptyParts: Content[] = [
      { role: 'user', parts: [{ text: 'Message 1' }] },
    ];
    expect(findCompressSplitPoint(historyWithEmptyParts, 0.5)).toBe(0);
  });

  it('should handle history with weird parts', () => {
    const historyWithEmptyParts: Content[] = [
      { role: 'user', parts: [{ text: 'Message 1' }] },
      {
        role: 'model',
        parts: [{ fileData: { fileUri: 'derp', mimeType: 'text/plain' } }],
      },
      { role: 'user', parts: [{ text: 'Message 2' }] },
    ];
    expect(findCompressSplitPoint(historyWithEmptyParts, 0.5)).toBe(2);
  });

  it('should reject a NaN fraction', () => {
    expect(() => findCompressSplitPoint([], NaN)).toThrow(
      'Fraction must be between 0 and 1',
    );
  });

  it('weights turns by estimated tokens rather than JSON character length', () => {
    const history: Content[] = [];
    for (let i = 0; i < 20; i++) {
      const text = i < 10 ? 'a'.repeat(1000) : '漢'.repeat(1000);
      history.push({ role: i % 2 === 0 ? 'user' : 'model', parts: [{ text }] });
    }
    // Token-weighted 70% threshold lands at the user turn index 18;
    // the old character-weighted split returned 14.
    expect(findCompressSplitPoint(history, 0.7)).toBe(18);
  });
});

describe('modelStringToModelConfigAlias', () => {
  it('should return the default model for unexpected aliases', () => {
    expect(modelStringToModelConfigAlias('m31a-flash-flash')).toBe(
      'chat-compression-default',
    );
  });

  it('should handle valid names', () => {
    expect(
      modelStringToModelConfigAlias('nvidia/nemotron-3-ultra-550b-a55b'),
    ).toBe('chat-compression-default');
    expect(modelStringToModelConfigAlias('custom-model')).toBe(
      'chat-compression-default',
    );
  });
});

describe('ChatCompressionService', () => {
  let service: ChatCompressionService;
  let mockChat: M31aChat;
  let mockConfig: Config;
  let testTempDir: string;
  const mockModel = 'm31a-2.5-pro';
  const mockPromptId = 'test-prompt-id';

  beforeEach(() => {
    testTempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'chat-compression-test-'),
    );
    service = new ChatCompressionService();
    mockChat = {
      getHistory: vi.fn(),
      getLastPromptTokenCount: vi.fn().mockReturnValue(500),
    } as unknown as M31aChat;

    const mockGenerateContent = vi
      .fn()
      .mockResolvedValueOnce({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: `<state_snapshot>
<overall_goal>Keep the engineering task moving without losing source facts.</overall_goal>
<active_constraints>Respect explicit user requirements.</active_constraints>
<key_knowledge>Preserve paths, identifiers, and verified tool output.</key_knowledge>
<artifact_trail>Record changes and their reasons.</artifact_trail>
<file_system_state>Keep the current workspace state.</file_system_state>
<recent_actions>Summarize observed actions.</recent_actions>
<task_state>Keep unfinished work visible.</task_state>
</state_snapshot>`,
                },
              ],
            },
          },
        ],
      } as unknown as GenerateContentResponse)
      .mockResolvedValueOnce({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: `<state_snapshot>
<overall_goal>Verified summary keeps the engineering task moving without losing source facts.</overall_goal>
<active_constraints>Respect explicit user requirements.</active_constraints>
<key_knowledge>Preserve paths, identifiers, and verified tool output.</key_knowledge>
<artifact_trail>Record changes and their reasons.</artifact_trail>
<file_system_state>Keep the current workspace state.</file_system_state>
<recent_actions>Summarize observed actions.</recent_actions>
<task_state>Keep unfinished work visible.</task_state>
</state_snapshot>`,
                },
              ],
            },
          },
        ],
      } as unknown as GenerateContentResponse);

    mockConfig = {
      get config() {
        return this;
      },
      getCompressionThreshold: vi.fn(),
      getBaseLlmClient: vi.fn().mockReturnValue({
        generateContent: mockGenerateContent,
      }),
      isInteractive: vi.fn().mockReturnValue(false),
      getActiveModel: vi.fn().mockReturnValue(mockModel),
      getSessionId: vi.fn().mockReturnValue('test-session'),
      getContentGenerator: vi.fn().mockReturnValue({
        countTokens: vi.fn().mockResolvedValue({ totalTokens: 100 }),
      }),
      getEnableHooks: vi.fn().mockReturnValue(false),
      getMessageBus: vi.fn().mockReturnValue(undefined),
      getHookSystem: () => undefined,
      getNextCompressionTruncationId: vi.fn().mockReturnValue(1),
      getTruncateToolOutputThreshold: vi.fn().mockReturnValue(40000),
      storage: {
        getProjectTempDir: vi.fn().mockReturnValue(testTempDir),
      },
      getApprovedPlanPath: vi.fn().mockReturnValue('/path/to/plan.md'),
    } as unknown as Config;

    vi.mocked(getInitialChatHistory).mockImplementation(
      async (_config, extraHistory) => (extraHistory ? [...extraHistory] : []),
    );
    vi.mocked(tokenLimit).mockReturnValue(1_000_000);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (fs.existsSync(testTempDir)) {
      fs.rmSync(testTempDir, { recursive: true, force: true });
    }
  });

  it('should return NOOP if history is empty', async () => {
    vi.mocked(mockChat.getHistory).mockReturnValue([]);
    const result = await service.compress(
      mockChat,
      mockPromptId,
      false,
      mockModel,
      mockConfig,
      false,
    );
    expect(result.info.compressionStatus).toBe(CompressionStatus.NOOP);
    expect(result.newHistory).toBeNull();
  });

  it('should return NOOP if previously failed and not forced', async () => {
    vi.mocked(mockChat.getHistory).mockReturnValue([
      { role: 'user', parts: [{ text: 'hi' }] },
    ]);
    const result = await service.compress(
      mockChat,
      mockPromptId,
      false,
      mockModel,
      mockConfig,
      false,
    );
    // It should now attempt compression even if previously failed (logic removed)
    // But since history is small, it will be NOOP due to threshold
    expect(result.info.compressionStatus).toBe(CompressionStatus.NOOP);
    expect(result.newHistory).toBeNull();
  });

  it('should return NOOP if under token threshold and not forced', async () => {
    vi.mocked(mockChat.getHistory).mockReturnValue([
      { role: 'user', parts: [{ text: 'hi' }] },
    ]);
    vi.mocked(mockChat.getLastPromptTokenCount).mockReturnValue(600);
    vi.mocked(tokenLimit).mockReturnValue(1000);
    // Threshold is 0.5 * 1000 = 500. 600 > 500, so it SHOULD compress.
    // Wait, the default threshold is 0.5.
    // Let's set it explicitly.
    vi.mocked(mockConfig.getCompressionThreshold).mockResolvedValue(0.7);
    // 600 < 700, so NOOP.

    const result = await service.compress(
      mockChat,
      mockPromptId,
      false,
      mockModel,
      mockConfig,
      false,
    );
    expect(result.info.compressionStatus).toBe(CompressionStatus.NOOP);
    expect(result.newHistory).toBeNull();
  });

  it('should compress if over token threshold with verification turn', async () => {
    const history: Content[] = [
      { role: 'user', parts: [{ text: 'msg1' }] },
      { role: 'model', parts: [{ text: 'msg2' }] },
      { role: 'user', parts: [{ text: 'msg3' }] },
      { role: 'model', parts: [{ text: 'msg4' }] },
    ];
    vi.mocked(mockChat.getHistory).mockReturnValue(history);
    vi.mocked(mockChat.getLastPromptTokenCount).mockReturnValue(600000);
    // 600k > 500k (0.5 * 1M), so should compress.

    const result = await service.compress(
      mockChat,
      mockPromptId,
      false,
      mockModel,
      mockConfig,
      false,
    );

    expect(result.info.compressionStatus).toBe(CompressionStatus.COMPRESSED);
    expect(result.newHistory).not.toBeNull();
    // It should contain the final verified summary
    expect(result.newHistory![0].parts![0].text).toContain('<state_snapshot>');
    expect(mockConfig.getBaseLlmClient().generateContent).toHaveBeenCalledTimes(
      2,
    );
  });

  it('bounds verification output with a per-call cap derived from the summary (#167)', async () => {
    const history: Content[] = [
      { role: 'user', parts: [{ text: 'msg1' }] },
      { role: 'model', parts: [{ text: 'msg2' }] },
      { role: 'user', parts: [{ text: 'msg3' }] },
      { role: 'model', parts: [{ text: 'msg4' }] },
    ];
    vi.mocked(mockChat.getHistory).mockReturnValue(history);
    vi.mocked(mockChat.getLastPromptTokenCount).mockReturnValue(600000);

    const result = await service.compress(
      mockChat,
      mockPromptId,
      false,
      mockModel,
      mockConfig,
      false,
    );

    expect(result.info.compressionStatus).toBe(CompressionStatus.COMPRESSED);
    const calls = vi.mocked(mockConfig.getBaseLlmClient().generateContent).mock
      .calls;
    expect(calls).toHaveLength(2);
    // Summary call stays unbounded; only verification is capped.
    expect(calls[0][0].modelConfigKey.maxOutputTokensOverride).toBeUndefined();
    const verificationCap = calls[1][0].modelConfigKey.maxOutputTokensOverride;
    expect(verificationCap).toBeGreaterThanOrEqual(1024);
    expect(verificationCap).toBeLessThanOrEqual(65_536);
  });

  it('keeps the validated first-pass snapshot when the verification call fails', async () => {
    const history: Content[] = [
      { role: 'user', parts: [{ text: 'Preserve the original objective.' }] },
      { role: 'model', parts: [{ text: 'Initial implementation notes.' }] },
      { role: 'user', parts: [{ text: 'Continue without changing scope.' }] },
      { role: 'model', parts: [{ text: 'Additional implementation notes.' }] },
    ];
    vi.mocked(mockChat.getHistory).mockReturnValue(history);
    vi.mocked(mockChat.getLastPromptTokenCount).mockReturnValue(600000);

    const validSnapshot = `<state_snapshot>
<overall_goal>Keep the original objective intact.</overall_goal>
<active_constraints>Do not change the scope.</active_constraints>
<key_knowledge>Preserve verified technical facts.</key_knowledge>
<artifact_trail>Track important artifact changes.</artifact_trail>
<file_system_state>Keep the current workspace state.</file_system_state>
<recent_actions>Summarize actions already taken.</recent_actions>
<task_state>Preserve remaining work.</task_state>
</state_snapshot>`;
    const generateContent = vi
      .fn()
      .mockResolvedValueOnce({
        candidates: [{ content: { parts: [{ text: validSnapshot }] } }],
      } as unknown as GenerateContentResponse)
      .mockRejectedValueOnce(new Error('verification provider unavailable'));
    vi.mocked(mockConfig.getBaseLlmClient).mockReturnValue({
      generateContent,
    } as unknown as BaseLlmClient);

    const result = await service.compress(
      mockChat,
      mockPromptId,
      false,
      mockModel,
      mockConfig,
      false,
    );

    expect(result.info.compressionStatus).toBe(CompressionStatus.COMPRESSED);
    expect(result.newHistory?.[0]?.parts?.[0]?.text).toContain(
      'Keep the original objective intact.',
    );
    expect(generateContent).toHaveBeenCalledTimes(2);
  });

  it('preserves answered clarifications deterministically when the summarizer omits them', async () => {
    const history: Content[] = [
      { role: 'user', parts: [{ text: 'Build the storage layer.' }] },
      {
        role: 'user',
        parts: [
          {
            functionResponse: {
              name: 'ask_user',
              response: {
                output: JSON.stringify({
                  answers: { '0': 'PostgreSQL' },
                  questions: ['Which database?'],
                }),
              },
            },
          },
        ],
      },
      { role: 'model', parts: [{ text: 'msg2' }] },
      { role: 'user', parts: [{ text: 'msg3' }] },
      { role: 'model', parts: [{ text: 'msg4' }] },
    ];
    vi.mocked(mockChat.getHistory).mockReturnValue(history);
    vi.mocked(mockChat.getLastPromptTokenCount).mockReturnValue(600000);

    const result = await service.compress(
      mockChat,
      mockPromptId,
      false,
      mockModel,
      mockConfig,
      false,
    );

    expect(result.info.compressionStatus).toBe(CompressionStatus.COMPRESSED);
    const summaryText = result.newHistory![0].parts![0].text ?? '';
    // The mocked summarizer omitted the answer; runtime preservation must
    // still carry the full question + verbatim answer into the summary.
    expect(summaryText).toContain('<clarification_state>');
    expect(summaryText).toContain('Which database?');
    expect(summaryText).toContain('PostgreSQL');
  });

  it('should fall back to initial summary if verification response is empty', async () => {
    const history: Content[] = [
      { role: 'user', parts: [{ text: 'msg1' }] },
      { role: 'model', parts: [{ text: 'msg2' }] },
    ];
    vi.mocked(mockChat.getHistory).mockReturnValue(history);
    vi.mocked(mockChat.getLastPromptTokenCount).mockReturnValue(600000);

    // Completely override the LLM client for this test to avoid conflicting with beforeEach mocks
    const mockLlmClient = {
      generateContent: vi
        .fn()
        .mockResolvedValueOnce({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: `<state_snapshot>
<overall_goal>Keep the engineering task moving without losing source facts.</overall_goal>
<active_constraints>Respect explicit user requirements.</active_constraints>
<key_knowledge>Preserve paths, identifiers, and verified tool output.</key_knowledge>
<artifact_trail>Record changes and their reasons.</artifact_trail>
<file_system_state>Keep the current workspace state.</file_system_state>
<recent_actions>Summarize observed actions.</recent_actions>
<task_state>Keep unfinished work visible.</task_state>
</state_snapshot>`,
                  },
                ],
              },
            },
          ],
        } as unknown as GenerateContentResponse)
        .mockResolvedValueOnce({
          candidates: [{ content: { parts: [{ text: '   ' }] } }],
        } as unknown as GenerateContentResponse),
    };
    vi.mocked(mockConfig.getBaseLlmClient).mockReturnValue(
      mockLlmClient as unknown as BaseLlmClient,
    );

    const result = await service.compress(
      mockChat,
      mockPromptId,
      false,
      mockModel,
      mockConfig,
      false,
    );

    expect(result.info.compressionStatus).toBe(CompressionStatus.COMPRESSED);
    expect(result.newHistory![0].parts![0].text).toContain('<state_snapshot>');
  });

  it('keeps the first-pass snapshot when the verifier returns the no-changes sentinel', async () => {
    const history: Content[] = [
      { role: 'user', parts: [{ text: 'Preserve the original objective.' }] },
      { role: 'model', parts: [{ text: 'Initial implementation notes.' }] },
      { role: 'user', parts: [{ text: 'Continue without changing scope.' }] },
      { role: 'model', parts: [{ text: 'Additional implementation notes.' }] },
    ];
    vi.mocked(mockChat.getHistory).mockReturnValue(history);
    vi.mocked(mockChat.getLastPromptTokenCount).mockReturnValue(600000);

    const validSnapshot = `<state_snapshot>
<overall_goal>Keep the original objective intact.</overall_goal>
<active_constraints>Do not change the scope.</active_constraints>
<key_knowledge>Preserve verified technical facts.</key_knowledge>
<artifact_trail>Track important artifact changes.</artifact_trail>
<file_system_state>Keep the current workspace state.</file_system_state>
<recent_actions>Summarize actions already taken.</recent_actions>
<task_state>Preserve remaining work.</task_state>
</state_snapshot>`;
    const generateContent = vi
      .fn()
      .mockResolvedValueOnce({
        candidates: [{ content: { parts: [{ text: validSnapshot }] } }],
      } as unknown as GenerateContentResponse)
      .mockResolvedValueOnce({
        candidates: [
          { content: { parts: [{ text: COMPRESSION_VERIFIED_NO_CHANGES }] } },
        ],
      } as unknown as GenerateContentResponse);
    vi.mocked(mockConfig.getBaseLlmClient).mockReturnValue({
      generateContent,
    } as unknown as BaseLlmClient);

    const result = await service.compress(
      mockChat,
      mockPromptId,
      false,
      mockModel,
      mockConfig,
      false,
    );

    expect(result.info.compressionStatus).toBe(CompressionStatus.COMPRESSED);
    expect(result.newHistory?.[0]?.parts?.[0]?.text).toContain(
      'Keep the original objective intact.',
    );
    expect(generateContent).toHaveBeenCalledTimes(2);
    const verificationCall = generateContent.mock.calls[1][0];
    const verificationPrompt =
      verificationCall.contents?.[verificationCall.contents.length - 1]
        ?.parts?.[0].text;
    expect(verificationPrompt).toContain(
      `output exactly ${COMPRESSION_VERIFIED_NO_CHANGES}`,
    );
  });

  it('should use anchored instruction when a previous snapshot is present', async () => {
    const history: Content[] = [
      {
        role: 'user',
        parts: [{ text: '<state_snapshot>old</state_snapshot>' }],
      },
      { role: 'model', parts: [{ text: 'msg2' }] },
      { role: 'user', parts: [{ text: 'msg3' }] },
      { role: 'model', parts: [{ text: 'msg4' }] },
    ];
    vi.mocked(mockChat.getHistory).mockReturnValue(history);
    vi.mocked(mockChat.getLastPromptTokenCount).mockReturnValue(800);
    vi.mocked(tokenLimit).mockReturnValue(1000);

    await service.compress(
      mockChat,
      mockPromptId,
      false,
      mockModel,
      mockConfig,
      false,
    );

    const firstCall = vi.mocked(mockConfig.getBaseLlmClient().generateContent)
      .mock.calls[0][0];
    const lastContent = firstCall.contents?.[firstCall.contents.length - 1];
    expect(lastContent?.parts?.[0].text).toContain(
      'A previous <state_snapshot> exists',
    );
  });

  it('should include the approved plan path in the system instruction', async () => {
    const planPath = '/custom/plan/path.md';
    vi.mocked(mockConfig.getApprovedPlanPath).mockReturnValue(planPath);
    vi.mocked(mockConfig.getActiveModel).mockReturnValue(
      'nvidia/nemotron-3-ultra-550b-a55b',
    );

    const history: Content[] = [
      { role: 'user', parts: [{ text: 'msg1' }] },
      { role: 'model', parts: [{ text: 'msg2' }] },
    ];
    vi.mocked(mockChat.getHistory).mockReturnValue(history);
    vi.mocked(mockChat.getLastPromptTokenCount).mockReturnValue(600000);

    await service.compress(
      mockChat,
      mockPromptId,
      false,
      mockModel,
      mockConfig,
      false,
    );

    const firstCallText = (
      vi.mocked(mockConfig.getBaseLlmClient().generateContent).mock.calls[0][0]
        .systemInstruction as Part
    ).text;
    expect(firstCallText).toContain('### APPROVED PLAN PRESERVATION');
    expect(firstCallText).toContain(planPath);
  });

  it('should not include the approved plan section if no approved plan path exists', async () => {
    vi.mocked(mockConfig.getApprovedPlanPath).mockReturnValue(undefined);

    const history: Content[] = [
      { role: 'user', parts: [{ text: 'msg1' }] },
      { role: 'model', parts: [{ text: 'msg2' }] },
    ];
    vi.mocked(mockChat.getHistory).mockReturnValue(history);
    vi.mocked(mockChat.getLastPromptTokenCount).mockReturnValue(600000);

    await service.compress(
      mockChat,
      mockPromptId,
      false,
      mockModel,
      mockConfig,
      false,
    );

    const firstCallText = (
      vi.mocked(mockConfig.getBaseLlmClient().generateContent).mock.calls[0][0]
        .systemInstruction as Part
    ).text;
    expect(firstCallText).not.toContain('### APPROVED PLAN PRESERVATION');
  });

  it('should force compress even if under threshold', async () => {
    const history: Content[] = [
      { role: 'user', parts: [{ text: 'msg1' }] },
      { role: 'model', parts: [{ text: 'msg2' }] },
      { role: 'user', parts: [{ text: 'msg3' }] },
      { role: 'model', parts: [{ text: 'msg4' }] },
    ];
    vi.mocked(mockChat.getHistory).mockReturnValue(history);
    vi.mocked(mockChat.getLastPromptTokenCount).mockReturnValue(1000);

    const result = await service.compress(
      mockChat,
      mockPromptId,
      true, // forced
      mockModel,
      mockConfig,
      false,
    );

    expect(result.info.compressionStatus).toBe(CompressionStatus.COMPRESSED);
    expect(result.newHistory).not.toBeNull();
  });

  it('should return FAILED if new token count is inflated', async () => {
    const history: Content[] = [
      { role: 'user', parts: [{ text: 'msg1' }] },
      { role: 'model', parts: [{ text: 'msg2' }] },
    ];
    vi.mocked(mockChat.getHistory).mockReturnValue(history);
    vi.mocked(mockChat.getLastPromptTokenCount).mockReturnValue(100);

    const longSummary = `<state_snapshot>
<overall_goal>Keep the original objective intact.</overall_goal>
<active_constraints>Preserve all explicit user constraints.</active_constraints>
<key_knowledge>${'a'.repeat(1000)}</key_knowledge>
<artifact_trail>Keep the artifact trail.</artifact_trail>
<file_system_state>Keep the current file system state.</file_system_state>
<recent_actions>Keep observed actions.</recent_actions>
<task_state>Keep remaining tasks.</task_state>
</state_snapshot>`;
    vi.mocked(mockConfig.getBaseLlmClient().generateContent).mockResolvedValue({
      candidates: [
        {
          content: {
            parts: [{ text: longSummary }],
          },
        },
      ],
    } as unknown as GenerateContentResponse);

    // Inflate the token count by spying on calculateRequestTokenCount
    vi.spyOn(tokenCalculation, 'calculateRequestTokenCount').mockResolvedValue(
      10000,
    );

    const result = await service.compress(
      mockChat,
      mockPromptId,
      true,
      mockModel,
      mockConfig,
      false,
    );

    expect(result.info.compressionStatus).toBe(
      CompressionStatus.COMPRESSION_FAILED_INFLATED_TOKEN_COUNT,
    );
    expect(result.newHistory).toBeNull();
  });

  it('should reject malformed legacy XML without replacing active history', async () => {
    const history: Content[] = [
      { role: 'user', parts: [{ text: 'original requirement' }] },
      { role: 'model', parts: [{ text: 'previous answer' }] },
      { role: 'user', parts: [{ text: 'continue with the same requirement' }] },
      { role: 'model', parts: [{ text: 'latest answer' }] },
    ];
    vi.mocked(mockChat.getHistory).mockReturnValue(history);
    vi.mocked(mockChat.getLastPromptTokenCount).mockReturnValue(600000);
    const generateContent = vi.fn().mockResolvedValueOnce({
      candidates: [
        {
          content: {
            parts: [
              {
                text: '<state_snapshot><overall_goal>missing required sections</overall_goal></state_snapshot>',
              },
            ],
          },
        },
      ],
    } as unknown as GenerateContentResponse);
    vi.mocked(mockConfig.getBaseLlmClient).mockReturnValue({
      generateContent,
    } as unknown as BaseLlmClient);

    const result = await service.compress(
      mockChat,
      mockPromptId,
      false,
      mockModel,
      mockConfig,
      false,
    );

    expect(result.newHistory).toBeNull();
    expect(result.info.compressionStatus).toBe(
      CompressionStatus.COMPRESSION_FAILED_EMPTY_SUMMARY,
    );
    expect(generateContent).toHaveBeenCalledOnce();
  });

  it('should return COMPRESSION_FAILED_EMPTY_SUMMARY if summary is empty', async () => {
    const history: Content[] = [
      { role: 'user', parts: [{ text: 'msg1' }] },
      { role: 'model', parts: [{ text: 'msg2' }] },
    ];
    vi.mocked(mockChat.getHistory).mockReturnValue(history);
    vi.mocked(mockChat.getLastPromptTokenCount).mockReturnValue(800);
    vi.mocked(tokenLimit).mockReturnValue(1000);

    // Completely override the LLM client for this test
    const mockLlmClient = {
      generateContent: vi.fn().mockResolvedValue({
        candidates: [
          {
            content: {
              parts: [{ text: '   ' }],
            },
          },
        ],
      } as unknown as GenerateContentResponse),
    };
    vi.mocked(mockConfig.getBaseLlmClient).mockReturnValue(
      mockLlmClient as unknown as BaseLlmClient,
    );

    const result = await service.compress(
      mockChat,
      mockPromptId,
      false,
      mockModel,
      mockConfig,
      false,
    );

    expect(result.info.compressionStatus).toBe(
      CompressionStatus.COMPRESSION_FAILED_EMPTY_SUMMARY,
    );
    expect(result.newHistory).toBeNull();
  });

  describe('Reverse Token Budget Truncation', () => {
    it('should truncate older function responses when budget is exceeded', async () => {
      vi.mocked(mockConfig.getCompressionThreshold).mockResolvedValue(0.5);
      vi.mocked(mockChat.getLastPromptTokenCount).mockReturnValue(600000);

      // Large response part that exceeds budget (40k tokens).
      // Heuristic is roughly chars / 4, so 170k chars should exceed it.
      const largeResponse = 'a'.repeat(170000);

      const history: Content[] = [
        { role: 'user', parts: [{ text: 'old msg' }] },
        { role: 'model', parts: [{ text: 'old resp' }] },
        // History to keep
        { role: 'user', parts: [{ text: 'msg 1' }] },
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: 'grep',
                response: { content: largeResponse },
              },
            },
          ],
        },
        { role: 'model', parts: [{ text: 'resp 2' }] },
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: 'grep',
                response: { content: largeResponse },
              },
            },
          ],
        },
      ];

      vi.mocked(mockChat.getHistory).mockReturnValue(history);

      const result = await service.compress(
        mockChat,
        mockPromptId,
        true,
        mockModel,
        mockConfig,
        false,
      );

      expect(result.info.compressionStatus).toBe(CompressionStatus.COMPRESSED);

      // Verify the new history contains the truncated message
      const keptHistory = result.newHistory!.slice(2); // After summary and 'Got it'
      const truncatedPart = keptHistory[1].parts![0].functionResponse;
      expect(truncatedPart?.response?.['output']).toContain(
        'Output too large.',
      );

      // Verify a file was actually created in the tool_output subdirectory
      const toolOutputDir = path.join(testTempDir, TOOL_OUTPUTS_DIR);
      const files = fs.readdirSync(toolOutputDir);
      expect(files.length).toBeGreaterThan(0);
      expect(files[0]).toMatch(/grep_.*\.txt/);
    });

    it('should correctly handle massive single-line strings inside JSON by using multi-line Elephant Line logic', async () => {
      vi.mocked(mockConfig.getCompressionThreshold).mockResolvedValue(0.5);
      vi.mocked(mockChat.getLastPromptTokenCount).mockReturnValue(600000);

      // 170,000 chars on a single line to exceed budget
      const massiveSingleLine = 'a'.repeat(170000);

      const history: Content[] = [
        { role: 'user', parts: [{ text: 'old msg 1' }] },
        { role: 'model', parts: [{ text: 'old resp 1' }] },
        { role: 'user', parts: [{ text: 'old msg 2' }] },
        { role: 'model', parts: [{ text: 'old resp 2' }] },
        { role: 'user', parts: [{ text: 'old msg 3' }] },
        { role: 'model', parts: [{ text: 'old resp 3' }] },
        { role: 'user', parts: [{ text: 'msg 1' }] },
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: 'shell',
                response: { output: massiveSingleLine },
              },
            },
          ],
        },
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: 'shell',
                response: { output: massiveSingleLine },
              },
            },
          ],
        },
      ];

      vi.mocked(mockChat.getHistory).mockReturnValue(history);

      const result = await service.compress(
        mockChat,
        mockPromptId,
        true,
        mockModel,
        mockConfig,
        false,
      );

      // Verify it compressed
      expect(result.newHistory).not.toBeNull();
      // Find the shell response in the kept history (the older one was truncated)
      const keptHistory = result.newHistory!.slice(2); // after summary and 'Got it'
      const shellResponse = keptHistory.find(
        (h) =>
          h.parts?.some((p) => p.functionResponse?.name === 'shell') &&
          (h.parts?.[0].functionResponse?.response?.['output'] as string)
            ?.length < 100000,
      );
      const truncatedPart = shellResponse!.parts![0].functionResponse;
      const content = truncatedPart?.response?.['output'] as string;

      // DEFAULT_TRUNCATE_TOOL_OUTPUT_THRESHOLD = 40000 -> head=8000 (20%), tail=32000 (80%)
      expect(content).toContain(
        'Showing first 8,000 and last 32,000 characters',
      );
    });

    it('should use character-based truncation for massive single-line raw strings', async () => {
      vi.mocked(mockConfig.getCompressionThreshold).mockResolvedValue(0.5);
      vi.mocked(mockChat.getLastPromptTokenCount).mockReturnValue(600000);

      const massiveRawString = 'c'.repeat(170000);

      const history: Content[] = [
        { role: 'user', parts: [{ text: 'old msg 1' }] },
        { role: 'model', parts: [{ text: 'old resp 1' }] },
        { role: 'user', parts: [{ text: 'old msg 2' }] },
        { role: 'model', parts: [{ text: 'old resp 2' }] },
        { role: 'user', parts: [{ text: 'msg 1' }] },
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: 'raw_tool',
                response: { content: massiveRawString },
              },
            },
          ],
        },
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: 'raw_tool',
                response: { content: massiveRawString },
              },
            },
          ],
        },
      ];

      vi.mocked(mockChat.getHistory).mockReturnValue(history);

      const result = await service.compress(
        mockChat,
        mockPromptId,
        true,
        mockModel,
        mockConfig,
        false,
      );

      expect(result.newHistory).not.toBeNull();
      const keptHistory = result.newHistory!.slice(2);
      const rawResponse = keptHistory.find(
        (h) =>
          h.parts?.some((p) => p.functionResponse?.name === 'raw_tool') &&
          (h.parts?.[0].functionResponse?.response?.['output'] as string)
            ?.length < 100000,
      );
      const truncatedPart = rawResponse!.parts![0].functionResponse;
      const content = truncatedPart?.response?.['output'] as string;

      // DEFAULT_TRUNCATE_TOOL_OUTPUT_THRESHOLD = 40000 -> head=8000 (20%), tail=32000 (80%)
      expect(content).toContain(
        'Showing first 8,000 and last 32,000 characters',
      );
    });

    it('should fallback to original content and still update budget if truncation fails', async () => {
      vi.mocked(mockChat.getLastPromptTokenCount).mockReturnValue(600000);

      const largeResponse = 'd'.repeat(170000);
      const history: Content[] = [
        { role: 'user', parts: [{ text: 'old msg 1' }] },
        { role: 'model', parts: [{ text: 'old resp 1' }] },
        { role: 'user', parts: [{ text: 'old msg 2' }] },
        { role: 'model', parts: [{ text: 'old resp 2' }] },
        { role: 'user', parts: [{ text: 'msg 1' }] },
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: 'grep',
                response: { content: largeResponse },
              },
            },
          ],
        },
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: 'grep',
                response: { content: largeResponse },
              },
            },
          ],
        },
      ];

      vi.mocked(mockChat.getHistory).mockReturnValue(history);

      // Simulate failure in saving the truncated output
      vi.spyOn(fileUtils, 'saveTruncatedToolOutput').mockRejectedValue(
        new Error('Disk Full'),
      );

      const result = await service.compress(
        mockChat,
        mockPromptId,
        true,
        mockModel,
        mockConfig,
        false,
      );

      expect(result.info.compressionStatus).toBe(CompressionStatus.COMPRESSED);

      // Verify the new history contains the ORIGINAL message (not truncated)
      const keptHistory = result.newHistory!.slice(2);
      const toolResponseTurn = keptHistory.find((h) =>
        h.parts?.some((p) => p.functionResponse?.name === 'grep'),
      );
      const preservedPart = toolResponseTurn!.parts![0].functionResponse;
      expect(preservedPart?.response).toEqual({ content: largeResponse });
    });

    it('should use high-fidelity original history for summarization when under the limit, but truncated version for active window', async () => {
      // Large response in the "to compress" section (first message)
      // 300,000 chars is ~75k tokens, well under the 1,000,000 summarizer limit.
      const massiveText = 'a'.repeat(300000);
      const history: Content[] = [
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: 'grep',
                response: { content: massiveText },
              },
            },
          ],
        },
        // More history to ensure the first message is in the "to compress" group
        { role: 'user', parts: [{ text: 'msg 2' }] },
        { role: 'model', parts: [{ text: 'resp 2' }] },
        { role: 'user', parts: [{ text: 'preserved msg' }] },
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: 'massive_preserved',
                response: { content: massiveText },
              },
            },
          ],
        },
      ];

      vi.mocked(mockChat.getHistory).mockReturnValue(history);
      vi.mocked(mockChat.getLastPromptTokenCount).mockReturnValue(600000);
      vi.mocked(tokenLimit).mockReturnValue(1_000_000);

      const result = await service.compress(
        mockChat,
        mockPromptId,
        true,
        mockModel,
        mockConfig,
        false,
      );

      expect(result.info.compressionStatus).toBe(CompressionStatus.COMPRESSED);

      // 1. Verify that the summary was generated from the ORIGINAL high-fidelity history
      const generateContentCall = vi.mocked(
        mockConfig.getBaseLlmClient().generateContent,
      ).mock.calls[0][0];
      const historySentToSummarizer = generateContentCall.contents;

      const summarizerGrepResponse =
        historySentToSummarizer[0].parts![0].functionResponse;
      // Should be original content because total tokens < 1M
      expect(summarizerGrepResponse?.response).toEqual({
        content: massiveText,
      });

      // 2. Verify that the PRESERVED history (the active window) IS truncated
      const keptHistory = result.newHistory!.slice(2); // Skip summary + ack
      const preservedToolTurn = keptHistory.find((h) =>
        h.parts?.some((p) => p.functionResponse?.name === 'massive_preserved'),
      );
      const preservedPart = preservedToolTurn!.parts![0].functionResponse;
      expect(preservedPart?.response?.['output']).toContain(
        'Output too large.',
      );
    });

    it('should fall back to truncated history for summarization when original is massive (>1M tokens)', async () => {
      // 5,000,000 chars is ~1.25M tokens, exceeding the 1M limit.
      const superMassiveText = 'a'.repeat(5000000);
      const history: Content[] = [
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: 'grep',
                response: { content: superMassiveText },
              },
            },
          ],
        },
        { role: 'user', parts: [{ text: 'msg 2' }] },
        { role: 'model', parts: [{ text: 'resp 2' }] },
      ];

      vi.mocked(mockChat.getHistory).mockReturnValue(history);
      vi.mocked(tokenLimit).mockReturnValue(1_000_000);

      const result = await service.compress(
        mockChat,
        mockPromptId,
        true,
        mockModel,
        mockConfig,
        false,
      );

      expect(result.info.compressionStatus).toBe(CompressionStatus.COMPRESSED);

      // Verify that the summary was generated from the TRUNCATED history
      const generateContentCall = vi.mocked(
        mockConfig.getBaseLlmClient().generateContent,
      ).mock.calls[0][0];
      const historySentToSummarizer = generateContentCall.contents;

      const summarizerGrepResponse =
        historySentToSummarizer[0].parts![0].functionResponse;
      // Should be truncated because original > 1M tokens
      expect(summarizerGrepResponse?.response?.['output']).toContain(
        'Output too large.',
      );
    });
  });

  describe('collapseOlderFunctionResponses', () => {
    const createRecentToolTurns = (
      count = RECENT_TURNS_PROTECTED,
    ): Content[] => {
      const turns: Content[] = [];
      for (let i = 1; i <= count; i++) {
        turns.push(
          {
            role: 'model',
            parts: [{ text: `Intermediate model response ${i}` }],
          },
          {
            role: 'user',
            parts: [
              {
                functionResponse: {
                  name: 'shell',
                  response: { output: `Recent tool response ${i}` },
                },
              },
            ],
          },
        );
      }
      return turns;
    };

    it('exempts ask_user answers from collapsing while older shell output collapses', () => {
      const askUserPayload = JSON.stringify({
        answers: { '0': 'PostgreSQL' },
        questions: ['Which database?'],
        padding: 'x'.repeat(5000),
      });
      const history: Content[] = [
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: 'ask_user',
                response: { output: askUserPayload },
              },
            },
          ],
        },
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: 'shell',
                response: { output: 'y'.repeat(5000) },
              },
            },
          ],
        },
        ...createRecentToolTurns(3),
      ];

      const collapsed = collapseOlderFunctionResponses(history);
      const askOut = collapsed[0].parts?.[0]?.functionResponse?.response as {
        output: string;
      };
      const shellOut = collapsed[1].parts?.[0]?.functionResponse?.response as {
        output: string;
      };
      expect(askOut.output).toBe(askUserPayload);
      expect(askOut.output).toContain('PostgreSQL');
      expect(shellOut.output).toContain(
        '[Tool output collapsed from previous turn:',
      );
    });

    it('truncates older responses on valid grapheme boundaries with multi-byte characters and emojis', () => {
      // 🔥 is a 4-byte emoji (\uD83D\uDD25)
      // Romanian diacritics: ă (2 bytes), î (2 bytes), ș (2 bytes), ț (2 bytes), â (2 bytes)
      const diacritics = 'ăîșțâ';
      const emojis = '🔥'.repeat(300);
      const multiBytePayload = `${diacritics} ${emojis} `.repeat(10); // > 12 KB

      const history: Content[] = [
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: 'shell',
                response: { output: multiBytePayload },
              },
            },
          ],
        },
        ...createRecentToolTurns(3),
      ];

      const collapsedHistory = collapseOlderFunctionResponses(history);
      const oldResponse = collapsedHistory[0].parts?.[0]?.functionResponse
        ?.response as {
        output: string;
      };
      expect(oldResponse).toBeDefined();
      expect(oldResponse.output).toContain(
        '[Tool output collapsed from previous turn:',
      );

      // Extract the preview portion before the collapse indicator
      const preview = oldResponse.output.split(
        '\n... [Tool output collapsed',
      )[0];

      // Assert preview does not contain replacement character (\uFFFD)
      expect(preview.includes('\uFFFD')).toBe(false);

      // Assert preview contains no corrupt/unpaired surrogate halves (\uD800–\uDFFF)
      const hasLoneSurrogates =
        /(?:[^\uD800-\uDBFF]|^)[\uDC00-\uDFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(
          preview,
        );
      expect(hasLoneSurrogates).toBe(false);

      // Assert preview is valid UTF-8 roundtrip
      expect(Buffer.from(preview, 'utf8').toString('utf8')).toBe(preview);

      // Assert latest tool turn is preserved untouched
      const latestResponse = collapsedHistory[collapsedHistory.length - 1]
        .parts?.[0]?.functionResponse?.response as {
        output: string;
      };
      expect(latestResponse.output).toBe('Recent tool response 3');
    });

    it('supports custom segmenter and functions identically with reused default segmenter', () => {
      const customSegmenter = new Intl.Segmenter(undefined, {
        granularity: 'grapheme',
      });
      const history: Content[] = [
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: 'shell',
                response: { output: 'ABC '.repeat(2000) },
              },
            },
          ],
        },
        ...createRecentToolTurns(3),
      ];

      const resWithCustom = collapseOlderFunctionResponses(
        history,
        2048,
        customSegmenter,
      );
      const resWithDefault = collapseOlderFunctionResponses(history, 2048);

      expect(resWithCustom[0].parts?.[0]?.functionResponse?.response).toEqual(
        resWithDefault[0].parts?.[0]?.functionResponse?.response,
      );
    });

    it('preserves primitive string response type when collapsing older responses', () => {
      const longString = 'output line '.repeat(1000);
      const history: Content[] = [
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: 'rawTool',
                response: longString as unknown as Record<string, unknown>,
              },
            },
          ],
        },
        ...createRecentToolTurns(3),
      ];

      const collapsed = collapseOlderFunctionResponses(history, 512);
      const resp = collapsed[0].parts?.[0]?.functionResponse?.response;
      expect(typeof resp).toBe('string');
      expect(
        (resp as unknown as string).includes(
          '[Tool output collapsed from previous turn:',
        ),
      ).toBe(true);
    });

    it('recursively collapses custom keys (stdout, stderr, logs, nested objects) in older responses while leaving latest turn intact', () => {
      const largeStdout = 'stdout line\n'.repeat(500);
      const largeStderr = 'stderr error\n'.repeat(500);
      const largeLog = 'log trace\n'.repeat(500);
      const largeNested = 'nested deep detail\n'.repeat(500);

      const history: Content[] = [
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: 'customTool',
                response: {
                  stdout: largeStdout,
                  stderr: largeStderr,
                  exitCode: 1,
                  logs: [largeLog, 'small log'],
                  meta: {
                    details: {
                      deepMessage: largeNested,
                      timestamp: 123456789,
                    },
                  },
                },
              },
            },
          ],
        },
        { role: 'model', parts: [{ text: 'acknowledged' }] },
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: 'customTool',
                response: { output: 'recent 1' },
              },
            },
          ],
        },
        { role: 'model', parts: [{ text: 'acknowledged 2' }] },
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: 'customTool',
                response: { output: 'recent 2' },
              },
            },
          ],
        },
        { role: 'model', parts: [{ text: 'acknowledged 3' }] },
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: 'customTool',
                response: {
                  stdout: largeStdout,
                  meta: { deepMessage: largeNested },
                },
              },
            },
          ],
        },
      ];

      const collapsed = collapseOlderFunctionResponses(history, 512);

      // Verify older turn (index 0) was collapsed recursively
      const oldResp = collapsed[0].parts?.[0]?.functionResponse?.response as {
        stdout: string;
        stderr: string;
        exitCode: number;
        logs: string[];
        meta: {
          details: {
            deepMessage: string;
            timestamp: number;
          };
        };
      };

      expect(oldResp).toBeDefined();
      expect(oldResp.stdout).toContain(
        '[Tool output collapsed from previous turn:',
      );
      expect(oldResp.stderr).toContain(
        '[Tool output collapsed from previous turn:',
      );
      expect(oldResp.logs[0]).toContain(
        '[Tool output collapsed from previous turn:',
      );
      expect(oldResp.logs[1]).toBe('small log');
      expect(oldResp.exitCode).toBe(1);
      expect(oldResp.meta.details.deepMessage).toContain(
        '[Tool output collapsed from previous turn:',
      );
      expect(oldResp.meta.details.timestamp).toBe(123456789);

      // Verify latest turn (index 6) was preserved intact
      const latestResp = collapsed[6].parts?.[0]?.functionResponse
        ?.response as {
        stdout: string;
        meta: { deepMessage: string };
      };
      expect(latestResp.stdout).toBe(largeStdout);
      expect(latestResp.meta.deepMessage).toBe(largeNested);
    });

    it('preserves object references when no properties in older responses exceed maxBytesPerOldResponse', () => {
      const history: Content[] = [
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: 'customTool',
                response: {
                  stdout: 'short',
                  meta: { message: 'also short' },
                },
              },
            },
          ],
        },
        ...createRecentToolTurns(3),
      ];

      const collapsed = collapseOlderFunctionResponses(history, 2048);
      expect(collapsed).toBe(history);
      expect(collapsed[0]).toBe(history[0]);
    });

    it('preserves all tool responses intact when total tool turns <= RECENT_TURNS_PROTECTED (3)', () => {
      const largePayload = 'lots of tool output data '.repeat(200); // ~5 KB
      // 3 tool turns
      const history: Content[] = [
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: 'shell',
                response: { output: largePayload },
              },
            },
          ],
        },
        { role: 'model', parts: [{ text: 'step 1 done' }] },
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: 'shell',
                response: { output: largePayload },
              },
            },
          ],
        },
        { role: 'model', parts: [{ text: 'step 2 done' }] },
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: 'shell',
                response: { output: largePayload },
              },
            },
          ],
        },
      ];

      const result = collapseOlderFunctionResponses(history);
      // All 3 turns should remain completely unmodified
      expect(result).toBe(history);
      expect(
        (result[0].parts![0].functionResponse!.response as { output: string })
          .output,
      ).toBe(largePayload);
      expect(
        (result[2].parts![0].functionResponse!.response as { output: string })
          .output,
      ).toBe(largePayload);
      expect(
        (result[4].parts![0].functionResponse!.response as { output: string })
          .output,
      ).toBe(largePayload);
    });

    it('exempts retrieval tools (read_file, read_many_files, grep, glob) from collapsing even in older turns', () => {
      const largeFileContent = 'const x = 1;\n'.repeat(500); // ~6.5 KB
      const history: Content[] = [
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: 'read_file',
                response: { content: largeFileContent },
              },
            },
          ],
        },
        { role: 'model', parts: [{ text: 'read file A' }] },
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: 'grep',
                response: { output: largeFileContent },
              },
            },
          ],
        },
        ...createRecentToolTurns(3),
      ];

      const collapsed = collapseOlderFunctionResponses(history);
      // read_file and grep in older turns are exempt from collapse
      const readFileResp = collapsed[0].parts![0].functionResponse
        ?.response as { content: string };
      expect(readFileResp.content).toBe(largeFileContent);

      const grepResp = collapsed[2].parts![0].functionResponse?.response as {
        output: string;
      };
      expect(grepResp.output).toBe(largeFileContent);
    });

    it('preserves multi-turn context retention across file reading workflows', () => {
      // Turn 1: read_file('fileA.ts') 15 KB
      const fileA = 'export const A = "value";\n'.repeat(600); // ~15 KB
      // Turn 2: read_file('fileB.ts') 15 KB
      const fileB = 'export const B = "value";\n'.repeat(600); // ~15 KB

      const history: Content[] = [
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: 'read_file',
                response: { content: fileA },
              },
            },
          ],
        },
        { role: 'model', parts: [{ text: 'Inspected fileA.ts' }] },
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: 'read_file',
                response: { content: fileB },
              },
            },
          ],
        },
        { role: 'model', parts: [{ text: 'Inspected fileB.ts' }] },
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: 'shell',
                response: { output: 'build succeeded' },
              },
            },
          ],
        },
      ];

      // Even when collapsed is called, both read_file turns are retained at full fidelity
      const collapsed = collapseOlderFunctionResponses(history);
      const turn1Content = (
        collapsed[0].parts![0].functionResponse!.response as {
          content: string;
        }
      ).content;
      const turn2Content = (
        collapsed[2].parts![0].functionResponse!.response as {
          content: string;
        }
      ).content;

      expect(turn1Content).toBe(fileA);
      expect(turn2Content).toBe(fileB);
      expect(turn1Content).not.toContain('[Tool output collapsed');
      expect(turn2Content).not.toContain('[Tool output collapsed');
    });
  });

  describe('proactive compaction lifecycle (#171)', () => {
    const validSnapshot = `<state_snapshot>
<overall_goal>Keep the engineering task moving without losing source facts.</overall_goal>
<active_constraints>Respect explicit user requirements.</active_constraints>
<key_knowledge>Preserve paths, identifiers, and verified tool output.</key_knowledge>
<artifact_trail>Record changes and their reasons.</artifact_trail>
<file_system_state>Keep the current workspace state.</file_system_state>
<recent_actions>Summarize observed actions.</recent_actions>
<task_state>Keep unfinished work visible.</task_state>
</state_snapshot>`;

    const snapshotResponse = () =>
      ({
        candidates: [{ content: { parts: [{ text: validSnapshot }] } }],
      }) as unknown as GenerateContentResponse;

    const makePreparation = (
      overrides: Partial<CompactionPreparation> = {},
    ): CompactionPreparation => ({
      sessionId: 'test-session',
      model: mockModel,
      summary: validSnapshot,
      splitPoint: 1,
      sourceFingerprint: computeHistoryFingerprint([
        { role: 'user', parts: [{ text: 'first' }] },
      ]),
      capturedHistoryFingerprint: 'captured',
      tokensBefore: 450_000,
      createdAt: Date.now(),
      ...overrides,
    });

    const makeLargeHistory = (): Content[] => [
      { role: 'user', parts: [{ text: 'user turn 1 '.repeat(40) }] },
      { role: 'model', parts: [{ text: 'model turn 1 '.repeat(40) }] },
      { role: 'user', parts: [{ text: 'user turn 2 '.repeat(40) }] },
      { role: 'model', parts: [{ text: 'model turn 2 '.repeat(40) }] },
      { role: 'user', parts: [{ text: 'user turn 3 '.repeat(40) }] },
      { role: 'model', parts: [{ text: 'model turn 3 '.repeat(40) }] },
      { role: 'user', parts: [{ text: 'user turn 4 '.repeat(40) }] },
      { role: 'model', parts: [{ text: 'model turn 4 '.repeat(40) }] },
      { role: 'user', parts: [{ text: 'user turn 5 '.repeat(40) }] },
      { role: 'model', parts: [{ text: 'model turn 5 '.repeat(40) }] },
    ];

    it('triggers within the lead window before hard threshold', () => {
      expect(COMPACTION_PRECOMPUTE_LEAD_TOKENS).toBe(60_000);
      // With 1,000,000 limit and 0.5 threshold -> threshold is 500,000, lead trigger = 440,000
      expect(shouldPrecomputeCompression(400_000, 1_000_000, 0.5)).toBe(false);
      expect(shouldPrecomputeCompression(445_000, 1_000_000, 0.5)).toBe(true);
      expect(shouldPrecomputeCompression(0, 1_000_000, 0.5)).toBe(false);
    });

    it('deduplicates concurrent preparation and reports observable states', async () => {
      const precomputer = new CompactionPrecomputer();
      let resolvePreparation: (value: CompactionPreparation) => void = () => {};
      const deferred = new Promise<CompactionPreparation>((resolve) => {
        resolvePreparation = resolve;
      });
      const computeFn = vi.fn().mockReturnValue(deferred);

      const startedFirst = precomputer.maybePrecompute({
        key: 'turn-10',
        sessionId: 'test-session',
        tokenCount: 450_000,
        modelLimit: 1_000_000,
        compressionThreshold: 0.5,
        computeFn,
      });
      const startedDup = precomputer.maybePrecompute({
        key: 'turn-10',
        sessionId: 'test-session',
        tokenCount: 460_000,
        modelLimit: 1_000_000,
        compressionThreshold: 0.5,
        computeFn,
      });

      expect(startedFirst).toBe(true);
      expect(startedDup).toBe(false);
      expect(precomputer.getStatus('turn-10')?.state).toBe('scheduled');
      await Promise.resolve();
      expect(precomputer.getStatus('turn-10')?.state).toBe('running');

      resolvePreparation(makePreparation());
      const prepared = await precomputer.waitFor('turn-10');
      expect(prepared).toBeDefined();
      expect(computeFn).toHaveBeenCalledTimes(1);
      expect(precomputer.getStatus('turn-10')?.state).toBe('ready');

      const consumed = precomputer.takePrepared('turn-10', () => true);
      expect(consumed?.summary).toBe(validSnapshot);
      expect(precomputer.getStatus('turn-10')?.state).toBe('consumed');
      expect(precomputer.takePrepared('turn-10', () => true)).toBeUndefined();
    });

    it('marks not-eligible and failed states without preparing', async () => {
      const precomputer = new CompactionPrecomputer();
      const computeFn = vi.fn();

      const started = precomputer.maybePrecompute({
        key: 'low-usage',
        sessionId: 'test-session',
        tokenCount: 100,
        modelLimit: 1_000_000,
        compressionThreshold: 0.5,
        computeFn,
      });
      expect(started).toBe(false);
      expect(computeFn).not.toHaveBeenCalled();
      expect(precomputer.getStatus('low-usage')?.state).toBe('not-eligible');

      precomputer.maybePrecompute({
        key: 'fails',
        sessionId: 'test-session',
        tokenCount: 450_000,
        modelLimit: 1_000_000,
        compressionThreshold: 0.5,
        computeFn: vi.fn().mockRejectedValue(new Error('provider down')),
      });
      await precomputer.waitFor('fails');
      const status = precomputer.getStatus('fails');
      expect(status?.state).toBe('failed');
      expect(status?.reason).toContain('provider down');
    });

    it('cancels pending work and discards stale ready results', async () => {
      const precomputer = new CompactionPrecomputer();
      let capturedSignal: AbortSignal | undefined;
      precomputer.maybePrecompute({
        key: 'cancelled',
        sessionId: 'test-session',
        tokenCount: 450_000,
        modelLimit: 1_000_000,
        compressionThreshold: 0.5,
        computeFn: (signal) => {
          capturedSignal = signal;
          return new Promise(() => {});
        },
      });
      await Promise.resolve();
      precomputer.cancel('cancelled', 'session disposed');
      expect(capturedSignal?.aborted).toBe(true);
      expect(precomputer.getStatus('cancelled')?.state).toBe('cancelled');

      const stale = makePreparation();
      precomputer.maybePrecompute({
        key: 'stale',
        sessionId: 'test-session',
        tokenCount: 450_000,
        modelLimit: 1_000_000,
        compressionThreshold: 0.5,
        computeFn: vi.fn().mockResolvedValue(stale),
      });
      await precomputer.waitFor('stale');
      const result = precomputer.takePrepared('stale', () => false);
      expect(result).toBeUndefined();
      expect(precomputer.getStatus('stale')?.state).toBe('discarded');
    });

    it('validates prepared results by session, model, and source prefix', () => {
      const first: Content = { role: 'user', parts: [{ text: 'first' }] };
      const preparation = makePreparation({
        sourceFingerprint: computeHistoryFingerprint([first]),
      });

      // Appended messages after the captured source range are allowed.
      expect(
        isPreparedCompactionValid(preparation, 'test-session', mockModel, [
          first,
          { role: 'model', parts: [{ text: 'second' }] },
        ]),
      ).toBe(true);
      // Edited source prefix is rejected.
      expect(
        isPreparedCompactionValid(preparation, 'test-session', mockModel, [
          { role: 'user', parts: [{ text: 'edited' }] },
        ]),
      ).toBe(false);
      // Rewind past the captured range is rejected.
      expect(
        isPreparedCompactionValid(preparation, 'test-session', mockModel, []),
      ).toBe(false);
      // Different session or model is rejected.
      expect(
        isPreparedCompactionValid(preparation, 'other-session', mockModel, [
          first,
        ]),
      ).toBe(false);
      expect(
        isPreparedCompactionValid(preparation, 'test-session', 'other-model', [
          first,
        ]),
      ).toBe(false);
    });

    it('applies a prepared result without new model calls and preserves appended messages', async () => {
      const history = makeLargeHistory();
      vi.mocked(mockChat.getHistory).mockReturnValue(history);
      vi.mocked(mockChat.getLastPromptTokenCount).mockReturnValue(600_000);
      vi.mocked(mockConfig.getCompressionThreshold).mockResolvedValue(0.5);
      const generateContent = vi.fn().mockResolvedValue(snapshotResponse());
      vi.mocked(mockConfig.getBaseLlmClient).mockReturnValue({
        generateContent,
      } as unknown as BaseLlmClient);

      const prepared = await service.prepareCompaction(
        history,
        600_000,
        mockPromptId,
        mockModel,
        mockConfig,
      );
      expect(prepared).not.toBeNull();
      expect(prepared!.summary).toContain('<state_snapshot>');
      const callsAfterPrepare = generateContent.mock.calls.length;
      expect(callsAfterPrepare).toBeGreaterThan(0);

      const appended: Content = {
        role: 'user',
        parts: [{ text: 'message appended after capture' }],
      };
      const currentHistory = [...history, appended];
      vi.mocked(mockChat.getHistory).mockReturnValue(currentHistory);

      const result = await service.compress(
        mockChat,
        mockPromptId,
        false,
        mockModel,
        mockConfig,
        false,
        undefined,
        prepared!,
      );

      expect(result.info.compressionStatus).toBe(CompressionStatus.COMPRESSED);
      // No additional summary/verification calls were made at apply time.
      expect(generateContent.mock.calls.length).toBe(callsAfterPrepare);
      expect(result.newHistory).not.toBeNull();
      expect(
        result.newHistory!.some((c) =>
          c.parts?.some((p) => p.text === 'message appended after capture'),
        ),
      ).toBe(true);
    });

    it('falls back to synchronous compression when the prepared result is stale', async () => {
      const history = makeLargeHistory();
      vi.mocked(mockChat.getHistory).mockReturnValue(history);
      vi.mocked(mockChat.getLastPromptTokenCount).mockReturnValue(600_000);
      vi.mocked(mockConfig.getCompressionThreshold).mockResolvedValue(0.5);
      const generateContent = vi.fn().mockResolvedValue(snapshotResponse());
      vi.mocked(mockConfig.getBaseLlmClient).mockReturnValue({
        generateContent,
      } as unknown as BaseLlmClient);

      const prepared = await service.prepareCompaction(
        history,
        600_000,
        mockPromptId,
        mockModel,
        mockConfig,
      );
      const callsAfterPrepare = generateContent.mock.calls.length;

      // Mutate the source prefix after preparation.
      const editedHistory = history.map((c, index) =>
        index === 0 ? { ...c, parts: [{ text: 'edited first message' }] } : c,
      );
      vi.mocked(mockChat.getHistory).mockReturnValue(editedHistory);

      const result = await service.compress(
        mockChat,
        mockPromptId,
        false,
        mockModel,
        mockConfig,
        false,
        undefined,
        prepared!,
      );

      expect(result.info.compressionStatus).toBe(CompressionStatus.COMPRESSED);
      // Stale preparation was rejected and the synchronous path ran.
      expect(generateContent.mock.calls.length).toBeGreaterThan(
        callsAfterPrepare,
      );
    });

    it('coordinates scheduling, deduplication, and cancellation for a shared lifecycle', async () => {
      vi.mocked(mockConfig.getCompressionThreshold).mockResolvedValue(0.5);
      const history = makeLargeHistory();
      const preparation = makePreparation({
        sourceFingerprint: computeHistoryFingerprint(history.slice(0, 1)),
        capturedHistoryFingerprint: computeHistoryFingerprint(history),
      });
      const prepareSpy = vi
        .spyOn(service, 'prepareCompaction')
        .mockResolvedValue(preparation);
      const lifecycle = new ProactiveCompactionLifecycle(service);
      const chat = {
        getHistory: vi.fn().mockReturnValue(history),
        getLastPromptTokenCount: vi.fn().mockReturnValue(450_000),
      } as unknown as M31aChat;

      const request = {
        key: 'main:test-session',
        sessionId: 'test-session',
        chat,
        config: mockConfig,
        model: mockModel,
        promptId: mockPromptId,
        tokenCount: 450_000,
        modelLimit: 1_000_000,
        compressionThreshold: 0.5,
      };

      expect(lifecycle.schedule(request)).toBe(true);
      expect(lifecycle.schedule(request)).toBe(false);
      await vi.waitFor(() => {
        expect(lifecycle.getStatus(request.key)?.state).toBe('ready');
      });
      expect(lifecycle.getStatus(request.key)?.state).toBe('ready');
      expect(prepareSpy).toHaveBeenCalledTimes(1);

      const prepared = lifecycle.takePrepared({
        key: request.key,
        sessionId: 'test-session',
        model: mockModel,
        chat,
      });
      expect(prepared).toBeDefined();
      expect(lifecycle.getStatus(request.key)?.state).toBe('consumed');

      lifecycle.clear();
      expect(lifecycle.getStatus(request.key)).toBeUndefined();
    });
  });
});
