import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Config } from './config.js';
import { AuthType } from '../core/contentGenerator.js';
import { resetApiKeyCacheForTesting } from '../core/apiKeyCredentialStorage.js';
import { NvidiaNimContentGenerator } from '../core/nvidiaNimContentGenerator.js';
import { OpenAICompatibleChatGenerator } from '../providers/openaiChatGenerator.js';
import { ProviderDiscoveryError } from '../providers/errors.js';
import {
  GROQ_PROVIDER_ID,
  NVIDIA_NIM_PROVIDER_ID,
  OPENROUTER_PROVIDER_ID,
  ORCAROUTER_DEFAULT_MODEL,
  ORCAROUTER_PROVIDER_ID,
  TOKENROUTER_PROVIDER_ID,
  type ModelSelection,
} from '../providers/types.js';
import { LlmRole } from '../telemetry/llmRole.js';
import { coreEvents, CoreEvent } from '../utils/events.js';

vi.mock('../mcp/token-storage/hybrid-token-storage.js', () => ({
  // Use a class rather than vi.fn().mockImplementation so vi.restoreAllMocks()
  // in afterEach does not wipe the constructor between tests.
  HybridTokenStorage: class MockHybridTokenStorage {
    getCredentials = vi.fn().mockResolvedValue(null);
    setCredentials = vi.fn().mockResolvedValue(undefined);
    deleteCredentials = vi.fn().mockResolvedValue(undefined);
    getStorageType = vi.fn().mockResolvedValue('keychain');
  },
}));

