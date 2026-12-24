import { describe, expect, it, vi } from 'vitest';
import { M31aClient } from './client.js';
import { M31aEventType } from './turn.js';
import { ApprovalMode } from '../policy/types.js';
import { makeFakeConfig } from '../test-utils/config.js';
import { wrapUserRequest } from '../prompts/user-request.js';
import {
  EDIT_TOOL_NAME,
  READ_FILE_TOOL_NAME,
  SHELL_TOOL_NAME,
} from '../tools/tool-names.js';
import type { ContentGenerator } from './contentGenerator.js';
import type { GenerateContentResponse } from '@m31a/genai';

function makeResponse(
  parts: Array<{
    text?: string;
    functionCall?: { id: string; name: string; args: Record<string, unknown> };
  }>,
  finishReason = 'STOP',
): GenerateContentResponse {
  return {
    candidates: [
      {
        content: { role: 'model', parts },
        finishReason,
      },
    ],
    functionCalls: parts
      .filter((p) => p.functionCall)
      .map((p) => p.functionCall!),
    usageMetadata: {
      promptTokenCount: 100,
      candidatesTokenCount: 20,
      totalTokenCount: 120,
    },
  } as unknown as GenerateContentResponse;
}

describe('M31aClient structured task lifecycle integration', () => {
  it('reaches implementation -> verification after a >4000 char attached skill (Tests A & C)', async () => {
    const fakeGen = {
      generateContent: vi.fn(),
      generateContentStream: vi
        .fn()
        .mockResolvedValueOnce(
          (async function* () {
            yield makeResponse([
              {
                functionCall: {
                  id: 'read__1',
                  name: READ_FILE_TOOL_NAME,
                  args: { file_path: 'src/Header.tsx' },
                },
              },
            ]);
          })(),
        )
        .mockResolvedValueOnce(
          (async function* () {
            yield makeResponse([
              {
                functionCall: {
                  id: 'edit__1',
                  name: EDIT_TOOL_NAME,
                  args: { file_path: 'src/Header.tsx' },
                },
              },
            ]);
          })(),
        )
        .mockResolvedValueOnce(
          (async function* () {
            yield makeResponse([
              {
                functionCall: {
                  id: 'shell__1',
                  name: SHELL_TOOL_NAME,
                  args: { command: 'npm test' },
                },
              },
            ]);
          })(),
        )
        .mockResolvedValueOnce(
          (async function* () {
            yield makeResponse([{ text: 'Updated logo and verified tests.' }]);
          })(),
        ),
      countTokens: vi.fn().mockResolvedValue({ totalTokens: 50 }),
      embedContent: vi.fn(),
    } as unknown as ContentGenerator;

    const config = makeFakeConfig({
      approvalMode: ApprovalMode.DEFAULT,
    });
    vi.spyOn(config, 'getContentGenerator').mockReturnValue(fakeGen);
    vi.spyOn(config, 'getSkipNextSpeakerCheck').mockReturnValue(true);
    vi.spyOn(config, 'getAgentRegistry').mockReturnValue({
      getDefinition: vi.fn().mockReturnValue(undefined),
      getAllDefinitions: vi.fn().mockReturnValue([]),
    } as unknown as ReturnType<typeof config.getAgentRegistry>);
    vi.spyOn(config, 'getSkillManager').mockReturnValue({
      getSkills: vi.fn().mockReturnValue([]),
    } as unknown as ReturnType<typeof config.getSkillManager>);

    const mockToolRegistry = {
      getFunctionDeclarations: vi.fn().mockReturnValue([]),
      getAllToolNames: vi.fn().mockReturnValue([]),
      getAllTools: vi.fn().mockReturnValue([]),
      getTool: vi.fn().mockReturnValue(undefined),
      getToolCallingCapabilityForModel: vi.fn().mockReturnValue('supported'),
    };
    Object.defineProperty(config, 'toolRegistry', {
      value: mockToolRegistry,
      configurable: true,
    });
    const loopContext = Object.assign(Object.create(config), {
      config,
      toolRegistry: mockToolRegistry,
      promptRegistry: config.getPromptRegistry(),
      resourceRegistry: config.getResourceRegistry(),
      messageBus: config.getMessageBus(),
    });

    const client = new M31aClient(loopContext);
    await client.initialize();

    const longSkill = 'GRAVITAS_METHOD '.repeat(400); // > 6,000 chars
    const directive =
      'Update the website logo text in src/Header.tsx to match M31A.';
    const requestParts = [
      { text: '<system_note>Attached skill: gravitas</system_note>' },
      {
        text: `<activated_skill name="gravitas"><instructions>${longSkill}</instructions></activated_skill>`,
      },
      { text: wrapUserRequest(directive) },
    ];

    const controller = client.getTaskExecutionController();
    const signal = new AbortController().signal;

    // Turn 1: initial user request with long skill attached -> read_file call
    for await (const _event of client.sendMessageStream(
      requestParts,
      signal,
      'prompt-e2e-1',
    )) {
      // consume stream
    }
    const task = controller.getTask('prompt-e2e-1');
    expect(task).toBeDefined();
    expect(task!.intent).toBe('implementation');
    expect(task!.objective).toBe(directive);
    expect(task!.authorizedWriteScope).toBe('workspace');
    expect(task!.phase).toBe('research');
    expect(controller.hasActiveToolExecution()).toBe(true);

    // Turn 2: return read_file response -> edit call
    for await (const _event of client.sendMessageStream(
      [
        {
          functionResponse: {
            id: 'read_file__read__1',
            name: READ_FILE_TOOL_NAME,
            response: {
              output: 'export const Header = () => <header>Old</header>;',
            },
          },
        },
      ],
      signal,
      'prompt-e2e-1',
    )) {
      // consume stream
    }
    expect(task!.discoveredFiles).toContain('src/Header.tsx');

    // Turn 3: return edit response -> shell test call
    for await (const _event of client.sendMessageStream(
      [
        {
          functionResponse: {
            id: `${EDIT_TOOL_NAME}__edit__1`,
            name: EDIT_TOOL_NAME,
            response: { output: 'Successfully edited src/Header.tsx' },
          },
        },
      ],
      signal,
      'prompt-e2e-1',
    )) {
      // consume stream
    }
    expect(task!.phase).toBe('implementation');
    expect(task!.modifiedFiles).toContain('src/Header.tsx');

    // Turn 4: return shell test response -> final text
    const finalEvents: M31aEventType[] = [];
    for await (const event of client.sendMessageStream(
      [
        {
          functionResponse: {
            id: `${SHELL_TOOL_NAME}__shell__1`,
            name: SHELL_TOOL_NAME,
            response: { output: 'All tests passed' },
          },
        },
      ],
      signal,
      'prompt-e2e-1',
    )) {
      finalEvents.push(event.type);
    }
    expect(task!.phase).toBe('completed');
    expect(task!.verificationResults).toHaveLength(1);
    expect(task!.verificationResults[0].passed).toBe(true);
    expect(finalEvents).toContain(M31aEventType.Content);

    client.dispose();
  });

  it('completes simple answer tasks cleanly on final response (Test K)', async () => {
    const fakeGen = {
      generateContent: vi.fn(),
      generateContentStream: vi.fn().mockResolvedValueOnce(
        (async function* () {
          yield makeResponse([{ text: 'Routing selects the active model.' }]);
        })(),
      ),
      countTokens: vi.fn().mockResolvedValue({ totalTokens: 20 }),
      embedContent: vi.fn(),
    } as unknown as ContentGenerator;

    const config = makeFakeConfig({ approvalMode: ApprovalMode.DEFAULT });
    vi.spyOn(config, 'getContentGenerator').mockReturnValue(fakeGen);
    vi.spyOn(config, 'getSkipNextSpeakerCheck').mockReturnValue(true);
    vi.spyOn(config, 'getAgentRegistry').mockReturnValue({
      getDefinition: vi.fn().mockReturnValue(undefined),
      getAllDefinitions: vi.fn().mockReturnValue([]),
    } as unknown as ReturnType<typeof config.getAgentRegistry>);
    vi.spyOn(config, 'getSkillManager').mockReturnValue({
      getSkills: vi.fn().mockReturnValue([]),
    } as unknown as ReturnType<typeof config.getSkillManager>);
    const mockToolRegistry = {
      getFunctionDeclarations: vi.fn().mockReturnValue([]),
      getAllToolNames: vi.fn().mockReturnValue([]),
      getAllTools: vi.fn().mockReturnValue([]),
      getTool: vi.fn().mockReturnValue(undefined),
      getToolCallingCapabilityForModel: vi.fn().mockReturnValue('supported'),
    };
    Object.defineProperty(config, 'toolRegistry', {
      value: mockToolRegistry,
      configurable: true,
    });
    const loopContext = Object.assign(Object.create(config), {
      config,
      toolRegistry: mockToolRegistry,
      promptRegistry: config.getPromptRegistry(),
      resourceRegistry: config.getResourceRegistry(),
      messageBus: config.getMessageBus(),
    });

    const client = new M31aClient(loopContext);
    await client.initialize();
    for await (const _e of client.sendMessageStream(
      'Explain how model routing works',
      new AbortController().signal,
      'prompt-ans-1',
    )) {
      // consume stream
    }
    const task = client.getTaskExecutionController().getTask('prompt-ans-1');
    expect(task?.intent).toBe('answer');
    expect(task?.authorizedWriteScope).toBe('none');
    expect(task?.phase).toBe('completed');
    client.dispose();
  });
});
