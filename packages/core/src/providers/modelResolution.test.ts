import { describe, expect, it } from 'vitest';
import {
  ModelResolutionError,
  isVirtualModelAlias,
  resolveModelForProvider,
  tryResolveModelForProvider,
} from './modelResolution.js';
import { resolveModel } from '../config/models.js';
import { ModelConfigService } from '../services/modelConfigService.js';
import { DEFAULT_MODEL_CONFIGS } from '../config/defaultModelConfigs.js';
import type { Config } from '../config/config.js';

describe('provider-aware model resolution', () => {
  it('resolves explicit concrete models within the active provider', () => {
    expect(
      resolveModelForProvider('llama-3.3-70b-versatile', {
        providerId: 'groq',
      }),
    ).toEqual({ providerId: 'groq', modelId: 'llama-3.3-70b-versatile' });
    expect(
      resolveModelForProvider('openai/gpt-4o', { providerId: 'openrouter' }),
    ).toEqual({ providerId: 'openrouter', modelId: 'openai/gpt-4o' });
  });

  it('resolves NIM aliases and empty values to the NIM default (legacy)', () => {
    for (const alias of ['auto', 'pro', 'flash', 'flash-lite', '']) {
      expect(
        resolveModelForProvider(alias, { providerId: 'nvidia-nim' }),
      ).toEqual({
        providerId: 'nvidia-nim',
        modelId: 'nvidia/nemotron-3-ultra-550b-a55b',
      });
      // Unspecified provider defaults to NIM for backward compatibility.
      expect(resolveModelForProvider(alias)).toEqual({
        providerId: 'nvidia-nim',
        modelId: 'nvidia/nemotron-3-ultra-550b-a55b',
      });
    }
  });

  it('honors provider-qualified saved selections only for matching provider', () => {
    expect(
      resolveModelForProvider('auto', {
        providerId: 'groq',
        savedSelection: { providerId: 'groq', modelId: 'llama-3.1-8b-instant' },
      }),
    ).toEqual({ providerId: 'groq', modelId: 'llama-3.1-8b-instant' });

    expect(() =>
      resolveModelForProvider('auto', {
        providerId: 'groq',
        savedSelection: {
          providerId: 'nvidia-nim',
          modelId: 'nvidia/nemotron-3-ultra-550b-a55b',
        },
      }),
    ).toThrow(ModelResolutionError);
  });

  it('uses registry-resolved provider model before active model', () => {
    expect(
      resolveModelForProvider('auto', {
        providerId: 'groq',
        providerConfig: { id: 'groq', model: 'llama-3.3-70b-versatile' },
        activeModel: 'llama-3.1-8b-instant',
      }),
    ).toEqual({ providerId: 'groq', modelId: 'llama-3.3-70b-versatile' });
  });

  it('uses documented built-in defaults for OrcaRouter and Cloudflare', () => {
    expect(
      resolveModelForProvider('auto', { providerId: 'orcarouter' }),
    ).toEqual({
      providerId: 'orcarouter',
      modelId: 'orcarouter/auto',
    });
    expect(
      resolveModelForProvider('', { providerId: 'cloudflare-workers-ai' }),
    ).toEqual({
      providerId: 'cloudflare-workers-ai',
      modelId: '@cf/zai-org/glm-4.7-flash',
    });
  });

  it('fails explicitly instead of substituting NIM for providers without a model', () => {
    for (const providerId of [
      'groq',
      'openrouter',
      'tokenrouter',
      'my-custom',
    ]) {
      expect(() => resolveModelForProvider('auto', { providerId })).toThrow(
        ModelResolutionError,
      );
      expect(
        tryResolveModelForProvider('auto', { providerId }),
      ).toBeUndefined();
    }
  });

  it('never resolves a non-NIM alias to a Nemotron model', () => {
    const selection = resolveModelForProvider('flash-lite', {
      providerId: 'tokenrouter',
      activeModel: 'deepseek-chat',
    });
    expect(selection).toEqual({
      providerId: 'tokenrouter',
      modelId: 'deepseek-chat',
    });
    expect(selection.modelId).not.toContain('nemotron');
  });

  it('classifies virtual aliases', () => {
    expect(isVirtualModelAlias('auto')).toBe(true);
    expect(isVirtualModelAlias('')).toBe(true);
    expect(isVirtualModelAlias(undefined)).toBe(true);
    expect(isVirtualModelAlias('llama-3.3-70b-versatile')).toBe(false);
  });
});

