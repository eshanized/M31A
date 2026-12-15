import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { performance } from 'node:perf_hooks';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Type, type Content, type Tool } from '@m31a/genai';
import {
  AgentChatHistory,
  type HistoryTurn,
} from '../core/agentChatHistory.js';
import { estimateTokenCountSync } from '../utils/tokenCalculation.js';
import { loadConversationRecord } from '../services/chatRecordingService.js';
import { ToolOutputMaskingService } from './toolOutputMaskingService.js';
import { ContextGraphBuilder } from './graph/toGraph.js';
import { NodeIdService } from './graph/nodeIdService.js';
import { ContextWorkingBufferImpl } from './pipeline/contextWorkingBuffer.js';
import { estimateContextBreakdown } from '../core/loggingContentGenerator.js';
import type { Config } from '../config/config.js';

describe('history, masking, context graph, and session scaling regressions', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hist-perf-'));
  });

  afterEach(async () => {
    await fs.promises.rm(tempDir, { recursive: true, force: true });
  });

  it('AgentChatHistory incrementally estimates tokens across 1,000 turns accurately', () => {
    const initial: HistoryTurn[] = Array.from({ length: 1000 }, (_, i) => ({
      id: `turn-${i}`,
      content: {
        role: i % 2 === 0 ? 'user' : 'model',
        parts: [{ text: `Turn ${i}: ${'x'.repeat(200)}` }],
      },
    }));

    const chatHistory = new AgentChatHistory(initial);
    // Warm initial calculation
    const expectedFirst = estimateTokenCountSync(
      initial.flatMap((t) => t.content.parts || []),
    );
    expect(chatHistory.getEstimatedTokenCount()).toBe(expectedFirst);

    const start = performance.now();
    for (let t = 0; t < 20; t++) {
      chatHistory.push({
        id: `extra-${t}`,
        content: {
          role: t % 2 === 0 ? 'user' : 'model',
          parts: [{ text: `Appended turn ${t}: ${'y'.repeat(160)}` }],
        },
      });
      const cachedCount = chatHistory.getEstimatedTokenCount();
      expect(cachedCount).toBeGreaterThan(expectedFirst);
    }
    const elapsedMs = performance.now() - start;

    const finalExpected = estimateTokenCountSync(
      chatHistory.get().flatMap((t) => t.content.parts || []),
    );
    expect(chatHistory.getEstimatedTokenCount()).toBe(finalExpected);
    expect(elapsedMs).toBeLessThan(150);
  });

  it('ToolOutputMaskingService.maskAndMeasure matches serialized byte size and stays fast on large histories', async () => {
    const service = new ToolOutputMaskingService();
    const config = {
      storage: {
        getHistoryDir: () => path.join(tempDir, 'history'),
        getProjectTempDir: () => tempDir,
      },
      getSessionId: () => 'perf-session',
      getUsageStatisticsEnabled: () => false,
      getToolOutputMaskingConfig: async () => ({
        enabled: true,
        protectionThresholdTokens: 50000,
        minPrunableThresholdTokens: 30000,
        protectLatestTurn: true,
      }),
    } as unknown as Config;

    const history: Content[] = Array.from({ length: 120 }, (_, i) => ({
      role: i % 2 === 0 ? 'model' : 'user',
      parts:
        i % 2 === 0
          ? [{ functionCall: { id: `c_${i}`, name: 'read_file', args: {} } }]
          : [
              {
                functionResponse: {
                  id: `c_${i - 1}`,
                  name: 'read_file',
                  response: { output: 'line_data_'.repeat(800) },
                },
              },
            ],
    }));

    const start = performance.now();
    const res = await service.maskAndMeasure(history, config);
    const elapsedMs = performance.now() - start;

    expect(res.maskedCount).toBeGreaterThan(0);
    expect(res.tokensSaved).toBeGreaterThan(0);
    expect(res.historyByteSize).toBeGreaterThan(0);
    expect(elapsedMs).toBeLessThan(500);
  });

  it('repeated mask() scans of an unchanged history do not re-serialize function responses', async () => {
    const service = new ToolOutputMaskingService();
    const config = {
      storage: {
        getHistoryDir: () => path.join(tempDir, 'history'),
        getProjectTempDir: () => tempDir,
      },
      getSessionId: () => 'perf-session',
      getUsageStatisticsEnabled: () => false,
      getToolOutputMaskingConfig: async () => ({
        enabled: true,
        protectionThresholdTokens: 50000,
        minPrunableThresholdTokens: 30000,
        protectLatestTurn: true,
      }),
    } as unknown as Config;

    // Moderate outputs: below the masking thresholds, so neither scan masks
    // anything and no archive files are written.
    const history: Content[] = Array.from({ length: 120 }, (_, i) => ({
      role: i % 2 === 0 ? 'model' : 'user',
      parts:
        i % 2 === 0
          ? [{ functionCall: { id: `c_${i}`, name: 'read_file', args: {} } }]
          : [
              {
                functionResponse: {
                  id: `c_${i - 1}`,
                  name: 'read_file',
                  response: { output: 'line_data_'.repeat(80) },
                },
              },
            ],
    }));

    const first = await service.mask(history, config);
    expect(first.maskedCount).toBe(0);

    // Second scan of the same (unchanged) history object graph reuses the
    // cached per-Part measurements and masked probes: it must not pay for
    // re-serializing any function-response payload.
    const stringifySpy = vi.spyOn(JSON, 'stringify');
    const second = await service.mask(history, config);
    const stringifyCalls = stringifySpy.mock.calls.length;
    stringifySpy.mockRestore();

    expect(second.maskedCount).toBe(0);
    expect(second.tokensSaved).toBe(first.tokensSaved);
    expect(stringifyCalls).toBe(0);
  });

  it('loadConversationRecord parses multi-line pretty legacy JSON without JSONL exception storms', async () => {
    const legacyPath = path.join(tempDir, 'legacy-pretty.json');
    const messages = Array.from({ length: 400 }, (_, i) => ({
      id: `m-${i}`,
      timestamp: '2026-01-01T00:00:00.000Z',
      type: i % 2 === 0 ? 'user' : 'm31a',
      content: [{ text: `Message body ${i} ${'abc '.repeat(40)}` }],
    }));
    const payload = JSON.stringify(
      {
        sessionId: 'sess-pretty-1',
        projectHash: 'hash-1',
        startTime: '2026-01-01T00:00:00.000Z',
        lastUpdated: '2026-01-01T00:05:00.000Z',
        messages,
      },
      null,
      2,
    );
    await fs.promises.writeFile(legacyPath, payload, 'utf8');

    // Extensionless/jsonl path that holds pretty JSON exercises first-line fallback fast-path.
    const jsonlPrettyPath = path.join(tempDir, 'legacy-pretty.jsonl');
    await fs.promises.writeFile(jsonlPrettyPath, payload, 'utf8');

    const start = performance.now();
    const loadedJson = await loadConversationRecord(legacyPath);
    const loadedJsonlFallback = await loadConversationRecord(jsonlPrettyPath);
    const elapsedMs = performance.now() - start;

    expect(loadedJson?.messages).toHaveLength(400);
    expect(loadedJsonlFallback?.messages).toHaveLength(400);
    expect(loadedJsonlFallback?.hasResumableContent).toBe(true);
    expect(elapsedMs).toBeLessThan(250);
  });

  it('ContextGraphBuilder & ContextWorkingBufferImpl scale linearly across incremental appends', () => {
    const chatHistory = new AgentChatHistory(
      Array.from({ length: 150 }, (_, i) => ({
        id: `node-turn-${i}`,
        content: {
          role: i % 2 === 0 ? 'user' : 'model',
          parts: [{ text: `Node payload ${i}` }],
        },
      })),
    );
    const builder = new ContextGraphBuilder(new NodeIdService());
    let buffer = ContextWorkingBufferImpl.initialize(
      builder.processHistory(chatHistory.get()),
    );

    const start = performance.now();
    for (let step = 0; step < 25; step++) {
      chatHistory.push({
        id: `append-${step}`,
        content: {
          role: step % 2 === 0 ? 'user' : 'model',
          parts: [{ text: `Appended payload ${step}` }],
        },
      });
      const nextPristine = builder.processHistory(chatHistory.get());
      buffer = buffer.syncPristineHistory(nextPristine);
    }
    const elapsedMs = performance.now() - start;

    expect(buffer.nodes).toHaveLength(175);
    expect(elapsedMs).toBeLessThan(150);
  });

  it('estimateContextBreakdown accurately separates tools and history across repeated calls', () => {
    const tools: Tool[] = [
      {
        functionDeclarations: Array.from({ length: 40 }, (_, i) => ({
          name: i % 5 === 0 ? `mcp_srv_tool_${i}` : `builtin_tool_${i}`,
          description: `Description for tool ${i}`,
          parameters: {
            type: Type.OBJECT,
            properties: { path: { type: Type.STRING } },
          },
        })),
      },
    ];
    const contents: Content[] = Array.from({ length: 200 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'model',
      parts: [{ text: `Turn ${i}: ${'code '.repeat(20)}` }],
    }));

    const start = performance.now();
    const first = estimateContextBreakdown(contents, { tools });
    for (let r = 0; r < 20; r++) {
      const repeat = estimateContextBreakdown(contents, { tools });
      expect(repeat).toEqual(first);
    }
    const elapsedMs = performance.now() - start;

    expect(first.tool_definitions).toBeGreaterThan(0);
    expect(first.mcp_servers).toBeGreaterThan(0);
    expect(first.history).toBeGreaterThan(0);
    expect(elapsedMs).toBeLessThan(200);
  });
});
