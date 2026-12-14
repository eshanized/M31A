import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  createContentGenerator,
  AuthType,
  createContentGeneratorConfig,
  getAuthTypeFromEnv,
  type ContentGenerator,
} from './contentGenerator.js';
import type { Config } from '../config/config.js';
import { LoggingContentGenerator } from './loggingContentGenerator.js';
import { loadApiKey } from './apiKeyCredentialStorage.js';
import { CLOUDFLARE_WORKERS_AI_PROVIDER_ID } from '../providers/types.js';
import { FakeContentGenerator } from './fakeContentGenerator.js';
import { RecordingContentGenerator } from './recordingContentGenerator.js';
import { resetVersionCache } from '../utils/version.js';
import {
  NvidiaNimContentGenerator,
  NVIDIA_NIM_DEFAULT_BASE_URL,
  NVIDIA_NIM_DEFAULT_MODEL,
} from './nvidiaNimContentGenerator.js';

vi.mock('./apiKeyCredentialStorage.js', () => ({
  loadApiKey: vi.fn(),
}));

vi.mock('./fakeContentGenerator.js');

vi.mock('./nvidiaNimContentGenerator.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('./nvidiaNimContentGenerator.js')>();
  return {
    ...actual,
    NvidiaNimContentGenerator: vi.fn().mockImplementation((cfg) => ({
      config: cfg,
      generateContent: vi.fn(),
      generateContentStream: vi.fn(),
      countTokens: vi.fn(),
      embedContent: vi.fn(),
    })),
  };
});

const mockConfig = {
  getModel: vi.fn().mockReturnValue(NVIDIA_NIM_DEFAULT_MODEL),
  getProxy: vi.fn().mockReturnValue(undefined),
  getUsageStatisticsEnabled: vi.fn().mockReturnValue(true),
  getClientName: vi.fn().mockReturnValue(undefined),
  getTelemetryLogPromptsEnabled: vi.fn().mockReturnValue(true),
  getTelemetryTracesEnabled: vi.fn().mockReturnValue(true),
  getSessionId: vi.fn().mockReturnValue('test-session-id'),
  setLatestApiRequest: vi.fn(),
  getContentGeneratorConfig: vi.fn().mockReturnValue({}),
  isInteractive: vi.fn().mockReturnValue(false),
  getExperiments: vi.fn().mockReturnValue(undefined),
} as unknown as Config;

