import { describe, expect, it } from 'vitest';
import { makeFakeConfig } from '../test-utils/config.js';
import { BaseLlmClient } from '../core/baseLlmClient.js';
import type { ContentGenerator } from '../core/contentGenerator.js';

const stubGenerator = {
  generateContent: async () => {
    throw new Error('not used');
  },
  generateContentStream: async () => {
    throw new Error('not used');
  },
  countTokens: async () => ({ totalTokens: 0 }),
  embedContent: async () => ({ embeddings: [{ values: [0.1, 0.2] }] }),
} as unknown as ContentGenerator;

describe('independent embedding configuration', () => {
  it('keeps the legacy NIM embedding default for the default provider', () => {
    const config = makeFakeConfig({});
    expect(config.getEmbeddingProviderId()).toBe('nvidia-nim');
    expect(config.getEmbeddingModel()).toBe('nvidia/nv-embed-v1');
  });

  it('does not leak the NIM embedding model to non-NIM chat providers', () => {
    const config = makeFakeConfig({
      provider: 'groq',
      model: 'llama-3.3-70b-versatile',
    });
    expect(config.getEmbeddingProviderId()).toBe('groq');
    expect(config.getEmbeddingModel()).toBe('');
  });

  it('supports an independent NIM embedding provider for non-NIM chat', () => {
    const config = makeFakeConfig({
      provider: 'groq',
      model: 'llama-3.3-70b-versatile',
      embeddingProvider: 'nvidia-nim',
    });
    expect(config.getEmbeddingProviderId()).toBe('nvidia-nim');
    expect(config.getEmbeddingModel()).toBe('nvidia/nv-embed-v1');
  });

  it('honors an explicitly configured embedding model', () => {
    const config = makeFakeConfig({
      provider: 'groq',
      model: 'llama-3.3-70b-versatile',
      embeddingProvider: 'groq',
      embeddingModel: 'custom-embedding-model',
    });
    expect(config.getEmbeddingModel()).toBe('custom-embedding-model');
  });

  it('fails clearly when embeddings are requested without configuration', async () => {
    const config = makeFakeConfig({
      provider: 'groq',
      model: 'llama-3.3-70b-versatile',
    });
    const client = new BaseLlmClient(stubGenerator, config);
    await expect(client.generateEmbedding(['hello'])).rejects.toThrow(
      /Embeddings are not configured for provider "groq"/,
    );
  });
});
