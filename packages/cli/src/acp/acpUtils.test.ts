import { describe, it, expect } from 'vitest';
import {
  type AnsiOutput,
  type AnsiToken,
  type Config,
  type FileDiff,
  type ToolResult,
  type ToolResultDisplay,
  AuthType,
  GROQ_PROVIDER_ID,
  OPENROUTER_PROVIDER_ID,
  TOKENROUTER_PROVIDER_ID,
} from '@m31a/core';
import type { LoadedSettings } from '../config/settings.js';
import {
  toToolCallContent,
  buildAvailableModels,
  buildAvailableModelsAsync,
} from './acpUtils.js';

function createToken(
  text: string,
  overrides: Partial<AnsiToken> = {},
): AnsiToken {
  return {
    text,
    bold: false,
    italic: false,
    underline: false,
    dim: false,
    inverse: false,
    isUninitialized: false,
    fg: '',
    bg: '',
    ...overrides,
  };
}

function createToolResult(returnDisplay: ToolResultDisplay): ToolResult {
  return { llmContent: '', returnDisplay };
}

describe('toToolCallContent', () => {
  describe('AnsiOutput returnDisplay', () => {
    it('should flatten AnsiOutput into text content', () => {
      const ansiOutput: AnsiOutput = [
        [createToken('hello '), createToken('world')],
      ];

      expect(toToolCallContent(createToolResult(ansiOutput))).toEqual({
        type: 'content',
        content: { type: 'text', text: 'hello world' },
      });
    });

    it('should join lines with newlines and drop styling', () => {
      const ansiOutput: AnsiOutput = [
        [createToken('line 1', { bold: true, fg: '#ff0000' })],
        [
          createToken('line '),
          createToken('2', { underline: true, bg: '#00ff00' }),
        ],
      ];

      expect(toToolCallContent(createToolResult(ansiOutput))).toEqual({
        type: 'content',
        content: { type: 'text', text: 'line 1\nline 2' },
      });
    });

    it('should trim surrounding whitespace and blank lines', () => {
      const ansiOutput: AnsiOutput = [
        [createToken('   ')],
        [createToken('output'), createToken('    ', { isUninitialized: true })],
        [],
      ];

      expect(toToolCallContent(createToolResult(ansiOutput))).toEqual({
        type: 'content',
        content: { type: 'text', text: 'output' },
      });
    });

    it.each<{ name: string; ansiOutput: AnsiOutput }>([
      { name: 'no lines', ansiOutput: [] },
      { name: 'only empty lines', ansiOutput: [[], []] },
      {
        name: 'only whitespace tokens',
        ansiOutput: [[createToken('')], [createToken('  '), createToken('\t')]],
      },
    ])('should return null for AnsiOutput with $name', ({ ansiOutput }) => {
      expect(toToolCallContent(createToolResult(ansiOutput))).toBeNull();
    });
  });

  describe('string returnDisplay', () => {
    it('should return text content for a string', () => {
      expect(toToolCallContent(createToolResult('some output'))).toEqual({
        type: 'content',
        content: { type: 'text', text: 'some output' },
      });
    });

    it('should return null for an empty string', () => {
      expect(toToolCallContent(createToolResult(''))).toBeNull();
    });
  });

  describe('FileDiff returnDisplay', () => {
    it.each<{
      kind: string;
      originalContent: string | null;
      newContent: string;
    }>([
      { kind: 'add', originalContent: null, newContent: 'new' },
      { kind: 'modify', originalContent: 'old', newContent: 'new' },
      { kind: 'delete', originalContent: 'old', newContent: '' },
    ])(
      'should return a diff with kind $kind',
      ({ kind, originalContent, newContent }) => {
        const fileDiff: FileDiff = {
          fileDiff: 'diff',
          fileName: 'file.txt',
          filePath: '/path/to/file.txt',
          originalContent,
          newContent,
        };

        expect(toToolCallContent(createToolResult(fileDiff))).toEqual({
          type: 'diff',
          path: '/path/to/file.txt',
          oldText: originalContent,
          newText: newContent,
          _meta: { kind },
        });
      },
    );
  });

  it('should return null for unsupported returnDisplay objects', () => {
    expect(
      toToolCallContent(
        createToolResult({
          todos: [{ description: 'task', status: 'pending' }],
        }),
      ),
    ).toBeNull();
  });
});