describe('getAuthTypeFromEnv', () => {
  beforeEach(() => {
    vi.stubEnv('NVIDIA_API_KEY', '');
    vi.stubEnv('NVIDIA_NIM_BASE_URL', '');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('should detect USE_NVIDIA_NIM when NVIDIA_API_KEY is present', () => {
    vi.stubEnv('NVIDIA_API_KEY', 'nvapi-test-key');
    expect(getAuthTypeFromEnv()).toBe(AuthType.USE_NVIDIA_NIM);
  });

  it('should prefer USE_NVIDIA_NIM even if other env vars are also set', () => {
    vi.stubEnv('NVIDIA_API_KEY', 'nvapi-test-key');
    vi.stubEnv('NVIDIA_NIM_BASE_URL', 'https://gateway.example.com');
    expect(getAuthTypeFromEnv()).toBe(AuthType.USE_NVIDIA_NIM);
  });

  it('should return undefined when no matching env variables are set', () => {
    expect(getAuthTypeFromEnv()).toBeUndefined();
  });
});

describe('createContentGenerator', () => {
  beforeEach(() => {
    resetVersionCache();
    vi.clearAllMocks();
    vi.stubEnv('NVIDIA_API_KEY', '');
    vi.stubEnv('NVIDIA_NIM_BASE_URL', '');
    vi.stubEnv('NVIDIA_NIM_MODEL', '');
    vi.stubEnv('M31A_CUSTOM_HEADERS', '');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('should create a FakeContentGenerator', async () => {
    const mockGenerator = {} as unknown as ContentGenerator;
    vi.mocked(FakeContentGenerator.fromFile).mockResolvedValue(
      mockGenerator as never,
    );
    const fakeResponsesFile = 'fake/responses.yaml';
    const mockConfigWithFake = {
      fakeResponses: fakeResponsesFile,
      getClientName: vi.fn().mockReturnValue(undefined),
    } as unknown as Config;
    const generator = await createContentGenerator(
      {
        authType: AuthType.USE_NVIDIA_NIM,
      },
      mockConfigWithFake,
    );
    expect(FakeContentGenerator.fromFile).toHaveBeenCalledWith(
      fakeResponsesFile,
    );
    expect(generator).toEqual(
      new LoggingContentGenerator(mockGenerator, mockConfigWithFake),
    );
  });

  it('should create a RecordingContentGenerator', async () => {
    const fakeResponsesFile = 'fake/responses.yaml';
    const recordResponsesFile = 'record/responses.yaml';
    const mockConfigWithRecordResponses = {
      fakeResponses: fakeResponsesFile,
      recordResponses: recordResponsesFile,
      getClientName: vi.fn().mockReturnValue(undefined),
    } as unknown as Config;
    const generator = await createContentGenerator(
      {
        authType: AuthType.USE_NVIDIA_NIM,
      },
      mockConfigWithRecordResponses,
    );
    expect(generator).toBeInstanceOf(RecordingContentGenerator);
  });

  it('should create an NvidiaNimContentGenerator for AuthType.USE_NVIDIA_NIM', async () => {
    const nimConfig = {
      getModel: vi.fn().mockReturnValue(NVIDIA_NIM_DEFAULT_MODEL),
      getProxy: vi.fn().mockReturnValue(undefined),
      getUsageStatisticsEnabled: () => false,
      getClientName: vi.fn().mockReturnValue(undefined),
    } as unknown as Config;

    vi.stubEnv('CLI_VERSION', '1.2.3');
    vi.stubEnv('TERM_PROGRAM', 'iTerm.app');
    vi.stubEnv('VSCODE_PID', '');
    vi.stubEnv('GITHUB_SHA', '');
    vi.stubEnv('M31A_SURFACE', '');

    const generator = await createContentGenerator(
      {
        apiKey: 'nvapi-test-key',
        authType: AuthType.USE_NVIDIA_NIM,
      },
      nimConfig,
    );

    expect(NvidiaNimContentGenerator).toHaveBeenCalledWith(
      expect.objectContaining({
        apiKey: 'nvapi-test-key',
        baseUrl: NVIDIA_NIM_DEFAULT_BASE_URL,
        model: NVIDIA_NIM_DEFAULT_MODEL,
        customHeaders: expect.objectContaining({
          'User-Agent': expect.stringMatching(
            new RegExp(`M31A/1\\.2\\.3/.* \\(.*; .*; terminal\\)`),
          ),
        }),
      }),
    );
    expect(generator).toBeInstanceOf(LoggingContentGenerator);
  });

  it('should include clientName prefix in User-Agent when specified', async () => {
    const nimConfig = {
      getModel: vi.fn().mockReturnValue(NVIDIA_NIM_DEFAULT_MODEL),
      getProxy: vi.fn().mockReturnValue(undefined),
      getUsageStatisticsEnabled: () => false,
      getClientName: vi.fn().mockReturnValue('my-client'),
    } as unknown as Config;

    vi.stubEnv('CLI_VERSION', '1.2.3');
    vi.stubEnv('TERM_PROGRAM', 'iTerm.app');
    vi.stubEnv('VSCODE_PID', '');
    vi.stubEnv('GITHUB_SHA', '');
    vi.stubEnv('M31A_SURFACE', '');

    await createContentGenerator(
      { apiKey: 'nvapi-test-key', authType: AuthType.USE_NVIDIA_NIM },
      nimConfig,
    );

    expect(NvidiaNimContentGenerator).toHaveBeenCalledWith(
      expect.objectContaining({
        customHeaders: expect.objectContaining({
          'User-Agent': expect.stringMatching(
            /M31A-my-client\/1\.2\.3\/.* \(.*; .*; terminal\)/,
          ),
        }),
      }),
    );
  });

  it('should include custom headers from M31A_CUSTOM_HEADERS and strip x-goog-api-key', async () => {
    const nimConfig = {
      getModel: vi.fn().mockReturnValue(NVIDIA_NIM_DEFAULT_MODEL),
      getProxy: vi.fn().mockReturnValue(undefined),
      getUsageStatisticsEnabled: () => false,
      getClientName: vi.fn().mockReturnValue(undefined),
    } as unknown as Config;

    vi.stubEnv('M31A_CUSTOM_HEADERS', 'X-Test-Header: test, Another: value');

    await createContentGenerator(
      {
        apiKey: 'nvapi-test-key',
        authType: AuthType.USE_NVIDIA_NIM,
        customHeaders: { 'x-goog-api-key': 'should-be-stripped' },
      },
      nimConfig,
    );

    const callArg = vi.mocked(NvidiaNimContentGenerator).mock.calls[0]?.[0];
    expect(callArg?.customHeaders).toMatchObject({
      'X-Test-Header': 'test',
      Another: 'value',
    });
    expect(callArg?.customHeaders).not.toHaveProperty('x-goog-api-key');
  });

  it('should pass custom baseUrl and model from config/env to NvidiaNimContentGenerator', async () => {
    vi.stubEnv('NVIDIA_NIM_BASE_URL', 'https://nim.env.local/v1');
    vi.stubEnv('NVIDIA_NIM_MODEL', 'nvidia/custom-model');

    // Configured model is the virtual default alias, so the provider env
    // model (folded in by the registry) wins over the alias default.
    const aliasConfig = {
      getModel: vi.fn().mockReturnValue('auto'),
      getProxy: vi.fn().mockReturnValue(undefined),
      getUsageStatisticsEnabled: vi.fn().mockReturnValue(true),
      getClientName: vi.fn().mockReturnValue(undefined),
      getTelemetryLogPromptsEnabled: vi.fn().mockReturnValue(true),
      getTelemetryTracesEnabled: vi.fn().mockReturnValue(true),
      getSessionId: vi.fn().mockReturnValue('test-session-id'),
      setLatestApiRequest: vi.fn(),
      getContentGeneratorConfig: vi.fn().mockReturnValue({}),
      isInteractive: vi.fn().mockReturnValue(false),
      getExperiments: vi.fn().mockReturnValue(undefined),
    } as unknown as Config;

    await createContentGenerator(
      {
        apiKey: 'nvapi-test-key',
        authType: AuthType.USE_NVIDIA_NIM,
        baseUrl: 'https://nim.explicit.local/v1',
      },
      aliasConfig,
    );

    expect(NvidiaNimContentGenerator).toHaveBeenCalledWith(
      expect.objectContaining({
        baseUrl: 'https://nim.explicit.local/v1',
        model: 'nvidia/custom-model',
      }),
    );
  });

  it('preserves non-nvidia catalog model names like deepseek-ai/deepseek-v4.1-flash', async () => {
    const deepseekConfig = {
      getModel: vi.fn().mockReturnValue('deepseek-ai/deepseek-v4.1-flash'),
      getProxy: vi.fn().mockReturnValue(undefined),
      getUsageStatisticsEnabled: () => false,
      getClientName: vi.fn().mockReturnValue(undefined),
    } as unknown as Config;

    await createContentGenerator(
      { apiKey: 'nvapi-test-key', authType: AuthType.USE_NVIDIA_NIM },
      deepseekConfig,
    );

    expect(NvidiaNimContentGenerator).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'deepseek-ai/deepseek-v4.1-flash',
      }),
    );
  });

  it('should reject invalid custom baseUrl values', async () => {
    await expect(
      createContentGenerator(
        {
          apiKey: 'nvapi-test-key',
          authType: AuthType.USE_NVIDIA_NIM,
          baseUrl: 'not-a-url',
        },
        mockConfig,
      ),
    ).rejects.toThrow('Invalid custom base URL: not-a-url');
  });

  it.each(['unsupported-auth', 'legacy-oauth'] as unknown as AuthType[])(
    'should reject unsupported authType %s (NIM only)',
    async (authType) => {
      await expect(
        createContentGenerator({ authType }, mockConfig),
      ).rejects.toThrow('Unsupported authType');
    },
  );
});

describe('createContentGeneratorConfig', () => {
  const mockCfg = {
    getModel: vi.fn().mockReturnValue(NVIDIA_NIM_DEFAULT_MODEL),
    setModel: vi.fn(),
    flashFallbackHandler: vi.fn(),
    getProxy: vi.fn(),
    getClientName: vi.fn().mockReturnValue(undefined),
  } as unknown as Config;

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.stubEnv('NVIDIA_API_KEY', '');
    vi.stubEnv('NVIDIA_NIM_BASE_URL', '');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('requires a valid Cloudflare Account ID before resolving its content generator config', async () => {
    vi.stubEnv('CLOUDFLARE_API_TOKEN', 'cf-test-token');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', '');
    await expect(
      createContentGeneratorConfig(
        mockCfg,
        AuthType.USE_NVIDIA_NIM,
        'cf-test-token',
        undefined,
        undefined,
        CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
      ),
    ).rejects.toThrow('CLOUDFLARE_ACCOUNT_ID');
  });

  it('rejects a missing Cloudflare Account ID env var before resolving its content generator config', async () => {
    vi.stubEnv('CLOUDFLARE_API_TOKEN', 'cf-test-token');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', undefined);
    await expect(
      createContentGeneratorConfig(
        mockCfg,
        AuthType.USE_NVIDIA_NIM,
        'cf-test-token',
        undefined,
        undefined,
        CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
      ),
    ).rejects.toThrow('CLOUDFLARE_ACCOUNT_ID environment variable');
  });

  it('rejects a malformed Cloudflare Account ID before resolving its content generator config', async () => {
    vi.stubEnv('CLOUDFLARE_API_TOKEN', 'cf-test-token');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'bad-account-id');
    await expect(
      createContentGeneratorConfig(
        mockCfg,
        AuthType.USE_NVIDIA_NIM,
        'cf-test-token',
        undefined,
        undefined,
        CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
      ),
    ).rejects.toThrow('32-character hexadecimal');
  });

  it('builds the Cloudflare account-scoped inference URL from the Account ID', async () => {
    vi.stubEnv('CLOUDFLARE_API_TOKEN', 'cf-test-token');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', '0123456789abcdef0123456789abcdef');
    const config = await createContentGeneratorConfig(
      mockCfg,
      AuthType.USE_NVIDIA_NIM,
      'cf-test-token',
      undefined,
      undefined,
      CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
    );
    expect(config.provider).toBe(CLOUDFLARE_WORKERS_AI_PROVIDER_ID);
    expect(config.apiKey).toBe('cf-test-token');
    expect(config.baseUrl).toBe(
      'https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/ai/v1',
    );
  });

  it('should configure for NVIDIA NIM using NVIDIA_API_KEY and default base URL', async () => {
    vi.stubEnv('NVIDIA_API_KEY', 'nvapi-env-key');
    const config = await createContentGeneratorConfig(
      mockCfg,
      AuthType.USE_NVIDIA_NIM,
    );
    expect(config.apiKey).toBe('nvapi-env-key');
    expect(config.baseUrl).toBe(NVIDIA_NIM_DEFAULT_BASE_URL);
  });

  it('should prefer explicit apiKey and baseUrl for NVIDIA NIM', async () => {
    vi.stubEnv('NVIDIA_API_KEY', 'nvapi-env-key');
    vi.stubEnv('NVIDIA_NIM_BASE_URL', 'https://nim.env.local/v1');
    const config = await createContentGeneratorConfig(
      mockCfg,
      AuthType.USE_NVIDIA_NIM,
      'nvapi-explicit-key',
      'https://nim.explicit.local/v1',
    );
    expect(config.apiKey).toBe('nvapi-explicit-key');
    expect(config.baseUrl).toBe('https://nim.explicit.local/v1');
  });

  it('should fall back to stored API key when NVIDIA_API_KEY env var is unset', async () => {
    vi.mocked(loadApiKey).mockResolvedValue('nvapi-keychain-key');
    const config = await createContentGeneratorConfig(
      mockCfg,
      AuthType.USE_NVIDIA_NIM,
    );
    expect(config.apiKey).toBe('nvapi-keychain-key');
  });

  it('should ignore unsupported auth types in createContentGeneratorConfig', async () => {
    vi.stubEnv('NVIDIA_API_KEY', 'env-m31a-key');
    const config = await createContentGeneratorConfig(
      mockCfg,
      'm31a-api-key' as unknown as AuthType,
    );
    expect(config.apiKey).toBeUndefined();
  });
});

