import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AgentTool } from './agent-tool.js';
import { MAX_SUBAGENT_DEPTH } from '../config/agent-loop-context.js';
import { makeFakeConfig } from '../test-utils/config.js';
import { createMockMessageBus } from '../test-utils/mock-message-bus.js';
import type { Config } from '../config/config.js';
import type { MessageBus } from '../confirmation-bus/message-bus.js';
import type { AgentLoopContext } from '../config/agent-loop-context.js';
import { LocalSubagentInvocation } from './local-invocation.js';
import { RemoteAgentInvocation } from './remote-invocation.js';
import { LocalSessionInvocation } from './local-session-invocation.js';
import { RemoteSessionInvocation } from './remote-session-invocation.js';
import { BrowserAgentInvocation } from './browser/browserAgentInvocation.js';
import { BROWSER_AGENT_NAME } from './browser/browserAgentDefinition.js';
import { AgentRegistry } from './registry.js';
import type { LocalAgentDefinition, RemoteAgentDefinition } from './types.js';
import { clarificationHandoffRegistry } from './clarification-handoff.js';
import { QuestionType } from '../confirmation-bus/types.js';

vi.mock('./local-invocation.js');
vi.mock('./remote-invocation.js');
vi.mock('./local-session-invocation.js');
vi.mock('./remote-session-invocation.js');
vi.mock('./browser/browserAgentInvocation.js');