describe('resolveModel with provider context', () => {
  function providerConfig(providerId: string, model: string): Partial<Config> {
    return {
      getActiveProvider: () => providerId,
      getProvider: () => providerId,
      getModel: () => 'auto',
      getProviderConfig: () => ({ id: providerId, model }),
      getExperimentalDynamicModelConfiguration: () => false,
      modelConfigService: new ModelConfigService(DEFAULT_MODEL_CONFIGS),
    } as Partial<Config>;
  }

  it('resolves aliases within Groq instead of to Nemotron', () => {
    const config = providerConfig('groq', 'llama-3.3-70b-versatile');
    expect(resolveModel('auto', config as Config)).toBe(
      'llama-3.3-70b-versatile',
    );
    expect(resolveModel('flash-lite', config as Config)).toBe(
      'llama-3.3-70b-versatile',
    );
    expect(resolveModel('llama-3.1-8b-instant', config as Config)).toBe(
      'llama-3.1-8b-instant',
    );
  });

  it('throws for OpenRouter aliases with no configured model', () => {
    const config = providerConfig('openrouter', '');
    expect(() => resolveModel('auto', config as Config)).toThrow(
      ModelResolutionError,
    );
  });

  it('keeps legacy NIM mapping when provider is NIM', () => {
    const config = providerConfig('nvidia-nim', '');
    expect(resolveModel('auto', config as Config)).toBe(
      'nvidia/nemotron-3-ultra-550b-a55b',
    );
  });
});

describe('ModelConfigService provider remap', () => {
  function serviceWithProvider(
    providerId: string,
    providerModel: string,
    activeModel: string,
  ): ModelConfigService {
    const service = new ModelConfigService(DEFAULT_MODEL_CONFIGS);
    service.setProviderModelContextResolver(() => ({
      providerId,
      providerConfig: { id: providerId, model: providerModel },
      activeModel,
    }));
    return service;
  }

  it('remaps internal-role aliases (flash-lite chain) onto the active provider', () => {
    const service = serviceWithProvider(
      'groq',
      'llama-3.3-70b-versatile',
      'llama-3.3-70b-versatile',
    );
    expect(service.getResolvedConfig({ model: 'classifier' }).model).toBe(
      'llama-3.3-70b-versatile',
    );
    expect(
      service.getResolvedConfig({ model: 'chat-compression-default' }).model,
    ).toBe('llama-3.3-70b-versatile');
    expect(service.getResolvedConfig({ model: 'auto' }).model).toBe(
      'llama-3.3-70b-versatile',
    );
  });

  it('does not rewrite explicit concrete models on non-NIM providers', () => {
    const service = serviceWithProvider(
      'openrouter',
      'openai/gpt-4o',
      'openai/gpt-4o',
    );
    expect(
      service.getResolvedConfig({ model: 'nvidia/nemotron-3-ultra-550b-a55b' })
        .model,
    ).toBe('nvidia/nemotron-3-ultra-550b-a55b');
    expect(
      service.getResolvedConfig({ model: 'anthropic/claude-sonnet-4' }).model,
    ).toBe('anthropic/claude-sonnet-4');
  });

  it('keeps legacy NIM behavior when provider is NIM', () => {
    const service = serviceWithProvider('nvidia-nim', '', 'auto');
    expect(service.getResolvedConfig({ model: 'classifier' }).model).toBe(
      'flash-lite',
    );
  });

  it('fails clearly when a non-NIM provider has no model for an internal role', () => {
    const service = serviceWithProvider('groq', '', 'auto');
    expect(() => service.getResolvedConfig({ model: 'classifier' })).toThrow(
      ModelResolutionError,
    );
  });
});
