import { describe, it, expect } from 'vitest';
import {
  createBuiltInProvider,
  createDefaultNimProvider,
  createProviderRegistry,
  resolveProvider,
} from './registry.js';
import {
  DEFAULT_PROVIDER_ID,
  GROQ_DEFAULT_BASE_URL,
  GROQ_PROVIDER_ID,
  NVIDIA_NIM_PROVIDER_ID,
  OPENROUTER_DEFAULT_BASE_URL,
  OPENROUTER_PROVIDER_ID,
  ORCAROUTER_API_KEY_ENV,
  ORCAROUTER_BASE_URL_ENV,
  ORCAROUTER_DEFAULT_BASE_URL,
  ORCAROUTER_DEFAULT_MODEL,
  ORCAROUTER_MODEL_ENV,
  ORCAROUTER_PROVIDER_ID,
  RAPIDROUTER_PROVIDER_ID,
  FREEAI_PROVIDER_ID,
  CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
  TOKENROUTER_DEFAULT_BASE_URL,
  TOKENROUTER_PROVIDER_ID,
  getProviderMetadata,
  isBuiltInProviderId,
  listBuiltInProviderMetadata,
} from './types.js';
import {
  NVIDIA_NIM_DEFAULT_BASE_URL,
  NVIDIA_NIM_DEFAULT_MODEL,
} from '../core/nvidiaNimContentGenerator.js';