describe('AgentTool', () => {
  let mockConfig: Config;
  let mockMessageBus: MessageBus;
  let tool: AgentTool;

  const testLocalDefinition: LocalAgentDefinition = {
    kind: 'local',
    name: 'TestLocalAgent',
    description: 'A local test agent.',
    inputConfig: {
      inputSchema: {
        type: 'object',
        properties: { objective: { type: 'string' } },
      },
    },
    modelConfig: { model: 'test', generateContentConfig: {} },
    runConfig: { maxTimeMinutes: 1 },
    promptConfig: { systemPrompt: 'test' },
  };

  const testRemoteDefinition: RemoteAgentDefinition = {
    kind: 'remote',
    name: 'TestRemoteAgent',
    description: 'A remote test agent.',
    inputConfig: {
      inputSchema: {
        type: 'object',
        properties: { query: { type: 'string' } },
      },
    },
    agentCardUrl: 'http://example.com/agent',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    clarificationHandoffRegistry.clear();
    mockConfig = makeFakeConfig();
    mockMessageBus = createMockMessageBus();
    tool = new AgentTool(mockConfig, mockMessageBus);

    // Mock AgentRegistry
    const registry = new AgentRegistry(mockConfig);
    vi.spyOn(mockConfig, 'getAgentRegistry').mockReturnValue(registry);

    vi.spyOn(registry, 'getDefinition').mockImplementation((name: string) => {
      if (name === 'TestLocalAgent') return testLocalDefinition;
      if (name === 'TestRemoteAgent') return testRemoteDefinition;
      if (name === BROWSER_AGENT_NAME) {
        return {
          kind: 'remote',
          name: BROWSER_AGENT_NAME,
          displayName: 'Browser Agent',
          description: 'Browser Agent Description',
          inputConfig: {
            inputSchema: {
              type: 'object',
              properties: { task: { type: 'string' } },
            },
          },
          agentCardUrl: 'http://example.com',
        };
      }
      return undefined;
    });
  });

  it('should map prompt to objective for local agent', async () => {
    const params = { agent_name: 'TestLocalAgent', prompt: 'Do something' };
    const invocation = tool['createInvocation'](params, mockMessageBus);

    // Trigger deferred instantiation
    await invocation.shouldConfirmExecute(new AbortController().signal);

    expect(LocalSubagentInvocation).toHaveBeenCalledWith(
      testLocalDefinition,
      mockConfig,
      { objective: 'Do something', delegationId: expect.any(String) },
      mockMessageBus,
    );
  });

  it('should map prompt to query for remote agent', async () => {
    const params = {
      agent_name: 'TestRemoteAgent',
      prompt: 'Search something',
    };
    const invocation = tool['createInvocation'](params, mockMessageBus);

    // Trigger deferred instantiation
    await invocation.shouldConfirmExecute(new AbortController().signal);

    expect(RemoteAgentInvocation).toHaveBeenCalledWith(
      testRemoteDefinition,
      mockConfig,
      { query: 'Search something', delegationId: expect.any(String) },
      mockMessageBus,
    );
  });

  it('should reject delegation beyond the global depth limit', () => {
    tool.setAgentLoopContext({
      ...({} as unknown as AgentLoopContext),
      config: mockConfig,
      subagentDepth: MAX_SUBAGENT_DEPTH,
    });

    expect(() =>
      tool['createInvocation'](
        { agent_name: 'TestLocalAgent', prompt: 'Nested task' },
        mockMessageBus,
      ),
    ).toThrow(
      `Maximum nested subagent depth (${MAX_SUBAGENT_DEPTH}) exceeded.`,
    );
  });

  it('should throw error for unknown subagent', () => {
    const params = { agent_name: 'UnknownAgent', prompt: 'Hello' };
    expect(() => {
      tool['createInvocation'](params, mockMessageBus);
    }).toThrow("Subagent 'UnknownAgent' not found.");
  });

  it('should map prompt to task and use BrowserAgentInvocation for browser agent', async () => {
    const params = { agent_name: BROWSER_AGENT_NAME, prompt: 'Open page' };
    const invocation = tool['createInvocation'](params, mockMessageBus);

    // Trigger deferred instantiation
    await invocation.shouldConfirmExecute(new AbortController().signal);

    expect(BrowserAgentInvocation).toHaveBeenCalledWith(
      mockConfig,
      { task: 'Open page', delegationId: expect.any(String) },
      mockMessageBus,
      'invoke_agent',
      'Invoke Browser Agent',
    );
  });

  describe('agentSessionSubagentEnabled feature flag', () => {
    it('should use LocalSessionInvocation when flag is enabled for local agent', async () => {
      vi.spyOn(mockConfig, 'isAgentSessionSubagentEnabled').mockReturnValue(
        true,
      );
      tool = new AgentTool(mockConfig, mockMessageBus);

      const params = {
        agent_name: 'TestLocalAgent',
        prompt: 'Do something',
      };
      const invocation = tool['createInvocation'](params, mockMessageBus);
      await invocation.shouldConfirmExecute(new AbortController().signal);

      expect(LocalSessionInvocation).toHaveBeenCalledWith(
        testLocalDefinition,
        mockConfig,
        { objective: 'Do something', delegationId: expect.any(String) },
        mockMessageBus,
        undefined,
      );
      expect(LocalSubagentInvocation).not.toHaveBeenCalled();
    });

    it('should use RemoteSessionInvocation when flag is enabled for remote agent', async () => {
      vi.spyOn(mockConfig, 'isAgentSessionSubagentEnabled').mockReturnValue(
        true,
      );
      tool = new AgentTool(mockConfig, mockMessageBus);

      const params = {
        agent_name: 'TestRemoteAgent',
        prompt: 'Search something',
      };
      const invocation = tool['createInvocation'](params, mockMessageBus);
      await invocation.shouldConfirmExecute(new AbortController().signal);

      expect(RemoteSessionInvocation).toHaveBeenCalledWith(
        testRemoteDefinition,
        mockConfig,
        { query: 'Search something', delegationId: expect.any(String) },
        mockMessageBus,
        undefined,
      );
      expect(RemoteAgentInvocation).not.toHaveBeenCalled();
    });

    it('should use legacy invocations when flag is disabled (default)', async () => {
      vi.spyOn(mockConfig, 'isAgentSessionSubagentEnabled').mockReturnValue(
        false,
      );
      tool = new AgentTool(mockConfig, mockMessageBus);

      const localParams = {
        agent_name: 'TestLocalAgent',
        prompt: 'Do something',
      };
      const localInv = tool['createInvocation'](localParams, mockMessageBus);
      await localInv.shouldConfirmExecute(new AbortController().signal);

      expect(LocalSubagentInvocation).toHaveBeenCalled();
      expect(LocalSessionInvocation).not.toHaveBeenCalled();

      vi.clearAllMocks();

      const remoteParams = {
        agent_name: 'TestRemoteAgent',
        prompt: 'Search',
      };
      const remoteInv = tool['createInvocation'](remoteParams, mockMessageBus);
      await remoteInv.shouldConfirmExecute(new AbortController().signal);

      expect(RemoteAgentInvocation).toHaveBeenCalled();
      expect(RemoteSessionInvocation).not.toHaveBeenCalled();
    });

    it('should thread onAgentEvent to session invocations', async () => {
      vi.spyOn(mockConfig, 'isAgentSessionSubagentEnabled').mockReturnValue(
        true,
      );
      const onEvent = vi.fn();
      tool = new AgentTool(mockConfig, mockMessageBus, onEvent);

      const params = {
        agent_name: 'TestLocalAgent',
        prompt: 'Do something',
      };
      const invocation = tool['createInvocation'](params, mockMessageBus);
      await invocation.shouldConfirmExecute(new AbortController().signal);

      expect(LocalSessionInvocation).toHaveBeenCalledWith(
        testLocalDefinition,
        mockConfig,
        { objective: 'Do something', delegationId: expect.any(String) },
        mockMessageBus,
        { onAgentEvent: onEvent },
      );
    });

    it('should always use BrowserAgentInvocation for browser agent regardless of flag', async () => {
      vi.spyOn(mockConfig, 'isAgentSessionSubagentEnabled').mockReturnValue(
        true,
      );
      tool = new AgentTool(mockConfig, mockMessageBus);

      const params = {
        agent_name: BROWSER_AGENT_NAME,
        prompt: 'Open page',
      };
      const invocation = tool['createInvocation'](params, mockMessageBus);
      await invocation.shouldConfirmExecute(new AbortController().signal);

      expect(BrowserAgentInvocation).toHaveBeenCalled();
      expect(LocalSessionInvocation).not.toHaveBeenCalled();
      expect(RemoteSessionInvocation).not.toHaveBeenCalled();
    });
  });

  it('registers a pending clarification and forwards a validated answer to the same delegation', async () => {
    const childExecute = vi
      .fn()
      .mockResolvedValueOnce({
        llmContent: [{ text: 'blocked' }],
        data: {
          clarificationRequest: {
            kind: 'clarification-request',
            questions: [
              {
                question: 'Which database?',
                header: 'Database',
                type: QuestionType.CHOICE,
                options: [
                  { label: 'PostgreSQL', description: 'Server-based' },
                  { label: 'SQLite', description: 'Embedded' },
                ],
              },
            ],
            whyItMatters: 'Storage differs.',
            blockedWork: 'Schema.',
            impact: 'high',
            reversible: false,
            blocksImplementation: true,
            status: 'pending',
          },
        },
      })
      .mockResolvedValueOnce({
        llmContent: [{ text: 'done' }],
        data: { completed: true },
      });
    vi.mocked(LocalSubagentInvocation).mockImplementation(
      () =>
        ({
          execute: childExecute,
          shouldConfirmExecute: vi.fn().mockResolvedValue(false),
        }) as never,
    );

    const first = tool['createInvocation'](
      {
        agent_name: 'TestLocalAgent',
        prompt: 'Original task: build the storage layer.',
      },
      mockMessageBus,
    );
    const blockedResult = await first.execute({
      abortSignal: new AbortController().signal,
      updateOutput: vi.fn(),
    });
    expect(blockedResult.data).toMatchObject({
      needsClarification: true,
      delegationId: expect.any(String),
      clarificationRequestId: expect.any(String),
    });
    const delegationId = blockedResult.data?.['delegationId'] as string;
    const requestId = blockedResult.data?.['clarificationRequestId'] as string;
    expect(clarificationHandoffRegistry.listPending()).toHaveLength(1);
    expect(clarificationHandoffRegistry.listPending()[0].agentName).toBe(
      'TestLocalAgent',
    );
    expect(JSON.stringify(blockedResult.llmContent)).toContain(
      'M31A_DELEGATION_CLARIFICATION',
    );

    // Wrong request identity must not deliver the answer anywhere.
    const wrong = tool['createInvocation'](
      {
        agent_name: 'TestLocalAgent',
        prompt: 'continue',
        delegation_id: delegationId,
        clarification_request_id: 'not-the-request',
        clarification_answer: 'PostgreSQL',
      },
      mockMessageBus,
    );
    await expect(
      wrong.execute({
        abortSignal: new AbortController().signal,
        updateOutput: vi.fn(),
      }),
    ).rejects.toThrow(/Unknown clarification request/);
    expect(clarificationHandoffRegistry.listPending()).toHaveLength(1);

    // Correct continuation rebuilds the original task with the answer.
    const cont = tool['createInvocation'](
      {
        agent_name: 'TestLocalAgent',
        prompt: 'continue',
        delegation_id: delegationId,
        clarification_request_id: requestId,
        clarification_answer: 'PostgreSQL',
      },
      mockMessageBus,
    );
    await cont.execute({
      abortSignal: new AbortController().signal,
      updateOutput: vi.fn(),
    });
    const secondArgs = vi.mocked(LocalSubagentInvocation).mock.calls.at(-1);
    const secondInputs = secondArgs?.[2] as Record<string, unknown>;
    expect(secondInputs['clarificationAnswer']).toBe('PostgreSQL');
    expect(secondInputs['objective']).toContain(
      'Original task: build the storage layer.',
    );
    expect(secondInputs['objective']).toContain('PostgreSQL');
    expect(clarificationHandoffRegistry.listPending()).toHaveLength(0);
  });

  it('refuses continuation params without the full identity triple', () => {
    expect(() =>
      tool['createInvocation'](
        {
          agent_name: 'TestLocalAgent',
          prompt: 'continue',
          clarification_answer: 'PostgreSQL',
        },
        mockMessageBus,
      ),
    ).toThrow(/delegation_id/);
    expect(() =>
      tool['createInvocation'](
        {
          agent_name: 'TestLocalAgent',
          prompt: 'continue',
          delegation_id: 'dlg-x',
        },
        mockMessageBus,
      ),
    ).toThrow(/cannot be resumed without a clarification answer/);
  });

  it('evaluates invoke_agent policy with original agent_name before delegating', async () => {
    const publishSpy = vi.spyOn(mockMessageBus, 'publish');
    const mockChildShouldConfirm = vi.fn().mockResolvedValue(false);
    vi.mocked(BrowserAgentInvocation).mockImplementationOnce(
      () =>
        ({
          shouldConfirmExecute: mockChildShouldConfirm,
        }) as unknown as BrowserAgentInvocation,
    );

    const subscribeSpy = vi
      .spyOn(mockMessageBus, 'subscribe')
      .mockImplementation((_type, handler) => {
        const timer = setTimeout(() => {
          handler({
            type: 'tool-confirmation-response' as never,
            correlationId:
              publishSpy.mock.calls.at(-1)?.[0] &&
              'correlationId' in publishSpy.mock.calls.at(-1)![0]
                ? (
                    publishSpy.mock.calls.at(-1)![0] as {
                      correlationId: string;
                    }
                  ).correlationId
                : '',
            confirmed: false,
            requiresUserConfirmation: true,
          } as never);
        }, 0);
        void timer;
        return () => {};
      });

    const invocation = tool['createInvocation'](
      { agent_name: BROWSER_AGENT_NAME, prompt: 'Open page' },
      mockMessageBus,
    );
    await invocation.shouldConfirmExecute(new AbortController().signal);

    expect(publishSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        toolCall: {
          name: 'invoke_agent',
          args: { agent_name: BROWSER_AGENT_NAME, prompt: 'Open page' },
        },
      }),
    );
    expect(mockChildShouldConfirm).toHaveBeenCalledWith(
      expect.any(AbortSignal),
      'ask_user',
    );
    subscribeSpy.mockRestore();
  });

  it('throws when invoke_agent policy denies delegation', async () => {
    const publishSpy = vi.spyOn(mockMessageBus, 'publish');
    const subscribeSpy = vi
      .spyOn(mockMessageBus, 'subscribe')
      .mockImplementation((_type, handler) => {
        queueMicrotask(() => {
          const req = publishSpy.mock.calls.at(-1)?.[0] as {
            correlationId: string;
          };
          handler({
            type: 'tool-confirmation-response' as never,
            correlationId: req.correlationId,
            confirmed: false,
            requiresUserConfirmation: false,
          } as never);
        });
        return () => {};
      });

    const invocation = tool['createInvocation'](
      { agent_name: BROWSER_AGENT_NAME, prompt: 'Open page' },
      mockMessageBus,
    );
    await expect(
      invocation.shouldConfirmExecute(new AbortController().signal),
    ).rejects.toThrow(/denied by policy/i);
    subscribeSpy.mockRestore();
  });
});
