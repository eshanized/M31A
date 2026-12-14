/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { describe, expect, it, vi } from 'vitest';
import { OpenCodeClient, type OpenCodeClientOptions } from './client.js';

function makeClient(
  fetchFn: typeof fetch,
  options: Pick<OpenCodeClientOptions, 'executablePath' | 'runCommand'> = {},
) {
  return new OpenCodeClient({
    serverUrl: 'http://127.0.0.1:49991',
    fetchFn,
    executablePath: options.executablePath,
    runCommand: options.runCommand,
  });
}

describe('OpenCode session-list pagination completeness', () => {
  it('marks the result incomplete when maxPages is reached with another cursor', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ data: [{ id: 'one' }], cursor: { next: 'page-2' } }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ data: [{ id: 'two' }], cursor: { next: 'page-3' } }),
          { status: 200 },
        ),
      ) as unknown as typeof fetch;

    const result = await makeClient(fetchFn).listSessions({
      limitPerPage: 1,
      maxPages: 2,
    });

    expect(result.sessions.map((session) => session['id'])).toEqual([
      'one',
      'two',
    ]);
    expect(result).toMatchObject({
      incomplete: true,
      truncatedBySafetyLimit: true,
      paginationFailed: false,
      paginationRepeatedCursor: false,
    });
    expect(result.warnings.join(' ')).toContain('2-page safety limit');
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('does not warn when the final page has no next cursor', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ data: [{ id: 'one' }], cursor: { next: 'page-2' } }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: [{ id: 'two' }], cursor: {} }), {
          status: 200,
        }),
      ) as unknown as typeof fetch;

    const result = await makeClient(fetchFn).listSessions({
      limitPerPage: 1,
      maxPages: 2,
    });

    expect(result).toMatchObject({
      incomplete: false,
      truncatedBySafetyLimit: false,
      paginationFailed: false,
      paginationRepeatedCursor: false,
    });
    expect(result.warnings).toEqual([]);
  });

  it('distinguishes a repeated cursor from reaching the safety limit', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ data: [{ id: 'one' }], cursor: { next: 'page-2' } }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ data: [{ id: 'two' }], cursor: { next: 'page-2' } }),
          { status: 200 },
        ),
      ) as unknown as typeof fetch;

    const result = await makeClient(fetchFn).listSessions({
      limitPerPage: 1,
      maxPages: 5,
    });

    expect(result).toMatchObject({
      incomplete: true,
      truncatedBySafetyLimit: false,
      paginationFailed: false,
      paginationRepeatedCursor: true,
    });
    expect(result.warnings.join(' ')).toContain('duplicate cursor');
  });

  it('retains earlier pages and marks the result incomplete when a later page fails', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ data: [{ id: 'one' }], cursor: { next: 'page-2' } }),
          { status: 200 },
        ),
      )
      .mockRejectedValueOnce(
        new Error('ECONNRESET while retrieving page two'),
      ) as unknown as typeof fetch;

    const result = await makeClient(fetchFn).listSessions({
      limitPerPage: 1,
      maxPages: 5,
    });

    expect(result.sessions.map((session) => session['id'])).toEqual(['one']);
    expect(result).toMatchObject({
      incomplete: true,
      truncatedBySafetyLimit: false,
      paginationFailed: true,
      paginationRepeatedCursor: false,
    });
    expect(result.paginationError).toContain('ECONNRESET');
    expect(result.warnings.join(' ')).toContain('page 2 failed');
  });

  it('reports the project CLI fallback 100-session cap explicitly', async () => {
    const items = Array.from({ length: 100 }, (_, index) => ({
      id: `session-${index}`,
    }));
    const runCommand: NonNullable<OpenCodeClientOptions['runCommand']> = async (
      _command,
      args,
    ) => {
      if (args[0] === 'api') {
        throw new Error('API transport unavailable');
      }
      return { stdout: JSON.stringify(items), stderr: '' };
    };
    const fetchFn = vi.fn(async () => {
      throw new Error('API unavailable');
    }) as unknown as typeof fetch;

    const result = await makeClient(fetchFn, {
      executablePath: '/usr/bin/opencode',
      runCommand,
    }).listSessions();

    expect(result.sessions).toHaveLength(100);
    expect(result).toMatchObject({
      discoveryScope: 'project',
      incomplete: true,
      truncatedBySafetyLimit: true,
      paginationFailed: false,
      paginationRepeatedCursor: false,
    });
    expect(result.warnings.join(' ')).toContain('capped at 100 sessions');
  });
});
