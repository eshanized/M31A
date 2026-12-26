/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { VERIFY_TOOL_NAME } from '@m31a/core';
import { checkCommand, parseCheckArgs } from './checkCommand.js';
import type { CommandContext } from './types.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('checkCommand', () => {
  it('parses valid args and rejects unknown tokens', () => {
    expect(parseCheckArgs('')).toEqual({
      target: 'test',
      targeted: false,
      json: false,
    });
    expect(parseCheckArgs('typecheck --json')).toEqual({
      target: 'typecheck',
      targeted: false,
      json: true,
    });
    expect(parseCheckArgs('test --targeted')).toEqual({
      target: 'test',
      targeted: true,
      json: false,
    });
    expect(parseCheckArgs('bogus').error).toContain('Unknown /check argument');
  });

  it('returns discovered recipe JSON for /check recipe --json', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'm31a-check-cmd-'));
    tempDirs.push(root);
    fs.writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({ scripts: { test: 'vitest run' } }),
    );
    const context = {
      services: {
        agentContext: {
          config: { getTargetDir: () => root },
        },
      },
    } as unknown as CommandContext;

    const res = await checkCommand.action!(context, 'recipe --json');
    expect(res && res.type === 'message').toBe(true);
    if (res && res.type === 'message') {
      const parsed = JSON.parse(res.content);
      expect(parsed.commands[0].command).toBe('npm test');
    }
  });

  it('schedules the verify tool for runnable categories', async () => {
    const context = { services: {} } as unknown as CommandContext;
    const res = await checkCommand.action!(context, 'all --targeted');
    expect(res).toEqual({
      type: 'tool',
      toolName: VERIFY_TOOL_NAME,
      toolArgs: {
        category: 'all',
        targeted: true,
      },
    });
  });
});
