import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ModelCatalogueCache } from './cache.js';
import { ModelCatalogueService } from './service.js';
import {
  GROQ_PROVIDER_ID,
  NVIDIA_NIM_PROVIDER_ID,
  OPENROUTER_PROVIDER_ID,
  CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
} from '../types.js';

describe('ModelCatalogueCache & ModelCatalogueService', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'm31a-cat-'));
  });

  afterEach(async () => {
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
  });


  it('reports Cloudflare as not configured when its Account ID is missing and does not fetch', async () => {
    const fetchMock = vi.fn();
    const cache = new ModelCatalogueCache({
      cacheDir: tmpDir,
      ttlMs: 300_000,
    });
    const service = new ModelCatalogueService({
      env: { CLOUDFLARE_API_TOKEN: 'cf-test-token' },
      cache,
      fetchImpl: fetchMock as unknown as typeof fetch,
      skipCredentialStorage: true,
    });

    const snapshot = await service.getProviderModels(
      CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
    );

    expect(snapshot.status).toBe('not_configured');
    expect(snapshot.error).toMatchObject({
      code: 'missing_account_id',
      message: expect.stringContaining('CLOUDFLARE_ACCOUNT_ID'),
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects malformed Cloudflare Account IDs before model discovery', async () => {
    const fetchMock = vi.fn();
    const service = new ModelCatalogueService({
      env: {
        CLOUDFLARE_API_TOKEN: 'cf-test-token',
        CLOUDFLARE_ACCOUNT_ID: 'not-valid',
      },
      cacheDir: tmpDir,
      fetchImpl: fetchMock as unknown as typeof fetch,
      skipCredentialStorage: true,
    });

    const snapshot = await service.getProviderModels(
      CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
    );

    expect(snapshot.status).toBe('not_configured');
    expect(snapshot.error?.message).toContain('32-character hexadecimal');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('caches provider catalogues independently without storing secrets and respects TTL + force refresh', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [{ id: 'llama-3.3-70b-versatile', owned_by: 'Meta' }],
          }),
          { status: 200, headers: { etag: '"groq-1"' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [
              { id: 'llama-3.3-70b-versatile', owned_by: 'Meta' },
              { id: 'openai/gpt-oss-120b', owned_by: 'OpenAI' },
            ],
          }),
          { status: 200, headers: { etag: '"groq-2"' } },
        ),
      );

    const cache = new ModelCatalogueCache({
      cacheDir: tmpDir,
      ttlMs: 300_000,
    });
    const service = new ModelCatalogueService({
      env: { GROQ_API_KEY: 'gsk_secret_never_cached' },
      cache,
      fetchImpl: fetchMock as unknown as typeof fetch,
      skipCredentialStorage: true,
    });

    const first = await service.getProviderModels(GROQ_PROVIDER_ID);
    expect(first.status).toBe('connected');
    expect(first.models.map((m) => m.id)).toEqual(['llama-3.3-70b-versatile']);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Ensure cached JSON on disk does not contain API keys
    const rawCacheFile = await fs.promises.readFile(
      path.join(tmpDir, 'groq.json'),
      'utf8',
    );
    expect(rawCacheFile).not.toContain('gsk_secret_never_cached');
    expect(rawCacheFile).toContain('llama-3.3-70b-versatile');

    // Second call within TTL hits cache without HTTP request
    const cached = await service.getProviderModels(GROQ_PROVIDER_ID);
    expect(cached.fromCache).toBe(true);
    expect(cached.isStale).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Forced refresh sends If-None-Match and updates cache
    const refreshed = await service.refreshProvider(GROQ_PROVIDER_ID);
    expect(refreshed.models.map((m) => m.id)).toEqual([
      'llama-3.3-70b-versatile',
      'openai/gpt-oss-120b',
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const secondHeaders = (fetchMock.mock.calls[1] as [string, RequestInit])[1]
      .headers as Record<string, string>;
    expect(secondHeaders['If-None-Match']).toBe('"groq-1"');
  });

  it('handles 304 Not Modified and deduplicates concurrent in-flight requests', async () => {
    let resolveFetch!: (res: Response) => void;
    const pendingFetch = new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    });

    const fetchMock = vi
      .fn()
      .mockReturnValueOnce(pendingFetch)
      .mockResolvedValueOnce(
        new Response(null, { status: 304, headers: { etag: '"nim-etag"' } }),
      );

    const cache = new ModelCatalogueCache({
      cacheDir: tmpDir,
      ttlMs: 1000,
    });
    const service = new ModelCatalogueService({
      env: { NVIDIA_API_KEY: 'nvapi-test' },
      cache,
      fetchImpl: fetchMock as unknown as typeof fetch,
      skipCredentialStorage: true,
    });

    const p1 = service.getProviderModels(NVIDIA_NIM_PROVIDER_ID);
    const p2 = service.getProviderModels(NVIDIA_NIM_PROVIDER_ID);
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    resolveFetch(
      new Response(
        JSON.stringify({
          data: [{ id: 'nvidia/nemotron-3-ultra-550b-a55b' }],
        }),
        { status: 200, headers: { etag: '"nim-etag"' } },
      ),
    );
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.models).toHaveLength(1);
    expect(r2.models).toHaveLength(1);

    // Force refresh receives 304 Not Modified and keeps cached models fresh
    const notMod = await service.refreshProvider(NVIDIA_NIM_PROVIDER_ID);
    expect(notMod.status).toBe('connected');
    expect(notMod.isStale).toBe(false);
    expect(notMod.models.map((m) => m.id)).toEqual([
      'nvidia/nemotron-3-ultra-550b-a55b',
    ]);
  });

  it('preserves stale cache on network outage and isolates per-provider failures in getAllProviderModels', async () => {
    const cache = new ModelCatalogueCache({
      cacheDir: tmpDir,
      ttlMs: 0, // Always expired so live fetch is attempted
    });
    await cache.write(
      GROQ_PROVIDER_ID,
      [
        {
          id: 'llama-3.3-70b-versatile',
          providerId: GROQ_PROVIDER_ID,
          capabilities: {},
          status: 'active',
          availability: 'live',
          discoveredAt: 1700000000000,
        },
      ],
      { fetchedAt: 1700000000000 },
    );

    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('groq.com')) {
        throw new Error('ECONNREFUSED');
      }
      if (url.includes('openrouter.ai')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'openai/gpt-4.1-mini',
                name: 'GPT-4.1 Mini',
                architecture: {
                  input_modalities: ['text'],
                  output_modalities: ['text'],
                },
                pricing: { prompt: '0.0000004', completion: '0.0000016' },
                supported_parameters: ['tools'],
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response('Unauthorized', { status: 401 });
    });

    const service = new ModelCatalogueService({
      env: {
        NVIDIA_API_KEY: '', // Missing -> not_configured
        GROQ_API_KEY: 'gsk-offline',
        OPENROUTER_API_KEY: 'sk-or-ok',
      },
      cache,
      fetchImpl: fetchMock as unknown as typeof fetch,
      skipCredentialStorage: true,
    });

    const snapshots = await service.getAllProviderModels({
      forceRefresh: true,
    });

    const nim = snapshots.find((s) => s.providerId === NVIDIA_NIM_PROVIDER_ID)!;
    expect(nim.status).toBe('not_configured');
    expect(nim.models).toEqual([]);

    const groq = snapshots.find((s) => s.providerId === GROQ_PROVIDER_ID)!;
    expect(groq.status).toBe('stale');
    expect(groq.isStale).toBe(true);
    expect(groq.fromCache).toBe(true);
    expect(groq.fetchedAt).toBe(1700000000000);
    expect(groq.models.map((m) => m.id)).toEqual(['llama-3.3-70b-versatile']);
    expect(groq.error?.code).toBe('network_error');

    // Disk cache must NOT be deleted by temporary failure
    const stillOnDisk = await cache.read(GROQ_PROVIDER_ID);
    expect(stillOnDisk?.models).toHaveLength(1);

    const openrouter = snapshots.find(
      (s) => s.providerId === OPENROUTER_PROVIDER_ID,
    )!;
    expect(openrouter.status).toBe('connected');
    expect(openrouter.models.map((m) => m.id)).toEqual(['openai/gpt-4.1-mini']);
  });
});