describe('provider selection', () => {
  const providerMockCfg = {
    getModel: vi.fn().mockReturnValue(NVIDIA_NIM_DEFAULT_MODEL),
    getProxy: vi.fn().mockReturnValue(undefined),
    getClientName: vi.fn().mockReturnValue(undefined),
  } as unknown as Config;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('NVIDIA_API_KEY', '');
    vi.stubEnv('NVIDIA_NIM_BASE_URL', '');
    vi.stubEnv('NVIDIA_NIM_MODEL', '');
    vi.stubEnv('M31A_CUSTOM_HEADERS', '');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('uses NVIDIA NIM when no provider is configured', async () => {
    vi.stubEnv('CLI_VERSION', '1.2.3');
    await createContentGenerator(
      { apiKey: 'nvapi-key', authType: AuthType.USE_NVIDIA_NIM },
      mockConfig,
    );

    expect(NvidiaNimContentGenerator).toHaveBeenCalledWith(
      expect.objectContaining({
        apiKey: 'nvapi-key',
        baseUrl: NVIDIA_NIM_DEFAULT_BASE_URL,
        model: NVIDIA_NIM_DEFAULT_MODEL,
      }),
    );
  });

  it('creates a generic OpenAI-compatible generator for a configured provider', async () => {
    vi.stubEnv('CLI_VERSION', '1.2.3');
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
        }),
        { status: 200 },
      ),
    );
    const generator = await createContentGenerator(
      {
        authType: AuthType.USE_NVIDIA_NIM,
        apiKey: 'custom-key',
        baseUrl: 'https://llm.example.com/v1',
        provider: 'custom',
        providerConfig: {
          id: 'custom',
          baseUrl: 'https://llm.example.com/v1',
          apiKey: 'custom-key',
          model: 'custom-model',
          headers: { 'X-Tenant': 'acme' },
        },
        fetchImpl: fetchMock as unknown as typeof fetch,
      },
      mockConfig,
    );

    // Custom providers must not instantiate the NIM adapter.
    expect(NvidiaNimContentGenerator).not.toHaveBeenCalled();

    const response = await generator.generateContent(
      {
        model: 'auto',
        contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
      },
      'prompt-1',
      'main' as never,
    );
    expect(response.text).toBe('ok');

    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe('https://llm.example.com/v1/chat/completions');
    const headers = init.headers as Record<string, string>;
    expect(headers['Authorization']).toBe('Bearer custom-key');
    expect(headers['X-Tenant']).toBe('acme');
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body['model']).toBe('custom-model');
    expect(body).not.toHaveProperty('chat_template_kwargs');
    expect(body).not.toHaveProperty('reasoning_budget');
    expect(body).not.toHaveProperty('top_k');
  });

  it('resolves the explicit provider id in createContentGeneratorConfig', async () => {
    const config = await createContentGeneratorConfig(
      providerMockCfg,
      AuthType.USE_NVIDIA_NIM,
      'custom-key',
      'https://llm.example.com/v1',
      undefined,
      'custom',
    );

    expect(config.provider).toBe('custom');
    expect(config.providerConfig?.id).toBe('custom');
    expect(config.apiKey).toBe('custom-key');
    expect(config.baseUrl).toBe('https://llm.example.com/v1');
  });
});