describe('provider registry', () => {
  it('resolves NVIDIA NIM as the default when no configuration is present', () => {
    const resolution = resolveProvider();

    expect(resolution.source).toBe('default');
    expect(resolution.provider.id).toBe(NVIDIA_NIM_PROVIDER_ID);
    expect(resolution.provider.id).toBe(DEFAULT_PROVIDER_ID);
    expect(resolution.provider.baseUrl).toBe(NVIDIA_NIM_DEFAULT_BASE_URL);
    expect(resolution.provider.model).toBe(NVIDIA_NIM_DEFAULT_MODEL);
  });

  it('still resolves NVIDIA NIM when config is explicitly absent/undefined', () => {
    const registry = createProviderRegistry({ env: {} });

    expect(registry.resolve({}).provider.id).toBe(NVIDIA_NIM_PROVIDER_ID);
    expect(
      registry.resolve({
        explicitProviderId: undefined,
        savedProvider: undefined,
      }),
    ).toEqual(registry.resolve({}));
    expect(registry.getProvider(NVIDIA_NIM_PROVIDER_ID)).toBeDefined();
  });

  it('builds NIM defaults from environment overrides', () => {
    const provider = createDefaultNimProvider({
      NVIDIA_API_KEY: 'nvapi-env',
      NVIDIA_NIM_BASE_URL: 'https://nim.local/v1/',
      NVIDIA_NIM_MODEL: 'nvidia/custom-model',
    });

    expect(provider).toEqual({
      id: NVIDIA_NIM_PROVIDER_ID,
      baseUrl: 'https://nim.local/v1',
      apiKey: 'nvapi-env',
      model: 'nvidia/custom-model',
    });
  });

  it('resolves a custom OpenAI-compatible provider configured by id', () => {
    const registry = createProviderRegistry({
      env: {},
      providers: {
        'local-llm': {
          id: 'local-llm',
          baseUrl: 'http://localhost:11434/v1',
          apiKey: 'local-key',
          model: 'llama3.1',
          headers: { 'X-Custom': 'value' },
        },
      },
    });

    const resolution = registry.resolve({ explicitProviderId: 'local-llm' });

    expect(resolution.source).toBe('explicit');
    expect(resolution.provider).toEqual({
      id: 'local-llm',
      baseUrl: 'http://localhost:11434/v1',
      apiKey: 'local-key',
      model: 'llama3.1',
      headers: { 'X-Custom': 'value' },
    });
    expect(registry.listProviders()).toContain('local-llm');
    expect(registry.listProviders()).toContain(NVIDIA_NIM_PROVIDER_ID);
  });

  it('resolves a saved provider definition object', () => {
    const resolution = resolveProvider({
      env: {},
      savedProvider: {
        id: 'saved-llm',
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'saved-key',
        model: 'example-model',
      },
    });

    expect(resolution.source).toBe('saved');
    expect(resolution.provider.id).toBe('saved-llm');
    expect(resolution.provider.apiKey).toBe('saved-key');
  });

  it('applies explicit > saved > NIM default precedence', () => {
    const registry = createProviderRegistry({
      env: {},
      providers: {
        'saved-llm': {
          id: 'saved-llm',
          baseUrl: 'https://saved.example.com/v1',
          apiKey: 'saved-key',
          model: 'saved-model',
        },
        'explicit-llm': {
          id: 'explicit-llm',
          baseUrl: 'https://explicit.example.com/v1',
          apiKey: 'explicit-key',
          model: 'explicit-model',
        },
      },
    });

    expect(
      registry.resolve({
        explicitProviderId: 'explicit-llm',
        savedProvider: 'saved-llm',
      }).provider.id,
    ).toBe('explicit-llm');
    expect(registry.resolve({ savedProvider: 'saved-llm' }).provider.id).toBe(
      'saved-llm',
    );
    expect(registry.resolve({}).provider.id).toBe(NVIDIA_NIM_PROVIDER_ID);
  });

  it('rejects an unknown explicit provider id instead of silently using NIM', () => {
    const registry = createProviderRegistry({ env: {} });
    expect(() => registry.resolve({ explicitProviderId: 'missing' })).toThrow(
      'Unknown provider id: missing',
    );
  });

  it('rejects invalid provider base URLs', () => {
    const registry = createProviderRegistry({ env: {} });
    expect(() =>
      registry.registerProvider({
        id: 'bad',
        baseUrl: 'not-a-url',
        apiKey: '',
        model: 'm',
      }),
    ).toThrow('Invalid provider baseUrl');
  });

  it('registers provider defaults without NIM fallback', () => {
    const registry = createProviderRegistry({
      env: {
        GROQ_API_KEY: 'gsk-env',
        OPENROUTER_API_KEY: 'sk-or-env',
        ORCAROUTER_API_KEY: 'sk-orca-env',
        ORCAROUTER_BASE_URL: 'https://orcarouter.example/v1/',
        ORCAROUTER_MODEL: 'openai/gpt-4o-mini',
        TOKENROUTER_API_KEY: 'tr-env',
        TOKENROUTER_BASE_URL: 'https://tokenrouter.example/v1/',
        TOKENROUTER_MODEL: 'z-ai/glm-5.2',
      },
    });

    expect(registry.listProviders()).toEqual([
      CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
      FREEAI_PROVIDER_ID,
      GROQ_PROVIDER_ID,
      NVIDIA_NIM_PROVIDER_ID,
      OPENROUTER_PROVIDER_ID,
      ORCAROUTER_PROVIDER_ID,
      RAPIDROUTER_PROVIDER_ID,
      TOKENROUTER_PROVIDER_ID,
    ]);

    const groq = registry.resolve({ explicitProviderId: GROQ_PROVIDER_ID });
    expect(groq.provider).toEqual({
      id: GROQ_PROVIDER_ID,
      baseUrl: GROQ_DEFAULT_BASE_URL,
      apiKey: 'gsk-env',
      model: '',
    });
    expect(groq.provider.baseUrl).not.toBe(NVIDIA_NIM_DEFAULT_BASE_URL);
    expect(groq.provider.model).not.toBe(NVIDIA_NIM_DEFAULT_MODEL);

    const openrouter = registry.resolve({
      explicitProviderId: OPENROUTER_PROVIDER_ID,
    });
    expect(openrouter.provider).toEqual({
      id: OPENROUTER_PROVIDER_ID,
      baseUrl: OPENROUTER_DEFAULT_BASE_URL,
      apiKey: 'sk-or-env',
      model: '',
    });

    const tokenrouter = registry.resolve({
      explicitProviderId: TOKENROUTER_PROVIDER_ID,
    });
    expect(tokenrouter.provider).toEqual({
      id: TOKENROUTER_PROVIDER_ID,
      baseUrl: 'https://tokenrouter.example/v1',
      apiKey: 'tr-env',
      model: 'z-ai/glm-5.2',
    });
    expect(tokenrouter.provider.baseUrl).not.toBe(NVIDIA_NIM_DEFAULT_BASE_URL);
    expect(tokenrouter.provider.model).not.toBe(NVIDIA_NIM_DEFAULT_MODEL);

    const orcaRouter = registry.resolve({
      explicitProviderId: ORCAROUTER_PROVIDER_ID,
    });
    expect(orcaRouter.provider).toEqual({
      id: ORCAROUTER_PROVIDER_ID,
      baseUrl: 'https://orcarouter.example/v1',
      apiKey: 'sk-orca-env',
      model: 'openai/gpt-4o-mini',
    });
    expect(orcaRouter.provider.baseUrl).not.toBe(NVIDIA_NIM_DEFAULT_BASE_URL);
    expect(orcaRouter.provider.model).not.toBe(NVIDIA_NIM_DEFAULT_MODEL);

    const defaultTokenrouter = createProviderRegistry({ env: {} }).resolve({
      explicitProviderId: TOKENROUTER_PROVIDER_ID,
    });
    expect(defaultTokenrouter.provider.baseUrl).toBe(
      TOKENROUTER_DEFAULT_BASE_URL,
    );
    expect(defaultTokenrouter.provider.apiKey).toBe('');

    // Custom providers without base URLs must not fall back to NVIDIA NIM.
    expect(() =>
      registry.registerProvider({ id: 'missing-url-custom' }),
    ).toThrow('requires a non-empty baseUrl');
  });

  it('registers OrcaRouter as a built-in with isolated defaults and metadata', () => {
    expect(isBuiltInProviderId(ORCAROUTER_PROVIDER_ID)).toBe(true);
    expect(listBuiltInProviderMetadata().map((meta) => meta.id)).toContain(
      ORCAROUTER_PROVIDER_ID,
    );
    expect(getProviderMetadata(ORCAROUTER_PROVIDER_ID)).toMatchObject({
      id: ORCAROUTER_PROVIDER_ID,
      displayName: 'OrcaRouter',
      apiKeyEnvVar: ORCAROUTER_API_KEY_ENV,
      baseUrlEnvVar: ORCAROUTER_BASE_URL_ENV,
      modelEnvVar: ORCAROUTER_MODEL_ENV,
      defaultBaseUrl: ORCAROUTER_DEFAULT_BASE_URL,
      defaultProtocol: 'openai-chat',
      requiresApiKey: true,
      supportsLiveDiscovery: true,
      supportsAutoAlias: false,
      supportsNimThinkingControls: false,
      isBuiltIn: true,
    });

    const env = {
      NVIDIA_API_KEY: 'nvapi-env',
      NVIDIA_NIM_MODEL: 'nvidia/nemotron-3-ultra-550b-a55b',
    };
    const provider = createBuiltInProvider(ORCAROUTER_PROVIDER_ID, env);
    expect(provider).toEqual({
      id: ORCAROUTER_PROVIDER_ID,
      baseUrl: ORCAROUTER_DEFAULT_BASE_URL,
      apiKey: '',
      model: ORCAROUTER_DEFAULT_MODEL,
    });
    expect(provider.model).toBe('orcarouter/auto');
    expect(provider.baseUrl).not.toBe(
      createBuiltInProvider(NVIDIA_NIM_PROVIDER_ID, env).baseUrl,
    );
  });

  it('keeps OrcaRouter environment overrides independent of other providers', () => {
    const registry = createProviderRegistry({
      env: {
        NVIDIA_API_KEY: 'nvapi-env',
        NVIDIA_NIM_BASE_URL: 'https://nim.example/v1',
        NVIDIA_NIM_MODEL: 'nvidia/custom',
        GROQ_API_KEY: 'gsk-env',
        ORCAROUTER_API_KEY: 'sk-orca-env',
        ORCAROUTER_BASE_URL: 'https://orca.example/v1///',
        ORCAROUTER_MODEL: 'anthropic/claude-sonnet-4.6',
      },
    });

    const resolution = registry.resolve({
      explicitProviderId: ORCAROUTER_PROVIDER_ID,
    });
    expect(resolution.source).toBe('explicit');
    expect(resolution.provider).toEqual({
      id: ORCAROUTER_PROVIDER_ID,
      baseUrl: 'https://orca.example/v1',
      apiKey: 'sk-orca-env',
      model: 'anthropic/claude-sonnet-4.6',
    });
    expect(registry.getProvider(NVIDIA_NIM_PROVIDER_ID)?.apiKey).toBe(
      'nvapi-env',
    );
    expect(registry.getProvider(GROQ_PROVIDER_ID)?.apiKey).toBe('gsk-env');
  });

  it('preserves explicit > saved > default precedence for OrcaRouter', () => {
    const registry = createProviderRegistry({
      env: {
        ORCAROUTER_API_KEY: 'sk-orca-env',
        ORCAROUTER_MODEL: ORCAROUTER_DEFAULT_MODEL,
      },
      providers: {
        'saved-orca': {
          id: 'saved-orca',
          baseUrl: 'https://saved.example/v1',
          apiKey: 'saved-key',
          model: 'saved-model',
        },
      },
    });

    expect(
      registry.resolve({
        explicitProviderId: ORCAROUTER_PROVIDER_ID,
        savedProvider: 'saved-orca',
      }),
    ).toMatchObject({
      source: 'explicit',
      provider: { id: ORCAROUTER_PROVIDER_ID, apiKey: 'sk-orca-env' },
    });
    expect(
      registry.resolve({ savedProvider: ORCAROUTER_PROVIDER_ID }).provider.id,
    ).toBe(ORCAROUTER_PROVIDER_ID);
    expect(registry.resolve({}).provider.id).toBe(DEFAULT_PROVIDER_ID);
  });
});