describe('buildAvailableModels', () => {
  it('returns deduplicated M31A default model options', () => {
    const mockConfig = {
      getModel: () => 'auto',
      getExperimentalDynamicModelConfiguration: () => false,
    } as unknown as Config;

    const settings = {
      merged: {
        security: {
          auth: {
            selectedType: AuthType.USE_NVIDIA_NIM,
          },
        },
      },
    } as unknown as LoadedSettings;

    const { availableModels, currentModelId } = buildAvailableModels(
      mockConfig,
      settings,
    );

    expect(currentModelId).toBe('auto');
    expect(availableModels.map((m) => m.modelId)).toEqual([
      'nvidia/nemotron-3-ultra-550b-a55b',
    ]);
  });

  it('falls back to contentGeneratorConfig.authType when settings.merged.security is undefined', () => {
    const mockConfig = {
      getModel: () => 'auto',
      getExperimentalDynamicModelConfiguration: () => false,
      getContentGeneratorConfig: () => ({
        authType: AuthType.USE_NVIDIA_NIM,
      }),
    } as unknown as Config;

    const settings = {
      merged: {},
    } as unknown as LoadedSettings;

    const { availableModels } = buildAvailableModels(mockConfig, settings);

    expect(availableModels.map((m) => m.modelId)).toEqual([
      'nvidia/nemotron-3-ultra-550b-a55b',
    ]);
  });

  it('includes cached multi-provider models with provider _meta without mutating modelId', async () => {
    const snapshots = [
      {
        providerId: GROQ_PROVIDER_ID,
        displayName: 'Groq',
        status: 'connected',
        fromCache: true,
        isStale: false,
        models: [
          {
            id: 'llama-3.3-70b-versatile',
            providerId: GROQ_PROVIDER_ID,
            name: 'Llama 3.3 70B',
            capabilities: { toolCalling: true },
            status: 'active',
            availability: 'live',
          },
        ],
      },
      {
        providerId: TOKENROUTER_PROVIDER_ID,
        displayName: 'TokenRouter',
        status: 'connected',
        fromCache: true,
        isStale: false,
        models: [
          {
            id: 'z-ai/glm-5.2',
            providerId: TOKENROUTER_PROVIDER_ID,
            name: 'GLM 5.2',
            capabilities: { toolCalling: true, reasoning: true },
            status: 'active',
            availability: 'live',
          },
        ],
      },
      {
        providerId: OPENROUTER_PROVIDER_ID,
        displayName: 'OpenRouter',
        status: 'connected',
        fromCache: true,
        isStale: false,
        models: [
          {
            id: 'anthropic/claude-3.5-sonnet',
            providerId: OPENROUTER_PROVIDER_ID,
            name: 'Claude 3.5 Sonnet',
            capabilities: { toolCalling: true },
            status: 'active',
            availability: 'live',
          },
        ],
      },
    ];

    const mockConfig = {
      getModel: () => 'llama-3.3-70b-versatile',
      getActiveProvider: () => GROQ_PROVIDER_ID,
      getExperimentalDynamicModelConfiguration: () => false,
      getModelCatalogueService: () => ({
        getAllProviderModels: async () => snapshots,
        listKnownProviderIds: () => [
          GROQ_PROVIDER_ID,
          OPENROUTER_PROVIDER_ID,
          TOKENROUTER_PROVIDER_ID,
        ],
        getSnapshotSync: (id: string) =>
          snapshots.find((s) => s.providerId === id),
      }),
    } as unknown as Config;

    const settings = { merged: {} } as unknown as LoadedSettings;

    const { availableModels, currentModelId } = await buildAvailableModelsAsync(
      mockConfig,
      settings,
    );

    expect(currentModelId).toBe('llama-3.3-70b-versatile');
    expect(availableModels).toEqual([
      expect.objectContaining({
        modelId: 'llama-3.3-70b-versatile',
        _meta: expect.objectContaining({
          providerId: GROQ_PROVIDER_ID,
          providerDisplayName: 'Groq',
          modelId: 'llama-3.3-70b-versatile',
        }),
      }),
      expect.objectContaining({
        modelId: 'anthropic/claude-3.5-sonnet',
        _meta: expect.objectContaining({
          providerId: OPENROUTER_PROVIDER_ID,
          providerDisplayName: 'OpenRouter',
          modelId: 'anthropic/claude-3.5-sonnet',
        }),
      }),
      expect.objectContaining({
        modelId: 'z-ai/glm-5.2',
        _meta: expect.objectContaining({
          providerId: TOKENROUTER_PROVIDER_ID,
          providerDisplayName: 'TokenRouter',
          modelId: 'z-ai/glm-5.2',
        }),
      }),
    ]);
  });
});
