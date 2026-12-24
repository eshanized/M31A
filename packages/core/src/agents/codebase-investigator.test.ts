import { describe, it, expect, vi, afterEach } from 'vitest';
import { CodebaseInvestigatorAgent } from './codebase-investigator.js';
import {
  GLOB_TOOL_NAME,
  GREP_TOOL_NAME,
  LS_TOOL_NAME,
  READ_FILE_TOOL_NAME,
} from '../tools/tool-names.js';
import { makeFakeConfig } from '../test-utils/config.js';

describe('CodebaseInvestigatorAgent', () => {
  const config = makeFakeConfig();

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const mockPlatform = (platform: string) => {
    vi.stubGlobal(
      'process',
      Object.create(process, {
        platform: {
          get: () => platform,
        },
      }),
    );
  };

  it('should have the correct agent definition', () => {
    const agent = CodebaseInvestigatorAgent(config);
    expect(agent.name).toBe('codebase_investigator');
    expect(agent.displayName).toBe('Codebase Investigator Agent');
    expect(agent.description).toBeDefined();
    const inputSchema =
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      agent.inputConfig.inputSchema as any;
    expect(inputSchema.properties['objective']).toBeDefined();
    expect(inputSchema.required).toContain('objective');
    expect(agent.outputConfig?.outputName).toBe('report');
    // Inherits the configured active model instead of a hardcoded default.
    expect(agent.modelConfig?.model).toBe(config.getModel());
    expect(agent.toolConfig?.tools).toEqual([
      LS_TOOL_NAME,
      READ_FILE_TOOL_NAME,
      GLOB_TOOL_NAME,
      GREP_TOOL_NAME,
    ]);
  });

  it('inherits the active model for non-NIM providers', () => {
    const groqConfig = makeFakeConfig({
      provider: 'groq',
      model: 'llama-3.3-70b-versatile',
    });
    const agent = CodebaseInvestigatorAgent(groqConfig);
    expect(agent.modelConfig?.model).toBe('llama-3.3-70b-versatile');
  });

  it('should process output to a formatted JSON string', () => {
    const agent = CodebaseInvestigatorAgent(config);
    const report = {
      SummaryOfFindings: 'summary',
      ExplorationTrace: ['trace'],
      RelevantLocations: [],
    };
    const processed = agent.processOutput?.(report);
    expect(processed).toBe(JSON.stringify(report, null, 2));
  });

  it('should include Windows-specific list command in system prompt when on Windows', () => {
    mockPlatform('win32');
    const agent = CodebaseInvestigatorAgent(config);
    expect(agent.promptConfig.systemPrompt).toContain(
      '`dir /s` (CMD) or `Get-ChildItem -Recurse` (PowerShell)',
    );
  });

  it('should include generic list command in system prompt when on non-Windows', () => {
    mockPlatform('linux');
    const agent = CodebaseInvestigatorAgent(config);
    expect(agent.promptConfig.systemPrompt).toContain('`ls -R`');
  });

  it('should not request private scratchpad or reasoning disclosure', () => {
    const agent = CodebaseInvestigatorAgent(config);
    const prompt = agent.promptConfig.systemPrompt ?? '';
    expect(prompt).not.toContain('<scratchpad>');
    expect(prompt).not.toContain('Thinking on Paper');
  });

  it('Test I: stays strictly read-only with bounded limits and unresolved-question output', () => {
    const agent = CodebaseInvestigatorAgent(config);
    expect(agent.toolConfig?.tools).toEqual([
      LS_TOOL_NAME,
      READ_FILE_TOOL_NAME,
      GLOB_TOOL_NAME,
      GREP_TOOL_NAME,
    ]);
    expect(agent.runConfig?.maxTurns).toBeLessThanOrEqual(20);
    expect(agent.runConfig?.maxTimeMinutes).toBeLessThanOrEqual(5);

    const schema = agent.outputConfig?.schema;
    expect(schema).toBeDefined();
    const parsed = schema!.parse({
      SummaryOfFindings: 'Found target files.',
      ExplorationTrace: ['Used grep to locate header component.'],
      RelevantLocations: [
        {
          FilePath: 'src/Header.tsx',
          Reasoning: 'Renders logo.',
          KeySymbols: ['Header'],
        },
      ],
      UnresolvedQuestions: ['Confirm dark-mode logo asset.'],
      ScopeNote: 'Kept backend API out of scope.',
    });
    expect(parsed.UnresolvedQuestions).toEqual([
      'Confirm dark-mode logo asset.',
    ]);
    expect(parsed.ScopeNote).toBe('Kept backend API out of scope.');
    expect(agent.promptConfig.query).toContain('strictly within the scope');
    expect(agent.promptConfig.systemPrompt).toContain('UnresolvedQuestions');
  });
});
