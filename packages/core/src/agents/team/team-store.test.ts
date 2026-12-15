import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  canonicalJson,
  deserializeTeamState,
  loadTeamState,
  parseTeamState,
  saveTeamState,
  serializeTeamState,
} from './store.js';
import { TEAM_STATE_VERSION, type TeamState } from './types.js';

function makeState(overrides: Partial<TeamState> = {}): TeamState {
  return {
    version: TEAM_STATE_VERSION,
    teamId: 'team_test',
    teamName: 'test',
    leadId: 'lead',
    maxConcurrentRuns: 2,
    members: [{ id: 'lead', role: 'lead', status: 'idle' }],
    tasks: [],
    mailbox: [],
    missionLog: [],
    runs: [],
    counters: { task: 0, message: 0, log: 0, run: 0 },
    ...overrides,
  };
}

describe('team store: canonical serialization', () => {
  it('sorts object keys recursively and omits undefined values', () => {
    expect(
      canonicalJson({
        b: 1,
        a: { d: 2, c: 3 },
        missing: undefined,
        list: [{ z: 1, y: 2 }],
      }),
    ).toBe('{"a":{"c":3,"d":2},"b":1,"list":[{"y":2,"z":1}]}');
  });

  it('normalizes ordering and counters when parsing a snapshot', () => {
    const parsed = parseTeamState(
      makeState({
        tasks: [
          {
            id: 'task_0007',
            title: 'late',
            description: 'd',
            status: 'pending',
            createdBy: 'lead',
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
            dependsOn: [],
          },
          {
            id: 'task_0002',
            title: 'early',
            description: 'd',
            status: 'pending',
            createdBy: 'lead',
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
            dependsOn: [],
          },
        ],
        counters: { task: 1, message: 0, log: 0, run: 0 },
      }),
    );
    expect(parsed.tasks.map((task) => task.id)).toEqual([
      'task_0002',
      'task_0007',
    ]);
    expect(parsed.counters.task).toBe(7);
  });

  it('rejects malformed snapshots', () => {
    expect(() => deserializeTeamState('{not json')).toThrow(
      /Invalid team state: invalid JSON/,
    );
    expect(() =>
      deserializeTeamState(JSON.stringify({ ...makeState(), version: 2 })),
    ).toThrow(/unsupported version 2/);
    expect(() =>
      parseTeamState(
        makeState({
          members: [
            { id: 'lead', role: 'lead', status: 'idle' },
            { id: 'lead', role: 'lead', status: 'idle' },
          ],
        }),
      ),
    ).toThrow(/duplicate id "lead"/);
    expect(() =>
      parseTeamState(
        makeState({
          members: [{ id: 'lead', role: 'teammate', status: 'idle' }],
        }),
      ),
    ).toThrow(/must refer to a member with role "lead"/);
  });

  it('produces identical bytes for equivalent states', () => {
    const state = makeState({ teamName: 'alpha' });
    const first = serializeTeamState(state);
    const second = serializeTeamState(
      JSON.parse(JSON.stringify(state)) as TeamState,
    );
    expect(second).toBe(first);
    expect(serializeTeamState(deserializeTeamState(first))).toBe(first);
    expect(first).toContain('"version":1');
  });
});

describe('team store: atomic file persistence', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'm31a-team-store-test-'),
    );
  });

  afterEach(async () => {
    await fs.promises.rm(tempDir, { recursive: true, force: true });
  });

  it('creates parent directories, writes atomically and reloads', async () => {
    const target = path.join(tempDir, 'nested', 'team.json');
    const state = makeState({
      mailbox: [
        {
          id: 'msg_00001',
          teamId: 'team_test',
          from: 'lead',
          to: 'lead',
          subject: 'note',
          body: 'body',
          sentAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    });
    await saveTeamState(target, state);

    const loaded = await loadTeamState(target);
    // Loading normalizes counters from existing ID suffixes.
    expect(loaded).toEqual(parseTeamState(state));
    const raw = await fs.promises.readFile(target, 'utf8');
    expect(raw).toBe(serializeTeamState(state));

    const files = await fs.promises.readdir(path.dirname(target));
    expect(files).toEqual(['team.json']);

    const updated = makeState({ teamName: 'renamed' });
    await saveTeamState(target, updated);
    expect((await loadTeamState(target)).teamName).toBe('renamed');
  });

  it('propagates read errors for a missing file', async () => {
    await expect(
      loadTeamState(path.join(tempDir, 'missing.json')),
    ).rejects.toThrow();
  });
});


describe('team store: task dependency graph validation', () => {
  const makeTask = (
    id: string,
    dependsOn: string[],
  ): TeamState['tasks'][number] => ({
    id,
    title: id,
    description: id,
    status: 'pending',
    createdBy: 'lead',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    dependsOn,
  });

  it('rejects cycles in persisted task graphs', () => {
    expect(() =>
      parseTeamState(
        makeState({
          tasks: [
            makeTask('task_0001', ['task_0002']),
            makeTask('task_0002', ['task_0001']),
          ],
        }),
      ),
    ).toThrow(/task dependency cycle detected/);

    expect(() =>
      parseTeamState(
        makeState({
          tasks: [
            makeTask('task_0001', ['task_0002']),
            makeTask('task_0002', ['task_0003']),
            makeTask('task_0003', ['task_0001']),
          ],
        }),
      ),
    ).toThrow(/task dependency cycle detected/);
  });

  it('continues to accept genuinely missing dependency IDs', () => {
    expect(() =>
      parseTeamState(
        makeState({
          tasks: [makeTask('task_0001', ['task_9999'])],
        }),
      ),
    ).not.toThrow();
  });
});


describe('team store: numeric scheduler validation', () => {
  it('rejects unsafe persisted concurrency and run priority values', () => {
    expect(() =>
      parseTeamState(
        makeState({ maxConcurrentRuns: Number.MAX_SAFE_INTEGER + 1 }),
      ),
    ).toThrow(/maxConcurrentRuns must be a safe integer/);

    expect(() =>
      parseTeamState(
        makeState({
          runs: [
            {
              id: 'run_00001',
              agentId: 'lead',
              status: 'queued',
              message: 'invalid priority',
              priority: Number.MAX_SAFE_INTEGER + 1,
              createdAt: '2026-01-01T00:00:00.000Z',
            },
          ],
          counters: { task: 0, message: 0, log: 0, run: 1 },
        }),
      ),
    ).toThrow(/runs\[0\]\.priority must be a safe integer/);
  });
});
