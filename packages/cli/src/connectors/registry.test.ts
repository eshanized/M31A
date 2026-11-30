import { describe, expect, it, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatConnector, FetchLike } from './types.js';
import { WebhookConnector } from './webhook.js';
import { ConnectorStore } from './store.js';
import {
  ConnectorRegistry,
  createDefaultConnectorRegistry,
  normalizeConnectorName,
} from './registry.js';

function fakeConnector(name: string): ChatConnector {
  return {
    name,
    description: `${name} connector`,
    status: () => 'stopped',
    async start() {},
    async stop() {},
    onMessage: () => () => {},
    async send() {},
  };
}

describe('connector registry', () => {
  it('registers, looks up (case-insensitively), lists and unregisters', () => {
    const registry = new ConnectorRegistry([fakeConnector('Telegram')]);
    expect(normalizeConnectorName('  Slack ')).toBe('slack');
    expect(registry.has('telegram')).toBe(true);
    expect(registry.get(' TeLeGrAm ')?.description).toBe('Telegram connector');
    expect(registry.get('slack')).toBeUndefined();

    registry.register(fakeConnector('slack'));
    expect(registry.list()).toEqual([
      { name: 'Telegram', description: 'Telegram connector' },
      { name: 'slack', description: 'slack connector' },
    ]);
    expect(() => registry.register(fakeConnector('telegram'))).toThrow(
      /already registered/,
    );
    expect(registry.unregister('TELEGRAM')).toBe(true);
    expect(registry.unregister('telegram')).toBe(false);
  });

  it('ships a generic webhook by default and manages lifecycle', async () => {
    const registry = createDefaultConnectorRegistry({
      webhook: { url: 'http://127.0.0.1/hook' },
    });
    expect(registry.list().map((entry) => entry.name)).toEqual(['webhook']);
    await registry.startAll();
    expect(registry.get('webhook')?.status()).toBe('running');
    await registry.stopAll();
    expect(registry.get('webhook')?.status()).toBe('stopped');
  });
});

describe('generic webhook connector', () => {
  it('normalizes inbound payloads and fans them out to subscribers', async () => {
    const webhook = new WebhookConnector({
      url: 'http://127.0.0.1/hook',
      clock: () => 1234,
      idFactory: () => 'm1',
    });
    const received: string[] = [];
    const unsubscribe = webhook.onMessage((message) => {
      received.push(message.text);
    });

    const message = await webhook.receive({
      channel: 'general',
      from: { name: 'alice' },
      message: { text: 'hello hub' },
    });
    expect(message).toEqual({
      id: 'm1',
      channel: 'general',
      sender: 'alice',
      text: 'hello hub',
      timestamp: 1234,
      raw: {
        channel: 'general',
        from: { name: 'alice' },
        message: { text: 'hello hub' },
      },
    });
    expect(received).toEqual(['hello hub']);
    expect(await webhook.receive({ unrelated: true })).toBeUndefined();

    unsubscribe();
    await webhook.receive('second');
    expect(received).toEqual(['hello hub']);
  });

  it('POSTs JSON to the configured URL and reports delivery failures', async () => {
    const calls: Array<{
      url: string;
      body: string;
      headers?: Record<string, string>;
    }> = [];
    const fetchImpl: FetchLike = async (url, init) => {
      calls.push({
        url,
        body: init?.body ?? '',
        headers: init?.headers,
      });
      return { ok: true, status: 200 };
    };
    const webhook = new WebhookConnector({
      url: 'http://127.0.0.1/hook',
      headers: { authorization: 'Bearer token' },
      fetch: fetchImpl,
    });
    await webhook.send({ channel: 'general', text: 'ping' });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('http://127.0.0.1/hook');
    expect(JSON.parse(calls[0]?.body ?? '{}')).toEqual({
      channel: 'general',
      text: 'ping',
    });
    expect(calls[0]?.headers?.['authorization']).toBe('Bearer token');

    const failing = new WebhookConnector({
      url: 'http://127.0.0.1/hook',
      fetch: vi.fn(async () => ({ ok: false, status: 500 })) as FetchLike,
    });
    await expect(failing.send({ channel: 'x', text: 'y' })).rejects.toThrow(
      /500/,
    );
  });

  it('verifies HMAC-SHA256 / Bearer secrets and persists connectors in ConnectorStore', () => {
    const dir = mkdtempSync(join(tmpdir(), 'm31a-conn-store-'));
    try {
      const store = new ConnectorStore(dir);
      store.upsert({
        name: 'alerts',
        url: 'http://127.0.0.1:9999/hook',
        secret: 's3cr3t',
      });

      const reloaded = new ConnectorStore(dir);
      expect(reloaded.list()).toHaveLength(1);
      const registry = reloaded.toRegistry();
      const connector = registry.get('alerts') as WebhookConnector;
      expect(connector.hasSecret()).toBe(true);

      const rawBody = '{"text":"hi"}';
      const sig = createHmac('sha256', 's3cr3t').update(rawBody).digest('hex');
      expect(
        connector.verifyRequest(rawBody, {
          'x-m31a-signature': `sha256=${sig}`,
        }),
      ).toBe(true);
      expect(
        connector.verifyRequest(rawBody, { authorization: 'Bearer s3cr3t' }),
      ).toBe(true);
      expect(
        connector.verifyRequest(rawBody, {
          'x-m31a-signature': 'sha256=wrong',
        }),
      ).toBe(false);

      expect(reloaded.remove('alerts')).toBe(true);
      expect(reloaded.list()).toHaveLength(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
