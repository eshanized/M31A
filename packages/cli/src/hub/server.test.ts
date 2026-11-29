import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import type { RawData } from 'ws';
import { discoverHub, readHubLock } from './lock.js';
import { HubServer } from './server.js';

const TEST_ROOT = existsSync('/tmp/opencode') ? '/tmp/opencode' : tmpdir();

type Json = Record<string, unknown>;

function waitForMessage(
  socket: WebSocket,
  predicate: (message: Json) => boolean,
  timeoutMs = 3000,
): Promise<Json> {
  return new Promise<Json>((resolve, reject) => {
    const onMessage = (raw: RawData) => {
      try {
        const message = JSON.parse(raw.toString()) as Json;
        if (predicate(message)) {
          cleanup();
          resolve(message);
        }
      } catch {
        // Ignore non-JSON frames while waiting for the expected response.
      }
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('timed out waiting for websocket message'));
    }, timeoutMs);
    function cleanup(): void {
      clearTimeout(timer);
      socket.off('message', onMessage);
      socket.off('error', onError);
    }
    socket.on('message', onMessage);
    socket.on('error', onError);
  });
}

function openSocket(endpoint: string): Promise<WebSocket> {
  return new Promise<WebSocket>((resolve, reject) => {
    const socket = new WebSocket(endpoint);
    const timer = setTimeout(
      () => reject(new Error('websocket open timeout')),
      3000,
    );
    socket.once('open', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

describe('local hub server', () => {
  let dataDir: string;
  let server: HubServer | undefined;
  const sockets: WebSocket[] = [];

  beforeEach(() => {
    dataDir = mkdtempSync(join(TEST_ROOT, 'm31a-hub-server-'));
  });

  afterEach(async () => {
    for (const socket of sockets.splice(0)) {
      socket.terminate();
    }
    if (server) {
      await server.stop();
      server = undefined;
    }
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('serves health over HTTP, publishes a lock, and releases it on stop', async () => {
    server = new HubServer({ dataDir, port: 0 });
    const runtime = await server.start();
    expect(runtime.port).toBeGreaterThan(0);

    const discovered = discoverHub({ dataDir });
    expect(discovered?.port).toBe(runtime.port);
    expect(readHubLock(runtime.lockPath)?.claimId).toBe(
      runtime.lockInfo.claimId,
    );

    const response = await fetch(`${runtime.httpEndpoint}/health`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as Json;
    expect(body['status']).toBe('ok');
    expect(body['sessionCount']).toBe(0);

    await server.stop();
    server = undefined;
    expect(discoverHub({ dataDir })).toBeUndefined();
  });

  it('fans session events out to every attached client', async () => {
    server = new HubServer({ dataDir, port: 0 });
    const runtime = await server.start();

    const clientA = await openSocket(runtime.endpoint);
    const clientB = await openSocket(runtime.endpoint);
    sockets.push(clientA, clientB);

    clientA.send(
      JSON.stringify({
        type: 'client.register',
        clientId: 'cli-a',
        requestId: 'ra',
      }),
    );
    clientB.send(
      JSON.stringify({
        type: 'client.register',
        clientId: 'cli-b',
        requestId: 'rb',
      }),
    );
    await waitForMessage(
      clientA,
      (m) => m['type'] === 'client.registered' && m['requestId'] === 'ra',
    );
    await waitForMessage(
      clientB,
      (m) => m['type'] === 'client.registered' && m['requestId'] === 'rb',
    );

    const createdPromise = waitForMessage(
      clientA,
      (m) => m['type'] === 'session.created' && m['requestId'] === 'c1',
    );
    clientA.send(
      JSON.stringify({
        type: 'session.create',
        sessionId: 's1',
        prompt: 'do work',
        requestId: 'c1',
      }),
    );
    const created = await createdPromise;
    const session = created['session'] as Json;
    expect(session['id']).toBe('s1');

    const attachedPromise = waitForMessage(
      clientB,
      (m) => m['type'] === 'session.attached' && m['requestId'] === 'a1',
    );
    clientB.send(
      JSON.stringify({
        type: 'session.attach',
        sessionId: 's1',
        requestId: 'a1',
      }),
    );
    await attachedPromise;

    const fanoutPromise = waitForMessage(
      clientB,
      (m) =>
        m['type'] === 'session.event' &&
        (m['event'] as Json)?.['type'] === 'text.delta',
    );
    clientA.send(
      JSON.stringify({
        type: 'event.publish',
        sessionId: 's1',
        event: { type: 'text.delta', payload: { text: 'hello' } },
        requestId: 'p1',
      }),
    );
    const fanout = await fanoutPromise;
    const event = fanout['event'] as Json;
    expect(event['type']).toBe('text.delta');
    expect(event['payload']).toEqual({ text: 'hello' });
    expect(event['source']).toBe('cli-a');
    expect(server.sessions.get('s1')?.events).toHaveLength(1);

    const sessionsResponse = await fetch(`${runtime.httpEndpoint}/sessions`);
    const sessionsBody = (await sessionsResponse.json()) as {
      sessions: Json[];
    };
    expect(sessionsBody.sessions[0]?.['attachedClients']).toEqual([
      'cli-a',
      'cli-b',
    ]);
    expect(sessionsBody.sessions[0]?.['eventCount']).toBe(1);
  });
});
