import { describe, it, expect, vi, beforeEach } from 'vitest';
import { enforcePolicy } from './policy-enforcer.js';
import type { Config } from '../../config/config.js';
import type { ContentGenerator } from '../../core/contentGenerator.js';
import { SafetyCheckDecision } from '../protocol.js';
import type { FunctionCall } from '@m31a/genai';
import { LlmRole } from '../../telemetry/index.js';

describe('policy_enforcer', () => {
  let mockConfig: Config;
  let mockContentGenerator: ContentGenerator;

  beforeEach(() => {
    vi.clearAllMocks();
    mockContentGenerator = {
      generateContent: vi.fn(),
    } as unknown as ContentGenerator;

    mockConfig = {
      getContentGenerator: vi.fn().mockReturnValue(mockContentGenerator),
    } as unknown as Config;
  });

  it('should return ALLOW when content generator returns ALLOW', async () => {
    mockContentGenerator.generateContent = vi.fn().mockResolvedValue({
      candidates: [
        {
          content: {
            parts: [
              { text: JSON.stringify({ decision: 'allow', reason: 'Safe' }) },
            ],
          },
        },
      ],
    });

    const toolCall: FunctionCall = { name: 'testTool', args: {} };
    const policy = {
      testTool: {
        permissions: SafetyCheckDecision.ALLOW,
        constraints: 'None',
        rationale: 'Test',
      },
    };
    const result = await enforcePolicy(policy, toolCall, mockConfig);

    expect(mockConfig.getContentGenerator).toHaveBeenCalled();
    expect(mockContentGenerator.generateContent).toHaveBeenCalledWith(
      expect.objectContaining({
        model: expect.any(String),
        config: expect.objectContaining({
          responseMimeType: 'application/json',
          responseSchema: expect.any(Object),
        }),
        contents: expect.arrayContaining([
          expect.objectContaining({
            role: 'user',
            parts: expect.arrayContaining([
              expect.objectContaining({
                text: expect.stringContaining('Security Policy:'),
              }),
            ]),
          }),
        ]),
      }),
      'conseca-policy-enforcement',
      LlmRole.SUBAGENT,
    );
    expect(result.decision).toBe(SafetyCheckDecision.ALLOW);
  });

  it('should handle missing content generator gracefully (error case)', async () => {
    vi.mocked(mockConfig.getContentGenerator).mockReturnValue(
      undefined as unknown as ContentGenerator,
    );

    const toolCall: FunctionCall = { name: 'testTool', args: {} };
    const policy = {
      testTool: {
        permissions: SafetyCheckDecision.ALLOW,
        constraints: 'None',
        rationale: 'Test',
      },
    };
    const result = await enforcePolicy(policy, toolCall, mockConfig);

    expect(result.decision).toBe(SafetyCheckDecision.ASK_USER);
  });

  it('should ASK_USER if tool name is missing', async () => {
    const toolCall = { args: {} } as FunctionCall;
    const policy = {};
    const result = await enforcePolicy(policy, toolCall, mockConfig);

    expect(result.decision).toBe(SafetyCheckDecision.ASK_USER);
    expect(result.reason).toBe('Tool name is missing');
  });

  it('should fail safely when policy has no entry for the tool', async () => {
    const toolCall: FunctionCall = { name: 'unknownTool', args: {} };
    const policy = {}; // Empty policy
    const result = await enforcePolicy(policy, toolCall, mockConfig);

    expect(result.decision).toBe(SafetyCheckDecision.ASK_USER);
    expect(mockContentGenerator.generateContent).not.toHaveBeenCalled();
  });

  it('should fail safely for malformed JSON response from LLM', async () => {
    mockContentGenerator.generateContent = vi.fn().mockResolvedValue({
      candidates: [
        {
          content: {
            parts: [{ text: 'This is not JSON' }],
          },
        },
      ],
    });

    const toolCall: FunctionCall = { name: 'testTool', args: {} };
    const policy = {
      testTool: {
        permissions: SafetyCheckDecision.ALLOW,
        constraints: 'None',
        rationale: 'Test',
      },
    };
    const result = await enforcePolicy(policy, toolCall, mockConfig);

    expect(result.decision).toBe(SafetyCheckDecision.ASK_USER);
    expect(result.reason).toContain('JSON Parse Error');
  });

  it('should honor an explicit Conseca DENY without invoking the enforcer model', async () => {
    const toolCall: FunctionCall = { name: 'testTool', args: {} };
    const policy = {
      testTool: {
        permissions: SafetyCheckDecision.DENY,
        constraints: 'Forbidden',
        rationale: 'Explicit denial',
      },
    };
    const result = await enforcePolicy(policy, toolCall, mockConfig);
    expect(result.decision).toBe(SafetyCheckDecision.DENY);
    expect(mockContentGenerator.generateContent).not.toHaveBeenCalled();
  });

  it('should honor an explicit Conseca ASK_USER without invoking the enforcer model', async () => {
    const toolCall: FunctionCall = { name: 'testTool', args: {} };
    const policy = {
      testTool: {
        permissions: SafetyCheckDecision.ASK_USER,
        constraints: 'Confirmation required',
        rationale: 'Explicit confirmation',
      },
    };
    const result = await enforcePolicy(policy, toolCall, mockConfig);
    expect(result.decision).toBe(SafetyCheckDecision.ASK_USER);
    expect(mockContentGenerator.generateContent).not.toHaveBeenCalled();
  });
});
