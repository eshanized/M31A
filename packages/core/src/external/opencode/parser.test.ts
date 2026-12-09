/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { describe, it, expect, vi } from 'vitest';
import {
  normalizeOpenCodeTranscript,
  OpenCodeTranscriptError,
} from './parser.js';
import { OpenCodeClient } from './client.js';

const BASE_SESSION = {
  id: 'ses_fixture_001',
  projectID: 'proj_123',
  title: 'Implement external continuation',
  time: {
    created: 1796750000000,
    updated: 1796750500000,
  },
  location: {
    directory: '/workspace/demo',
  },
  model: {
    id: 'hy4-flash-free',
    providerID: 'opencode',
  },
  outcome: 'failed',
};

describe('OpenCode transcript parser & pagination', () => {
  it('normalizes multi-part assistant responses, tools (completed/running/streaming/error), shell, compaction, system, synthetic, and idle messages', () => {
    const rawMessages = [
      {
        id: 'msg_1',
        type: 'user',
        time: { created: 1796750001000 },
        text: 'Build the parser with secret token sk-secretvalue12345678',
        files: [{ path: 'src/index.ts' }],
        skills: [{ id: 'gravitas', name: 'gravitas' }],
      },
      {
        id: 'msg_2',
        type: 'system',
        time: { created: 1796750002000 },
        text: 'OpenCode internal system prompt text',
      },
      {
        id: 'msg_3',
        type: 'assistant',
        time: { created: 1796750003000, completed: 1796750005000 },
        model: { id: 'hy4-flash-free', providerID: 'opencode' },
        finish: 'tool-calls',
        content: [
          { type: 'reasoning', text: 'HIDDEN_PRIVATE_REASONING_NEVER_LEAK' },
          { type: 'text', text: 'Inspecting files and running tests.' },
          {
            type: 'tool',
            id: 'call_read_1',
            name: 'read',
            state: {
              status: 'completed',
              input: { path: 'src/index.ts', apiKey: 'my-secret-key' },
              content: [{ type: 'text', text: 'export const x = 1;' }],
              metadata: { status: 'completed' },
            },
          },
          {
            type: 'tool',
            id: 'call_bash_2',
            name: 'bash',
            state: {
              status: 'error',
              input: { command: 'npm test' },
              content: [{ type: 'text', text: '1 failing test' }],
              error: 'Command failed with exit code 1',
              metadata: { status: 'error', exit: 1 },
            },
          },
        ],
      },
      {
        id: 'msg_4',
        type: 'shell',
        time: { created: 1796750006000 },
        command: 'git status',
        output: 'M src/index.ts\nAuthorization: Bearer supersecret999',
        exitCode: 0,
      },
      {
        id: 'msg_5',
        type: 'compaction',
        time: { created: 1796750007000 },
        summary: 'Compacted earlier discussion.',
      },
      {
        id: 'msg_6',
        type: 'synthetic',
        time: { created: 1796750008000 },
        text: 'Synthetic resume marker',
      },
      {
        id: 'msg_7',
        type: 'assistant',
        time: { created: 1796750009000 },
        // Streaming / interrupted: missing finish & completed, plus running tool!
        content: [
          { type: 'text', text: 'Starting edit on parser...' },
          {
            type: 'tool',
            id: 'call_edit_3',
            name: 'edit',
            state: {
              status: 'running',
              input: { path: 'src/parser.ts' },
            },
          },
        ],
      },
      {
        id: 'msg_8',
        type: 'idle',
        time: { created: 1796750010000 },
        outcome: 'failed',
        error: {
          type: 'provider.free-limit',
          message: 'Free usage limit reached',
          status: 429,
        },
      },
      {
        id: 'msg_9',
        type: 'custom-future-record',
        time: { created: 1796750011000 },
        text: 'Unknown future payload',
      },
    ];

    const normalized = normalizeOpenCodeTranscript(BASE_SESSION, rawMessages, {
      sourceInstance: 'cli:/usr/bin/opencode',
      discoveryScope: 'global',
      providerVersion: '2.4.6',
    });

    expect(normalized.hasInterruptedTurn).toBe(true);
    expect(normalized.messages).toHaveLength(9);

    // Secrets redacted, hidden reasoning excluded
    expect(normalized.messages[0].text).not.toContain('sk-secretvalue12345678');
    expect(normalized.messages[0].text).toContain('[REDACTED]');
    expect(normalized.messages[0].fileReferences).toContain('src/index.ts');

    const assistant1 = normalized.messages[2];
    expect(assistant1.hasReasoning).toBe(true);
    expect(assistant1.text).not.toContain(
      'HIDDEN_PRIVATE_REASONING_NEVER_LEAK',
    );
    expect(assistant1.text).toBe('Inspecting files and running tests.');
    expect(assistant1.toolActivities).toHaveLength(2);
    expect(assistant1.toolActivities[0].args?.['apiKey']).toBe('[REDACTED]');
    expect(assistant1.toolActivities[1].state).toBe('error');
    expect(assistant1.toolActivities[1].exitCode).toBe(1);

    const shellMsg = normalized.messages[3];
    expect(shellMsg.kind).toBe('shell');
    expect(shellMsg.shellExitCode).toBe(0);
    expect(shellMsg.shellOutput).not.toContain('supersecret999');

    const streamingAssistant = normalized.messages[6];
    expect(streamingAssistant.isStreaming).toBe(true);
    expect(streamingAssistant.isIncomplete).toBe(true);
    expect(streamingAssistant.toolActivities[0].state).toBe('running');

    const unknownMsg = normalized.messages[8];
    expect(unknownMsg.kind).toBe('unknown');
    expect(unknownMsg.text).toBe('Unknown future payload');
    expect(normalized.warnings.length).toBeGreaterThan(0);
  });

  it('supports v1 { info, parts } message shape and sorts chronologically', () => {
    const rawMessages = [
      {
        info: {
          id: 'v1_2',
          role: 'assistant',
          time: { created: 1796750020 },
          finish: 'stop',
        },
        parts: [{ type: 'text', text: 'Second' }],
      },
      {
        info: {
          id: 'v1_1',
          role: 'user',
          time: { created: 1796750010 },
        },
        parts: [{ type: 'text', text: 'First' }],
      },
    ];

    const normalized = normalizeOpenCodeTranscript(BASE_SESSION, rawMessages, {
      sourceInstance: 'opencode-local',
      discoveryScope: 'global',
    });

    expect(normalized.messages.map((m) => m.id)).toEqual(['v1_1', 'v1_2']);
    expect(normalized.messages[0].text).toBe('First');
    expect(normalized.messages[1].text).toBe('Second');
  });

  it('rejects structurally invalid sessions or transcripts with actionable errors', () => {
    expect(() =>
      normalizeOpenCodeTranscript({}, [], {
        sourceInstance: 'opencode-local',
        discoveryScope: 'global',
      }),
    ).toThrow(OpenCodeTranscriptError);

    expect(() =>
      normalizeOpenCodeTranscript(
        BASE_SESSION,
        { notAnArray: true },
        {
          sourceInstance: 'opencode-local',
          discoveryScope: 'global',
        },
      ),
    ).toThrow(OpenCodeTranscriptError);
  });

  it('handles large histories (500+ messages) and detects changed fingerprints', () => {
    const many = Array.from({ length: 600 }, (_, i) => ({
      id: `msg_${i}`,
      type: i % 2 === 0 ? 'user' : 'assistant',
      time: {
        created: 1796750000000 + i * 1000,
        completed: 1796750000500 + i * 1000,
      },
      text: i % 2 === 0 ? `User turn ${i}` : undefined,
      content: i % 2 === 1 ? [{ type: 'text', text: `Reply ${i}` }] : undefined,
      finish: i % 2 === 1 ? 'stop' : undefined,
    }));

    const t1 = normalizeOpenCodeTranscript(BASE_SESSION, many, {
      sourceInstance: 'opencode-local',
      discoveryScope: 'global',
    });
    expect(t1.messages).toHaveLength(600);

    const modified = [...many];
    modified[599] = {
      ...modified[599],
      content: [{ type: 'text', text: 'Reply 599 updated with more details' }],
    };
    const t2 = normalizeOpenCodeTranscript(BASE_SESSION, modified, {
      sourceInstance: 'opencode-local',
      discoveryScope: 'global',
    });
    expect(t2.sourceFingerprint).not.toBe(t1.sourceFingerprint);
  });

  it('paginates GET /api/session/{id}/message with order=asc and cursor, and detects pagination failure', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      expect(url).not.toContain('/context');
      if (url.includes('cursor=c2')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'm3',
                type: 'assistant',
                time: { created: 3 },
                content: [{ type: 'text', text: '3' }],
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          data: [
            { id: 'm1', type: 'user', time: { created: 1 }, text: '1' },
            {
              id: 'm2',
              type: 'assistant',
              time: { created: 2 },
              content: [{ type: 'text', text: '2' }],
            },
          ],
          cursor: { next: 'c2' },
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const client = new OpenCodeClient({
      serverUrl: 'http://127.0.0.1:4096',
      fetchFn: fetchMock,
    });
    const res = await client.getSessionMessages('ses_fixture_001', {
      pageSize: 2,
    });
    expect(res.pageCount).toBe(2);
    expect(res.messages.map((m) => m['id'])).toEqual(['m1', 'm2', 'm3']);

    // Repeated cursor triggers PAGINATION_FAILED
    const loopClient = new OpenCodeClient({
      serverUrl: 'http://127.0.0.1:4096',
      fetchFn: (async () =>
        new Response(
          JSON.stringify({
            data: [{ id: 'm1', type: 'user', time: { created: 1 }, text: '1' }],
            cursor: { next: 'stuck_cursor' },
          }),
          { status: 200 },
        )) as unknown as typeof fetch,
    });
    // Repeated cursor: partial prefix preserved but flagged paginationFailed
    const loopRes = await loopClient.getSessionMessages('ses_fixture_001');
    expect(loopRes.paginationFailed).toBe(true);
    expect(loopRes.paginationError).toContain('repeated cursor');
    expect(loopRes.messages.map((m) => m['id'])).toEqual(['m1']);
  });

  it('produces content-sensitive, deterministic fingerprints (same-length change, tool args/output, key order, missing tool id)', () => {
    const opts = {
      sourceInstance: 'opencode-local',
      discoveryScope: 'global' as const,
      inboxState: 'empty' as const,
    };
    const makeMessages = (overrides: {
      text?: string;
      toolInput?: Record<string, unknown>;
      toolOutput?: string;
    }) => [
      {
        id: 'msg_1',
        type: 'user',
        time: { created: 1796750001000 },
        text: overrides.text ?? 'hello world',
      },
      {
        id: 'msg_2',
        type: 'assistant',
        time: { created: 1796750002000, completed: 1796750003000 },
        finish: 'stop',
        content: [
          {
            type: 'tool',
            // no id/callID: fallback must be deterministic
            name: 'edit',
            state: {
              status: 'completed',
              input: overrides.toolInput ?? { path: 'src/a.ts', old: 'aaa' },
              content: [
                { type: 'text', text: overrides.toolOutput ?? 'output-one' },
              ],
            },
          },
        ],
      },
    ];

    const base = normalizeOpenCodeTranscript(
      BASE_SESSION,
      makeMessages({}),
      opts,
    );
    const again = normalizeOpenCodeTranscript(
      BASE_SESSION,
      makeMessages({}),
      opts,
    );
    expect(again.sourceFingerprint).toBe(base.sourceFingerprint);
    // Missing tool ID produced a stable derived ID in both fetches
    expect(base.messages[1].toolActivities[0].id).toBe('tool-msg_2-part-0');
    expect(again.messages[1].toolActivities[0].id).toBe(
      base.messages[1].toolActivities[0].id,
    );

    // Same-length text change changes fingerprint (old length-only hash missed this)
    const sameLength = normalizeOpenCodeTranscript(
      BASE_SESSION,
      makeMessages({ text: 'hello worle' }),
      opts,
    );
    expect(sameLength.sourceFingerprint).not.toBe(base.sourceFingerprint);

    // Tool argument change changes fingerprint
    const argsChanged = normalizeOpenCodeTranscript(
      BASE_SESSION,
      makeMessages({ toolInput: { path: 'src/a.ts', old: 'aab' } }),
      opts,
    );
    expect(argsChanged.sourceFingerprint).not.toBe(base.sourceFingerprint);

    // Tool output change changes fingerprint
    const outputChanged = normalizeOpenCodeTranscript(
      BASE_SESSION,
      makeMessages({ toolOutput: 'output-two' }),
      opts,
    );
    expect(outputChanged.sourceFingerprint).not.toBe(base.sourceFingerprint);

    // Object key reordering without value changes keeps fingerprint
    const reordered = normalizeOpenCodeTranscript(
      BASE_SESSION,
      makeMessages({ toolInput: { old: 'aaa', path: 'src/a.ts' } }),
      opts,
    );
    expect(reordered.sourceFingerprint).toBe(base.sourceFingerprint);

    // Pending inbox change changes fingerprint
    const withInbox = normalizeOpenCodeTranscript(
      BASE_SESSION,
      makeMessages({}),
      {
        ...opts,
        inboxState: 'complete',
        rawInboxItems: [
          {
            id: 'inb_1',
            sessionID: 'ses_fixture_001',
            time: { created: 1796750009000 },
            type: 'user',
            payload: { text: 'queued request' },
            delivery: 'queue',
          },
        ],
      },
    );
    expect(withInbox.sourceFingerprint).not.toBe(base.sourceFingerprint);
  });

  it('normalizes inbox items (order, dedupe vs delivered, kinds, no attachment data) and defaults inbox to unverified', () => {
    const normalized = normalizeOpenCodeTranscript(
      BASE_SESSION,
      [
        {
          id: 'msg_1',
          type: 'user',
          time: { created: 1796750001000 },
          text: 'delivered request',
        },
      ],
      {
        sourceInstance: 'opencode-local',
        discoveryScope: 'global',
        inboxState: 'complete',
        rawInboxItems: [
          {
            // Already delivered (same ID as a message): must not duplicate
            id: 'msg_1',
            sessionID: 'ses_fixture_001',
            time: { created: 1796750001000 },
            type: 'user',
            payload: { text: 'delivered request' },
            delivery: 'steer',
          },
          {
            id: 'inb_user',
            sessionID: 'ses_fixture_001',
            time: { created: 1796750002000 },
            type: 'user',
            payload: {
              text: 'queued while busy',
              files: [
                {
                  data: 'base64SECRET',
                  mime: 'text/plain',
                  name: 'spec.md',
                },
              ],
            },
            delivery: 'queue',
          },
          {
            id: 'inb_syn',
            sessionID: 'ses_fixture_001',
            time: { created: 1796750003000 },
            type: 'synthetic',
            payload: { text: 'synthetic note' },
            delivery: 'steer',
          },
          {
            id: 'inb_future',
            sessionID: 'ses_fixture_001',
            time: { created: 1796750004000 },
            type: 'future-kind',
            payload: { text: 'future payload text' },
            delivery: 'steer',
          },
        ],
      },
    );

    expect(normalized.inboxState).toBe('complete');
    expect(normalized.pendingInboxItems?.map((i) => i.id)).toEqual([
      'inb_user',
      'inb_syn',
      'inb_future',
    ]);
    expect(normalized.pendingInboxItems?.[0].kind).toBe('user');
    expect(normalized.pendingInboxItems?.[0].text).toBe('queued while busy');
    expect(normalized.pendingInboxItems?.[0].delivery).toBe('queue');
    expect(normalized.pendingInboxItems?.[0].fileReferences).toEqual([
      'spec.md',
    ]);
    expect(JSON.stringify(normalized.pendingInboxItems)).not.toContain(
      'base64SECRET',
    );
    expect(normalized.pendingInboxItems?.[1].kind).toBe('synthetic');
    expect(normalized.pendingInboxItems?.[2].kind).toBe('unknown');

    // No inbox verification supplied: must be `unavailable`, never `empty`
    const unverified = normalizeOpenCodeTranscript(BASE_SESSION, [], {
      sourceInstance: 'opencode-local',
      discoveryScope: 'global',
    });
    expect(unverified.inboxState).toBe('unavailable');
    expect(unverified.transcriptCompleteness).toBe('complete');
  });

  it('bounds HTTP requests by timeout across header and body phases, and classifies statuses', async () => {
    const makeClient = (fetchFn: typeof fetch, timeoutMs = 60) =>
      new OpenCodeClient({
        serverUrl: 'http://127.0.0.1:4096',
        fetchFn,
        requestTimeoutMs: timeoutMs,
      });

    // 1. Server never sends headers (fetch stalls until abort)
    const neverHeaders = makeClient(
      ((_url: unknown, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new Error('AbortError')),
          );
        })) as unknown as typeof fetch,
    );
    await expect(neverHeaders.getSession('s1')).rejects.toMatchObject({
      code: 'SERVER_UNAVAILABLE',
    });

    // 2. Server sends headers but stalls during body transmission
    const stalledBody = makeClient((async (
      _url: unknown,
      init?: RequestInit,
    ) => {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"data":'));
          // never closes: body stalls until the abort fires
          init?.signal?.addEventListener('abort', () => {
            controller.error(new Error('AbortError'));
          });
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as unknown as typeof fetch);
    await expect(stalledBody.getSession('s1')).rejects.toMatchObject({
      code: 'SERVER_UNAVAILABLE',
    });

    // 3. Normal response succeeds
    const ok = makeClient(
      (async () =>
        new Response('{"data":{"id":"s-ok"}}', {
          status: 200,
        })) as unknown as typeof fetch,
    );
    await expect(ok.getSession('s-ok')).resolves.toEqual({ id: 's-ok' });

    // 4. Invalid JSON -> MALFORMED_RESPONSE
    const badJson = makeClient(
      (async () =>
        new Response('{not json', { status: 200 })) as unknown as typeof fetch,
    );
    await expect(badJson.getSession('s1')).rejects.toMatchObject({
      code: 'MALFORMED_RESPONSE',
    });

    // 5. 401/403 -> AUTH_FAILED, 404 -> SESSION_NOT_FOUND
    for (const [status, code] of [
      [401, 'AUTH_FAILED'],
      [403, 'AUTH_FAILED'],
      [404, 'SESSION_NOT_FOUND'],
    ] as const) {
      const c = makeClient(
        (async () =>
          new Response('err', { status })) as unknown as typeof fetch,
      );
      await expect(c.getSession('s1')).rejects.toMatchObject({ code });
    }
  });

  it('fetches and validates the inbox endpoint shape', async () => {
    const client = new OpenCodeClient({
      serverUrl: 'http://127.0.0.1:4096',
      fetchFn: (async (input: RequestInfo | URL) => {
        expect(String(input)).toContain('/api/session/ses_1/inbox');
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'inb_1',
                type: 'user',
                payload: { text: 'hi' },
                delivery: 'queue',
              },
            ],
          }),
          { status: 200 },
        );
      }) as unknown as typeof fetch,
    });
    const res = await client.getSessionInbox('ses_1');
    expect(res.items).toHaveLength(1);
    expect(res.items[0]['id']).toBe('inb_1');

    const malformed = new OpenCodeClient({
      serverUrl: 'http://127.0.0.1:4096',
      fetchFn: (async () =>
        new Response(JSON.stringify({ nope: [] }), {
          status: 200,
        })) as unknown as typeof fetch,
    });
    await expect(malformed.getSessionInbox('ses_1')).rejects.toMatchObject({
      code: 'MALFORMED_RESPONSE',
    });
  });
});
