/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 *
 * Opt-in live OpenCode compatibility test. Disabled unless
 * OPENCODE_LIVE_TEST=1 is set in the environment. When enabled it uses an
 * isolated temporary project plus isolated XDG data/config/cache dirs, so
 * it cannot read (beyond API listing) or modify the user's real OpenCode
 * sessions or credentials. Fixture tests elsewhere are NOT live tests.
 */

import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { OpenCodeClient } from './client.js';
import {
  defaultCommandRunner,
  resolveOpenCodeExecutable,
} from './executable.js';
import { normalizeOpenCodeInboxItems } from './parser.js';

const LIVE_ENABLED = process.env['OPENCODE_LIVE_TEST'] === '1';

describe.skipIf(!LIVE_ENABLED)('OpenCode live compatibility (opt-in)', () => {
  it('creates an isolated session and reads message + inbox shapes via the real CLI', async () => {
    const resolved = resolveOpenCodeExecutable(undefined, {
      platform: process.platform,
      env: process.env,
    });
    const executablePath = resolved.executablePath;
    expect(
      executablePath,
      'opencode executable must be resolvable',
    ).toBeTruthy();

    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'm31a-oc-live-'));
    const projectDir = path.join(root, 'project');
    const xdgData = path.join(root, 'xdg-data');
    const xdgConfig = path.join(root, 'xdg-config');
    const xdgCache = path.join(root, 'xdg-cache');
    for (const dir of [projectDir, xdgData, xdgConfig, xdgCache]) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      XDG_DATA_HOME: xdgData,
      XDG_CONFIG_HOME: xdgConfig,
      XDG_CACHE_HOME: xdgCache,
    };

    try {
      const run = defaultCommandRunner;
      const created = await run(
        executablePath!,
        [
          'api',
          '--standalone',
          'POST',
          '/api/session',
          '-d',
          '{"title":"m31a-live-compat-probe"}',
        ],
        {
          cwd: projectDir,
          timeoutMs: 120_000,
          env,
        },
      );
      const parsed: unknown = JSON.parse(created.stdout.trim());
      const sessionId =
        parsed && typeof parsed === 'object' && 'data' in parsed
          ? (parsed as { data: { id?: unknown } }).data.id
          : (parsed as { id?: unknown }).id;
      expect(typeof sessionId).toBe('string');
      const id = sessionId as string;

      try {
        const client = new OpenCodeClient({
          executablePath,
          cwd: projectDir,
          env,
          requestTimeoutMs: 120_000,
        });

        const session = await client.getSession(id);
        expect(session['id']).toBe(id);

        const messages = await client.getSessionMessages(id);
        expect(Array.isArray(messages.messages)).toBe(true);
        expect(messages.paginationFailed).toBe(false);
        expect(messages.truncatedBySafetyLimit).toBe(false);

        const inbox = await client.getSessionInbox(id);
        expect(Array.isArray(inbox.items)).toBe(true);
        // Fresh session: verified-empty inbox must parse as zero items.
        expect(inbox.items).toHaveLength(0);
        expect(normalizeOpenCodeInboxItems(inbox.items, new Set())).toEqual([]);
      } finally {
        await run(
          executablePath!,
          ['api', '--standalone', 'DELETE', `/api/session/${id}`],
          { cwd: projectDir, timeoutMs: 60_000, env },
        ).catch(() => undefined);
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 300_000);
});