describe('Config.selectModel runtime provider switching', () => {
  beforeEach(() => {
    resetApiKeyCacheForTesting();
    vi.stubEnv('NVIDIA_API_KEY', 'nvapi-test-key');
    vi.stubEnv('GROQ_API_KEY', 'gsk-test-key');
    vi.stubEnv('OPENROUTER_API_KEY', 'sk-or-test-key');
    vi.stubEnv('TOKENROUTER_API_KEY', 'tr-test-key');
    vi.stubEnv('ORCAROUTER_API_KEY', 'sk-orca-test-key');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  function createTestConfig(
    onModelSelectionChange?: (selection: ModelSelection) => void,
  ): Config {
    return new Config({
      sessionId: 'select-model-test',
      targetDir: process.cwd(),
      cwd: process.cwd(),
      debugMode: false,
      model: 'nvidia/nemotron-3-ultra-550b-a55b',
      onModelSelectionChange,
    });
  }

  it('switches NIM -> Groq -> OpenRouter -> NIM, initializes correct generators, passes model IDs unchanged, and emits events', async () => {
    const persistedSelections: ModelSelection[] = [];
    const config = createTestConfig((sel) => persistedSelections.push(sel));

    const emittedEvents: Array<{ model: string; providerId?: string }> = [];
    const listener = (payload: { model: string; providerId?: string }) => {
      emittedEvents.push(payload);
    };
    coreEvents.on(CoreEvent.ModelChanged, listener);

    try {
      await config.refreshAuth(AuthType.USE_NVIDIA_NIM);
      expect(config.getActiveProvider()).toBe(NVIDIA_NIM_PROVIDER_ID);
      expect(config.getModelSelection()).toEqual({
        providerId: NVIDIA_NIM_PROVIDER_ID,
        modelId: 'nvidia/nemotron-3-ultra-550b-a55b',
      });

      const baseLlmRef = config.getBaseLlmClient();

      // Switch NIM -> Groq (temporary)
      const groqFetch = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            choices: [
              { message: { content: 'from-groq' }, finish_reason: 'stop' },
            ],
          }),
          { status: 200 },
        ),
      );
      await config.selectModel(
        { providerId: GROQ_PROVIDER_ID, modelId: 'openai/gpt-oss-120b' },
        { isTemporary: true, fetchImpl: groqFetch as unknown as typeof fetch },
      );

      expect(config.getActiveProvider()).toBe(GROQ_PROVIDER_ID);
      expect(config.getModel()).toBe('openai/gpt-oss-120b');
      expect(config.getModelSelection()).toEqual({
        providerId: GROQ_PROVIDER_ID,
        modelId: 'openai/gpt-oss-120b',
      });
      expect(persistedSelections).toHaveLength(0);

      // BaseLlmClient reference dynamically sees the newly switched Groq generator
      const groqResp = await baseLlmRef.generateContent({
        modelConfigKey: { model: 'openai/gpt-oss-120b' },
        contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
        abortSignal: new AbortController().signal,
        promptId: 'p1',
        role: LlmRole.UTILITY_TOOL,
      });
      expect(groqResp.text).toBe('from-groq');
      const [groqUrl, groqInit] = groqFetch.mock.calls[0] as [
        string,
        RequestInit,
      ];
      expect(groqUrl).toBe('https://api.groq.com/openai/v1/chat/completions');
      expect(
        (JSON.parse(String(groqInit.body)) as Record<string, unknown>)['model'],
      ).toBe('openai/gpt-oss-120b');

      // Switch Groq -> OpenRouter (persistent)
      const orFetch = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            choices: [
              { message: { content: 'from-or' }, finish_reason: 'stop' },
            ],
          }),
          { status: 200 },
        ),
      );
      await config.selectModel(
        {
          providerId: OPENROUTER_PROVIDER_ID,
          modelId: 'anthropic/claude-3.5-sonnet',
        },
        { isTemporary: false, fetchImpl: orFetch as unknown as typeof fetch },
      );

      expect(config.getActiveProvider()).toBe(OPENROUTER_PROVIDER_ID);
      expect(config.getModel()).toBe('anthropic/claude-3.5-sonnet');
      expect(persistedSelections).toEqual([
        {
          providerId: OPENROUTER_PROVIDER_ID,
          modelId: 'anthropic/claude-3.5-sonnet',
        },
      ]);

      await config.getContentGenerator().generateContent(
        {
          model: 'anthropic/claude-3.5-sonnet',
          contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
        },
        'p2',
        LlmRole.MAIN,
      );
      const [orUrl] = orFetch.mock.calls[0] as [string, RequestInit];
      expect(orUrl).toBe('https://openrouter.ai/api/v1/chat/completions');

      // Switch OpenRouter -> NVIDIA NIM
      await config.selectModel(
        {
          providerId: NVIDIA_NIM_PROVIDER_ID,
          modelId: 'deepseek-ai/deepseek-v4.1-flash',
        },
        { isTemporary: false },
      );

      expect(config.getActiveProvider()).toBe(NVIDIA_NIM_PROVIDER_ID);
      expect(config.getModel()).toBe('deepseek-ai/deepseek-v4.1-flash');
      expect(emittedEvents).toEqual([
        { model: 'openai/gpt-oss-120b', providerId: 'groq' },
        { model: 'anthropic/claude-3.5-sonnet', providerId: 'openrouter' },
        { model: 'deepseek-ai/deepseek-v4.1-flash', providerId: 'nvidia-nim' },
      ]);
    } finally {
      coreEvents.off(CoreEvent.ModelChanged, listener);
    }
  });

  it('switches to TokenRouter with the selected model', async () => {
    const config = createTestConfig();
    await config.refreshAuth(AuthType.USE_NVIDIA_NIM);

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [
            { message: { content: 'from-tokenrouter' }, finish_reason: 'stop' },
          ],
        }),
        { status: 200 },
      ),
    );

    await config.selectModel(
      { providerId: TOKENROUTER_PROVIDER_ID, modelId: 'z-ai/glm-5.2' },
      { isTemporary: false, fetchImpl: fetchMock as unknown as typeof fetch },
    );

    expect(config.getActiveProvider()).toBe(TOKENROUTER_PROVIDER_ID);
    expect(config.getModel()).toBe('z-ai/glm-5.2');
    const response = await config.getContentGenerator().generateContent(
      {
        model: 'z-ai/glm-5.2',
        contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
      },
      'tokenrouter-select-model',
      LlmRole.MAIN,
    );
    expect(response.text).toBe('from-tokenrouter');

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.tokenrouter.com/v1/chat/completions');
    expect((init.headers as Record<string, string>)['Authorization']).toBe(
      'Bearer tr-test-key',
    );
    expect(
      (JSON.parse(String(init.body)) as Record<string, unknown>)['model'],
    ).toBe('z-ai/glm-5.2');
  });

  it('rolls back atomically and preserves previous provider, model, generator, and session state on failure', async () => {
    const persistedSelections: ModelSelection[] = [];
    const config = createTestConfig((sel) => persistedSelections.push(sel));
    await config.refreshAuth(AuthType.USE_NVIDIA_NIM);

    const prevGenerator = config.getContentGenerator();
    const prevGeneratorConfig = config.getContentGeneratorConfig();
    expect(prevGenerator).toBeDefined();

    // Missing Groq API key -> must fail cleanly without partial mutation
    vi.stubEnv('GROQ_API_KEY', '');
    await expect(
      config.selectModel(
        { providerId: GROQ_PROVIDER_ID, modelId: 'llama-3.3-70b-versatile' },
        { isTemporary: false },
      ),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ProviderDiscoveryError && err.code === 'missing_api_key',
    );

    expect(config.getActiveProvider()).toBe(NVIDIA_NIM_PROVIDER_ID);
    expect(config.getModel()).toBe('nvidia/nemotron-3-ultra-550b-a55b');
    expect(config.getContentGenerator()).toBe(prevGenerator);
    expect(config.getContentGeneratorConfig()).toBe(prevGeneratorConfig);
    expect(persistedSelections).toHaveLength(0);

    // Rejects `auto` alias on OpenRouter without mutating active state
    await expect(
      config.selectModel({
        providerId: OPENROUTER_PROVIDER_ID,
        modelId: 'auto',
      }),
    ).rejects.toThrow('only supported for NVIDIA NIM');

    expect(config.getActiveProvider()).toBe(NVIDIA_NIM_PROVIDER_ID);
    expect(config.getContentGenerator()).toBe(prevGenerator);

    // Rejects unknown provider without mutating active state
    await expect(
      config.selectModel({
        providerId: 'non-existent-provider',
        modelId: 'some-model',
      }),
    ).rejects.toThrow('Unknown provider id');

    expect(config.getActiveProvider()).toBe(NVIDIA_NIM_PROVIDER_ID);
    expect(config.getContentGenerator()).toBe(prevGenerator);
  });

  it('switches NIM -> OrcaRouter -> OpenRouter -> Groq with isolated credentials and generator endpoints', async () => {
    const persistedSelections: ModelSelection[] = [];
    const config = createTestConfig((sel) => persistedSelections.push(sel));
    await config.refreshAuth(AuthType.USE_NVIDIA_NIM);

    const orcaFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [
            { message: { content: 'from-orcarouter' }, finish_reason: 'stop' },
          ],
        }),
        { status: 200 },
      ),
    );
    await config.selectModel(
      {
        providerId: ORCAROUTER_PROVIDER_ID,
        modelId: 'openai/gpt-4o-mini',
      },
      { isTemporary: false, fetchImpl: orcaFetch as unknown as typeof fetch },
    );
    expect(config.getActiveProvider()).toBe(ORCAROUTER_PROVIDER_ID);
    expect(config.getModel()).toBe('openai/gpt-4o-mini');
    expect(persistedSelections).toEqual([
      { providerId: ORCAROUTER_PROVIDER_ID, modelId: 'openai/gpt-4o-mini' },
    ]);

    const resp = await config.getContentGenerator().generateContent(
      {
        model: 'openai/gpt-4o-mini',
        contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
      },
      'orca-switch',
      LlmRole.MAIN,
    );
    expect(resp.text).toBe('from-orcarouter');
    const [orcaUrl, orcaInit] = orcaFetch.mock.calls[0] as [
      string,
      RequestInit,
    ];
    expect(orcaUrl).toBe('https://api.orcarouter.ai/v1/chat/completions');
    expect((orcaInit.headers as Record<string, string>)['Authorization']).toBe(
      'Bearer sk-orca-test-key',
    );
    expect(
      (JSON.parse(String(orcaInit.body)) as Record<string, unknown>)['model'],
    ).toBe('openai/gpt-4o-mini');

    const openRouterFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'from-or' }, finish_reason: 'stop' }],
        }),
        { status: 200 },
      ),
    );
    await config.selectModel(
      {
        providerId: OPENROUTER_PROVIDER_ID,
        modelId: 'anthropic/claude-sonnet-4.6',
      },
      {
        isTemporary: true,
        fetchImpl: openRouterFetch as unknown as typeof fetch,
      },
    );
    expect(config.getActiveProvider()).toBe(OPENROUTER_PROVIDER_ID);
    await config.getContentGenerator().generateContent(
      {
        model: 'anthropic/claude-sonnet-4.6',
        contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
      },
      'orca-to-or',
      LlmRole.MAIN,
    );
    expect(
      (openRouterFetch.mock.calls[0] as [string, RequestInit])[1].headers,
    ).toMatchObject({ Authorization: 'Bearer sk-or-test-key' });

    const groqFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [
            { message: { content: 'from-groq' }, finish_reason: 'stop' },
          ],
        }),
        { status: 200 },
      ),
    );
    await config.selectModel(
      { providerId: GROQ_PROVIDER_ID, modelId: 'llama-3.3-70b-versatile' },
      { isTemporary: true, fetchImpl: groqFetch as unknown as typeof fetch },
    );
    expect(config.getActiveProvider()).toBe(GROQ_PROVIDER_ID);
    await config.getContentGenerator().generateContent(
      {
        model: 'llama-3.3-70b-versatile',
        contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
      },
      'or-to-groq',
      LlmRole.MAIN,
    );
    expect(
      (groqFetch.mock.calls[0] as [string, RequestInit])[1].headers,
    ).toMatchObject({ Authorization: 'Bearer gsk-test-key' });
    expect(persistedSelections).toHaveLength(1);
  });

  it('accepts OrcaRouter provider-qualified auto model but rejects M31A auto alias', async () => {
    const config = createTestConfig();
    await config.refreshAuth(AuthType.USE_NVIDIA_NIM);
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
        }),
        { status: 200 },
      ),
    );

    await config.selectModel(
      {
        providerId: ORCAROUTER_PROVIDER_ID,
        modelId: ORCAROUTER_DEFAULT_MODEL,
      },
      { isTemporary: true, fetchImpl: fetchMock as unknown as typeof fetch },
    );
    expect(config.getModel()).toBe('orcarouter/auto');
    await config.getContentGenerator().generateContent(
      {
        model: ORCAROUTER_DEFAULT_MODEL,
        contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
      },
      'orca-auto',
      LlmRole.MAIN,
    );
    expect(
      (
        JSON.parse(
          String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body),
        ) as Record<string, unknown>
      )['model'],
    ).toBe('orcarouter/auto');

    await expect(
      config.selectModel({
        providerId: ORCAROUTER_PROVIDER_ID,
        modelId: 'auto',
      }),
    ).rejects.toThrow('only supported for NVIDIA NIM');
    expect(config.getActiveProvider()).toBe(ORCAROUTER_PROVIDER_ID);
    expect(config.getModel()).toBe(ORCAROUTER_DEFAULT_MODEL);
  });

  it('rolls back a failed OrcaRouter switch without mutating runtime state', async () => {
    const persistedSelections: ModelSelection[] = [];
    const config = createTestConfig((sel) => persistedSelections.push(sel));
    await config.refreshAuth(AuthType.USE_NVIDIA_NIM);
    const prevGenerator = config.getContentGenerator();

    vi.stubEnv('ORCAROUTER_API_KEY', '');
    await expect(
      config.selectModel(
        { providerId: ORCAROUTER_PROVIDER_ID, modelId: 'openai/gpt-4o-mini' },
        { isTemporary: false },
      ),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ProviderDiscoveryError && err.code === 'missing_api_key',
    );
    expect(config.getActiveProvider()).toBe(NVIDIA_NIM_PROVIDER_ID);
    expect(config.getContentGenerator()).toBe(prevGenerator);
    expect(persistedSelections).toHaveLength(0);
  });

  it('preserves M31aClient chat history across runtime provider switches', async () => {
    const config = createTestConfig();
    await config.initialize();
    await config.refreshAuth(AuthType.USE_NVIDIA_NIM);
    const client = config.getM31aClient();
    await client.initialize();
    await client.addHistory({
      role: 'user',
      parts: [{ text: 'Remember this conversation turn' }],
    });

    await config.selectModel({
      providerId: GROQ_PROVIDER_ID,
      modelId: 'llama-3.3-70b-versatile',
    });

    expect(config.getActiveProvider()).toBe(GROQ_PROVIDER_ID);
    const history = client.getHistory();
    expect(
      history.some((turn) =>
        turn.parts?.some(
          (p) => 'text' in p && p.text === 'Remember this conversation turn',
        ),
      ),
    ).toBe(true);
    expect(
      NvidiaNimContentGenerator !== undefined &&
        OpenAICompatibleChatGenerator !== undefined,
    ).toBe(true);
  });
});
