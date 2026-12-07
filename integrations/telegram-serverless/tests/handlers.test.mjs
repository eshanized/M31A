import { beforeEach, describe, expect, it, vi } from 'vitest';

const tables = new Map();
const sentMessages = [];
const editedMessages = [];
const answeredCallbacks = [];
let fetchHandler = async () => ({
  ok: true,
  status: 200,
  json: async () => ({ ok: true }),
});
let throwOnDuplicateInsert = false;
let throwOnAnswerCallback = false;
let throwOnEditMessage = false;

function getRows(tableDef) {
  const name = tableDef.__tableName;
  if (!tables.has(name)) {
    tables.set(name, []);
  }
  return tables.get(name);
}

function matchesCondition(row, cond) {
  if (!cond) {
    return true;
  }
  switch (cond.op) {
    case 'eq':
      return row[cond.col] === cond.val;
    case 'gt':
      return row[cond.col] > cond.val;
    case 'lt':
      return row[cond.col] < cond.val;
    case 'lte':
      return row[cond.col] <= cond.val;
    case 'isNotNull':
      return row[cond.col] !== null && row[cond.col] !== undefined;
    case 'inArray':
      return cond.vals.includes(row[cond.col]);
    case 'notInArray':
      return !cond.vals.includes(row[cond.col]);
    case 'and':
      return cond.conds.every((c) => matchesCondition(row, c));
    case 'or':
      return cond.conds.some((c) => matchesCondition(row, c));
    default:
      return row[cond.col] === cond.val;
  }
}

function applyColumnDefaults(tableDef, row) {
  const out = { ...row };
  for (const [key, col] of Object.entries(tableDef)) {
    if (key.startsWith('__') || !col || typeof col !== 'object') {
      continue;
    }
    if (out[key] === undefined && 'defaultVal' in col) {
      out[key] = col.defaultVal;
    }
  }
  return out;
}

vi.mock('sdk', () => ({
  api: {
    sendMessage: vi.fn(async (params) => {
      sentMessages.push(params);
      return { message_id: sentMessages.length };
    }),
    editMessageText: vi.fn(async (params) => {
      if (throwOnEditMessage) {
        throw new Error('edit failed');
      }
      editedMessages.push(params);
      return { message_id: params.message_id };
    }),
    answerCallbackQuery: vi.fn(async (params) => {
      if (throwOnAnswerCallback) {
        throw new Error('answer failed');
      }
      answeredCallbacks.push(params);
      return true;
    }),
  },
  fetch: vi.fn(async (url, init) => fetchHandler(url, init)),
  db: {
    select(projection) {
      return {
        from(tableDef) {
          let cond = null;
          let limitCount = Infinity;
          const query = {
            where(c) {
              cond = c;
              return query;
            },
            limit(n) {
              limitCount = n;
              return query;
            },
            async get() {
              const rows = getRows(tableDef);
              const found = rows.find((r) => matchesCondition(r, cond));
              return found ? { ...found } : undefined;
            },
            async all() {
              const rows = getRows(tableDef)
                .filter((r) => matchesCondition(r, cond))
                .slice(0, limitCount);
              if (!projection) {
                return rows.map((r) => ({ ...r }));
              }
              return rows.map((r) => {
                const projected = {};
                for (const [alias, col] of Object.entries(projection)) {
                  projected[alias] = r[col.propKey];
                }
                return projected;
              });
            },
          };
          return query;
        },
      };
    },
    insert(tableDef) {
      return {
        values(row) {
          let conflictSpec = null;
          let ignoreConflict = false;
          let shouldReturn = false;
          const builder = {
            onConflictDoUpdate(spec) {
              conflictSpec = spec;
              return builder;
            },
            onConflictDoNothing() {
              ignoreConflict = true;
              return builder;
            },
            returning() {
              shouldReturn = true;
              return builder;
            },
            async run() {
              if (throwOnDuplicateInsert && !ignoreConflict) {
                throw new Error('UNIQUE constraint failed');
              }
              const rows = getRows(tableDef);
              const normalized = applyColumnDefaults(tableDef, row);
              const pkCol = tableDef.__pk;
              const existingIdx = pkCol
                ? rows.findIndex((r) => r[pkCol] === normalized[pkCol])
                : -1;
              if (existingIdx >= 0) {
                if (conflictSpec) {
                  rows[existingIdx] = {
                    ...rows[existingIdx],
                    ...conflictSpec.set,
                  };
                  return shouldReturn
                    ? [{ ...rows[existingIdx] }]
                    : { changes: 1 };
                }
                if (ignoreConflict) {
                  return shouldReturn ? [] : { changes: 0 };
                }
                throw new Error('UNIQUE constraint failed');
              }
              rows.push(normalized);
              return shouldReturn ? [{ ...normalized }] : { changes: 1 };
            },
          };
          return builder;
        },
      };
    },
    update(tableDef) {
      return {
        set(updates) {
          let cond = null;
          let shouldReturn = false;
          const builder = {
            where(c) {
              cond = c;
              return builder;
            },
            returning() {
              shouldReturn = true;
              return builder;
            },
            async run() {
              const rows = getRows(tableDef);
              const updatedRows = [];
              for (let i = 0; i < rows.length; i += 1) {
                if (matchesCondition(rows[i], cond)) {
                  rows[i] = { ...rows[i], ...updates };
                  updatedRows.push({ ...rows[i] });
                }
              }
              return shouldReturn
                ? updatedRows
                : { changes: updatedRows.length };
            },
          };
          return builder;
        },
      };
    },
    delete(tableDef) {
      let cond = null;
      return {
        where(c) {
          cond = c;
          return this;
        },
        async run() {
          const rows = getRows(tableDef);
          const kept = rows.filter((r) => !matchesCondition(r, cond));
          const removed = rows.length - kept.length;
          tables.set(tableDef.__tableName, kept);
          return { changes: removed };
        },
      };
    },
  },
}));

vi.mock('sdk/db', () => {
  const makeColumn = (propKey) => ({
    propKey,
    primaryKey() {
      this.isPk = true;
      return this;
    },
    notNull() {
      return this;
    },
    default(val) {
      this.defaultVal = val;
      return this;
    },
  });
  return {
    table(name, cols) {
      const def = { __tableName: name };
      for (const [jsProp, col] of Object.entries(cols)) {
        col.propKey = jsProp;
        def[jsProp] = col;
        if (col.isPk) {
          def.__pk = jsProp;
        }
      }
      return def;
    },
    index: () => ({ on: () => ({}) }),
    integer: () => makeColumn(),
    text: () => makeColumn(),
    eq: (col, val) => ({ op: 'eq', col: col.propKey, val }),
    gt: (col, val) => ({ op: 'gt', col: col.propKey, val }),
    lt: (col, val) => ({ op: 'lt', col: col.propKey, val }),
    lte: (col, val) => ({ op: 'lte', col: col.propKey, val }),
    isNotNull: (col) => ({ op: 'isNotNull', col: col.propKey }),
    inArray: (col, vals) => ({ op: 'inArray', col: col.propKey, vals }),
    notInArray: (col, vals) => ({ op: 'notInArray', col: col.propKey, vals }),
    and: (...conds) => ({ op: 'and', conds }),
    or: (...conds) => ({ op: 'or', conds }),
  };
});

const mockConfig = {
  GATEWAY_URL: 'https://gateway.example.test/',
  GATEWAY_SECRET: 'test-secret-0123456789abcdef',
  REQUEST_TIMEOUT_MS: 5000,
};

vi.mock('../tgcloud/lib/config.js', () => mockConfig);
vi.mock('../tgcloud/lib/config.example.js', () => mockConfig);

const { default: handleMessage } = await import(
  '../tgcloud/handlers/message.js'
);
const { default: handleCallbackQuery } = await import(
  '../tgcloud/handlers/callback_query.js'
);
const {
  parseTelegramCommand,
  truncateTelegramMessage,
  splitTelegramMessage,
  formatWorkspaceList,
  parseApprovalCallbackData,
  parseUiCallbackData,
} = await import('../tgcloud/lib/commands.js');
const { callGateway } = await import('../tgcloud/lib/gateway.js');
const { resetCleanupThrottleForTests } = await import(
  '../tgcloud/lib/updates.js'
);

function makePrivateMsg(text, updateId, userId = 1001) {
  return [
    {
      chat: { id: userId, type: 'private' },
      from: { id: userId, is_bot: false, first_name: 'Dev' },
      text,
    },
    { update: { update_id: updateId } },
  ];
}

describe('Telegram Serverless handlers', () => {
  beforeEach(() => {
    tables.clear();
    resetCleanupThrottleForTests();
    sentMessages.length = 0;
    editedMessages.length = 0;
    answeredCallbacks.length = 0;
    throwOnDuplicateInsert = false;
    throwOnAnswerCallback = false;
    throwOnEditMessage = false;
    mockConfig.GATEWAY_URL = 'https://gateway.example.test/';
    mockConfig.GATEWAY_SECRET = 'test-secret-0123456789abcdef';
    mockConfig.REQUEST_TIMEOUT_MS = 5000;
  });

  it('covers command helpers, gateway config/timeout/json errors, and message edge cases', async () => {
    expect(parseTelegramCommand(null)).toEqual({ type: 'empty' });
    expect(truncateTelegramMessage('hello', 100)).toBe('hello');
    expect(truncateTelegramMessage('x'.repeat(200), 50)).toContain(
      '[output truncated]',
    );
    expect(splitTelegramMessage('')).toEqual(['(empty)']);
    expect(splitTelegramMessage('x'.repeat(20_000), 1000)).toHaveLength(4);
    expect(formatWorkspaceList([], null)).toContain('No authorized workspaces');
    expect(parseApprovalCallbackData(123)).toBeNull();
    expect(parseApprovalCallbackData('x'.repeat(70))).toBeNull();

    // Unconfigured gateway
    mockConfig.GATEWAY_URL = 'https://replace-with-your-gateway.example.com';
    const notCfg = await callGateway('GET', '/v1/health');
    expect(notCfg.ok).toBe(false);
    expect(notCfg.status).toBe(500);
    mockConfig.GATEWAY_URL = 'https://gateway.example.test/';

    // Response json() throws + error message extraction
    fetchHandler = async () => ({
      ok: false,
      status: 502,
      json: async () => {
        throw new Error('bad json');
      },
    });
    const badJson = await callGateway('GET', '/v1/health');
    expect(badJson.status).toBe(502);

    // AbortController absent fallback
    const origAbort = globalThis.AbortController;
    // @ts-expect-error testing missing AbortController
    globalThis.AbortController = undefined;
    fetchHandler = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
    });
    expect((await callGateway('GET', '/v1/health')).ok).toBe(true);
    globalThis.AbortController = origAbort;

    // Missing message/from/bot ignored
    await handleMessage(null, {});
    await handleMessage(
      {
        chat: { id: 1, type: 'private' },
        from: { id: 1, is_bot: true },
        text: '/start',
      },
      { update: { update_id: 1 } },
    );
    expect(sentMessages).toHaveLength(0);

    // Empty text & plain text before pairing
    await handleMessage(...makePrivateMsg('   ', 2));
    expect(sentMessages.at(-1).text).toContain('Send a text prompt');
    await handleMessage(...makePrivateMsg('hello world', 3));
    expect(sentMessages.at(-1).text).toContain('not paired');

    // /pair without code
    await handleMessage(...makePrivateMsg('/pair', 4));
    expect(sentMessages.at(-1).text).toContain('Usage: /pair');

    // Without updateId (no deduplication error)
    await handleMessage(...makePrivateMsg('/help', undefined));
    expect(sentMessages.at(-1).text).toContain(
      'M31A Remote Assistant Commands',
    );
  });

  it('supports full command lifecycle, error branches, and disconnect', async () => {
    let gatewayMode = 'ok';
    fetchHandler = async (url, init) => {
      const parsedUrl = new URL(url);
      const body = init?.body ? JSON.parse(init.body) : undefined;

      if (gatewayMode === 'fail_500') {
        return {
          ok: false,
          status: 500,
          json: async () => ({ message: 'Server error' }),
        };
      }

      if (parsedUrl.pathname === '/v1/pair') {
        if (body.code !== 'valid-code') {
          return {
            ok: false,
            status: 403,
            json: async () => ({ error: 'Invalid pairing code.' }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, workspacesCount: 1 }),
        };
      }

      if (parsedUrl.pathname === '/v1/workspaces') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            workspaces: [
              { id: 'm31a', name: 'M31A', displayPath: '~/Projects/M31A' },
            ],
          }),
        };
      }

      if (parsedUrl.pathname === '/v1/tasks' && init?.method === 'POST') {
        return {
          ok: true,
          status: 202,
          json: async () => ({
            ok: true,
            task: {
              taskId: 'task_abc123',
              status: 'queued',
              workspaceId: 'm31a',
              sessionId: body.sessionId ?? 'sess_001',
            },
            session: { sessionId: body.sessionId ?? 'sess_001' },
          }),
        };
      }

      if (parsedUrl.pathname === '/v1/sessions' && init?.method === 'POST') {
        return {
          ok: true,
          status: 201,
          json: async () => ({
            ok: true,
            session: { sessionId: 'sess_new', workspaceId: 'm31a' },
          }),
        };
      }

      if (parsedUrl.pathname === '/v1/sessions' && init?.method === 'GET') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            sessions:
              gatewayMode === 'empty_sessions'
                ? []
                : [
                    {
                      sessionId: 'sess_new',
                      workspaceId: 'm31a',
                      title: 'Audit',
                    },
                  ],
          }),
        };
      }

      if (parsedUrl.pathname === '/v1/sessions/sess_001/resume') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            session: { sessionId: 'sess_001', workspaceId: 'm31a' },
          }),
        };
      }

      if (parsedUrl.pathname === '/v1/tasks' && init?.method === 'GET') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            gateway: { acpConnected: true, activeTasks: 1, queuedTasks: 0 },
            tasks: [
              {
                taskId: 'task_abc123',
                status: 'running',
                workspaceId: 'm31a',
                lastActivity: 'Running tests',
              },
            ],
          }),
        };
      }

      if (parsedUrl.pathname === '/v1/tasks/task_abc123') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            task: {
              taskId: 'task_abc123',
              workspaceId: 'm31a',
              sessionId: 'sess_001',
              status: 'failed',
              error: 'task err',
            },
          }),
        };
      }

      if (parsedUrl.pathname === '/v1/tasks/latest/summary') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            taskId: 'task_abc123',
            workspaceId: 'm31a',
            status: 'succeeded',
            summary: 'All tests passed.',
          }),
        };
      }

      if (parsedUrl.pathname === '/v1/tasks/task_abc123/result') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            taskId: 'task_abc123',
            workspaceId: 'm31a',
            sessionId: 'sess_001',
            status: 'succeeded',
            finalResponse: 'Detailed final output.',
          }),
        };
      }

      if (parsedUrl.pathname === '/v1/tasks/latest/result') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            taskId: 'task_latest',
            workspaceId: 'm31a',
            sessionId: 'sess_001',
            status: 'failed',
            error: 'Errored out',
          }),
        };
      }

      if (parsedUrl.pathname.endsWith('/cancel')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, message: 'Cancelled task.' }),
        };
      }

      if (parsedUrl.pathname === '/v1/disconnect') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, revoked: true }),
        };
      }

      return {
        ok: false,
        status: 404,
        json: async () => ({ error: 'Not found' }),
      };
    };

    await handleMessage(...makePrivateMsg('/start', 1));
    expect(sentMessages.at(-1).text).toContain('Account not paired yet');

    await handleMessage(...makePrivateMsg('/workspaces', 3));
    expect(sentMessages.at(-1).text).toContain('Unauthorized');

    await handleMessage(...makePrivateMsg('/pair bad-code', 4));
    expect(sentMessages.at(-1).text).toContain('Pairing failed');

    await handleMessage(...makePrivateMsg('/pair valid-code', 5));
    expect(sentMessages.at(-1).text).toContain('Telegram account paired');

    // Paired /start, /task without workspace, /new without workspace, /use usage/unknown
    await handleMessage(...makePrivateMsg('/start', 6));
    expect(sentMessages.at(-1).text).toContain('Connected');
    await handleMessage(...makePrivateMsg('/task need ws', 7));
    expect(sentMessages.at(-1).text).toContain('No workspace selected');
    await handleMessage(...makePrivateMsg('/new', 8));
    expect(sentMessages.at(-1).text).toContain('Select a workspace first');
    await handleMessage(...makePrivateMsg('/use', 9));
    expect(sentMessages.at(-1).text).toContain('Usage: /use');
    await handleMessage(...makePrivateMsg('/use unknown_ws', 10));
    expect(sentMessages.at(-1).text).toContain('is not authorized');

    await handleMessage(...makePrivateMsg('/workspaces', 11));
    expect(sentMessages.at(-1).text).toContain('m31a');

    await handleMessage(...makePrivateMsg('/use ../../etc', 12));
    expect(sentMessages.at(-1).text).toContain('Invalid workspace identifier');

    await handleMessage(...makePrivateMsg('/use m31a', 13));
    expect(sentMessages.at(-1).text).toContain('Selected workspace: m31a');
    await handleMessage(...makePrivateMsg('/use m31a', 14));
    expect(sentMessages.at(-1).text).toContain('Ready for tasks');

    await handleMessage(...makePrivateMsg('/task', 15));
    expect(sentMessages.at(-1).text).toContain('Usage: /task');

    await handleMessage(...makePrivateMsg('/task Audit runtime', 16));
    expect(sentMessages.at(-1).text).toContain('task_abc123');
    // Duplicate update_id ignored
    const countBeforeDup = sentMessages.length;
    await handleMessage(...makePrivateMsg('/task Audit runtime', 16));
    expect(sentMessages.length).toBe(countBeforeDup);

    // Duplicate task_refs insert error is swallowed cleanly
    throwOnDuplicateInsert = true;
    await handleMessage(...makePrivateMsg('Now check tests', 17));
    throwOnDuplicateInsert = false;

    await handleMessage(...makePrivateMsg('/new', 18));
    expect(sentMessages.at(-1).text).toContain('sess_new');

    gatewayMode = 'empty_sessions';
    await handleMessage(...makePrivateMsg('/sessions', 19));
    expect(sentMessages.at(-1).text).toContain('No saved remote sessions');
    gatewayMode = 'ok';
    await handleMessage(...makePrivateMsg('/sessions', 20));
    expect(sentMessages.at(-1).text).toContain('sess_new');

    await handleMessage(...makePrivateMsg('/resume', 21));
    expect(sentMessages.at(-1).text).toContain('Usage: /resume');
    await handleMessage(...makePrivateMsg('/resume sess_001', 22));
    expect(sentMessages.at(-1).text).toContain('Session restored.');

    await handleMessage(...makePrivateMsg('/status', 23));
    expect(sentMessages.at(-1).text).toContain('M31A Gateway Status');
    await handleMessage(...makePrivateMsg('/status task_abc123', 24));
    expect(sentMessages.at(-1).text).toContain('Error: task err');

    await handleMessage(...makePrivateMsg('/summary', 25));
    expect(sentMessages.at(-1).text).toContain('All tests passed.');
    await handleMessage(...makePrivateMsg('/result task_abc123', 26));
    expect(sentMessages.at(-1).text).toContain('Detailed final output.');
    await handleMessage(...makePrivateMsg('/result', 27));
    expect(sentMessages.at(-1).text).toContain('Errored out');

    await handleMessage(...makePrivateMsg('/cancel', 28));
    expect(sentMessages.at(-1).text).toContain('Cancelled task.');
    await handleMessage(...makePrivateMsg('/unknowncmd', 29));
    expect(sentMessages.at(-1).text).toContain('Unknown command');

    // Gateway 500 error branches for each command
    gatewayMode = 'fail_500';
    for (const [idx, cmd] of [
      '/workspaces',
      '/use m31a',
      '/task fail',
      '/new',
      '/sessions',
      '/resume sess_001',
      '/status',
      '/status task_1',
      '/summary',
      '/result task_1',
      '/cancel',
    ].entries()) {
      await handleMessage(...makePrivateMsg(cmd, 200 + idx));
    }

    // Disconnect even when gateway fails
    await handleMessage(...makePrivateMsg('/disconnect', 300));
    expect(sentMessages.at(-1).text).toContain(
      'Cleared local Telegram pairing',
    );

    // Re-pair and disconnect cleanly
    gatewayMode = 'ok';
    await handleMessage(...makePrivateMsg('/pair valid-code', 301));
    await handleMessage(...makePrivateMsg('/disconnect', 302));
    expect(sentMessages.at(-1).text).toContain('Disconnected.');
  });

  it('handles callback approvals, rejections, invalid callbacks, unauthorized users, group chats, and gateway outages', async () => {
    fetchHandler = async (url, init) => {
      const parsedUrl = new URL(url);
      if (parsedUrl.pathname === '/v1/pair') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, workspacesCount: 1 }),
        };
      }
      if (parsedUrl.pathname === '/v1/approvals/apr_fail') {
        return {
          ok: false,
          status: 409,
          json: async () => ({ error: 'Already expired' }),
        };
      }
      if (parsedUrl.pathname.startsWith('/v1/approvals/')) {
        const body = JSON.parse(init.body);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            status: body.decision === 'allow_once' ? 'approved' : 'rejected',
          }),
        };
      }
      throw new Error('ECONNREFUSED');
    };

    await handleMessage(
      {
        chat: { id: -500, type: 'group' },
        from: { id: 1001, is_bot: false },
        text: '/start',
      },
      { update: { update_id: 100 } },
    );
    expect(sentMessages.at(-1).text).toContain(
      'only operates in private chats',
    );

    await handleMessage(...makePrivateMsg('/pair ok', 101, 1001));
    await handleMessage(...makePrivateMsg('/workspaces', 102, 1001));
    expect(sentMessages.at(-1).text).toContain('M31A gateway is unreachable');

    // Null / bot / group callbacks
    await handleCallbackQuery(null, {});
    await handleCallbackQuery(
      { id: 'cb-bot', from: { id: 1, is_bot: true } },
      { update: { update_id: 103 } },
    );
    await handleCallbackQuery(
      {
        id: 'cb-grp',
        from: { id: 1001, is_bot: false },
        message: { chat: { id: -1, type: 'group' } },
      },
      { update: { update_id: 104 } },
    );

    await handleCallbackQuery(
      {
        id: 'cb-unauth',
        from: { id: 9999, is_bot: false },
        data: 'ap:a:apr_123456',
        message: { message_id: 50, chat: { id: 9999, type: 'private' } },
      },
      { update: { update_id: 105 } },
    );
    expect(answeredCallbacks.at(-1).text).toContain('Unauthorized account');

    await handleCallbackQuery(
      {
        id: 'cb-bad',
        from: { id: 1001, is_bot: false },
        data: 'malicious_payload',
        message: { message_id: 51, chat: { id: 1001, type: 'private' } },
      },
      { update: { update_id: 106 } },
    );
    expect(answeredCallbacks.at(-1).text).toContain(
      'Unsupported or invalid callback action',
    );

    await handleCallbackQuery(
      {
        id: 'cb-bad-ap',
        from: { id: 1001, is_bot: false },
        data: 'ap:x:apr_123456',
        message: { message_id: 51, chat: { id: 1001, type: 'private' } },
      },
      { update: { update_id: 1060 } },
    );
    expect(answeredCallbacks.at(-1).text).toContain('Invalid approval payload');

    await handleCallbackQuery(
      {
        id: 'cb-allow',
        from: { id: 1001, is_bot: false },
        data: 'ap:a:apr_123456',
        message: {
          message_id: 52,
          text: 'M31A Permission Request',
          chat: { id: 1001, type: 'private' },
        },
      },
      { update: { update_id: 107 } },
    );
    expect(editedMessages.at(-1).text).toContain('Allowed once');

    await handleCallbackQuery(
      {
        id: 'cb-reject',
        from: { id: 1001, is_bot: false },
        data: 'ap:r:apr_654321',
        message: {
          message_id: 53,
          chat: { id: 1001, type: 'private' },
        },
      },
      { update: { update_id: 108 } },
    );
    expect(editedMessages.at(-1).text).toContain('Rejected');

    await handleCallbackQuery(
      {
        id: 'cb-fail',
        from: { id: 1001, is_bot: false },
        data: 'ap:r:apr_fail',
        message: {
          message_id: 54,
          chat: { id: 1001, type: 'private' },
        },
      },
      { update: { update_id: 109 } },
    );
    expect(editedMessages.at(-1).text).toContain('Failed: Already expired');

    // Duplicate update_id
    const editsBeforeDup = editedMessages.length;
    await handleCallbackQuery(
      {
        id: 'cb-dup',
        from: { id: 1001, is_bot: false },
        data: 'ap:r:apr_654321',
        message: { message_id: 53, chat: { id: 1001, type: 'private' } },
      },
      { update: { update_id: 108 } },
    );
    expect(editedMessages.length).toBe(editsBeforeDup);

    // Error resilience when answerCallbackQuery or editMessageText throw,
    // and operational DB error propagation (never swallowed as duplicate)
    throwOnAnswerCallback = true;
    throwOnEditMessage = true;
    await handleCallbackQuery(
      {
        id: 'cb-err-swallow',
        from: { id: 1001, is_bot: false },
        data: 'ap:a:apr_123456',
        message: { message_id: 55, chat: { id: 1001, type: 'private' } },
      },
      { update: { update_id: 999 } },
    );
    throwOnAnswerCallback = false;
    throwOnEditMessage = false;

    throwOnDuplicateInsert = true;
    await expect(
      handleCallbackQuery(
        {
          id: 'cb-db-err',
          from: { id: 1001, is_bot: false },
          data: 'ui:st:task_owned_1',
          message: { message_id: 55, chat: { id: 1001, type: 'private' } },
        },
        { update: { update_id: 1000 } },
      ),
    ).resolves.toBeUndefined();
    throwOnDuplicateInsert = false;
  });

  it('routes every TelegramNotifier UI callback safely, enforces ownership/workspace checks, and always acknowledges queries', async () => {
    // Payload parsing boundary validation
    expect(parseUiCallbackData(null)).toBeNull();
    expect(parseUiCallbackData('ui:unknown:123')).toBeNull();
    expect(parseUiCallbackData('ui:st:../etc')).toBeNull();
    expect(parseUiCallbackData(`ui:st:${'a'.repeat(65)}`)).toBeNull();
    expect(parseUiCallbackData('ui:status')).toEqual({ action: 'status' });
    expect(parseUiCallbackData('ui:new')).toEqual({ action: 'new' });
    expect(parseUiCallbackData('ui:sessions')).toEqual({ action: 'sessions' });
    expect(parseUiCallbackData('ui:st:task_1')).toEqual({
      action: 'st',
      target: 'task_1',
    });

    fetchHandler = async (url, init) => {
      const parsedUrl = new URL(url);
      const userParam = parsedUrl.searchParams.get('telegramUserId');
      const body = init?.body ? JSON.parse(init.body) : {};

      if (parsedUrl.pathname === '/v1/pair') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, workspacesCount: 1 }),
        };
      }
      if (parsedUrl.pathname === '/v1/workspaces') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            workspaces: [
              { id: 'm31a', name: 'M31A', displayPath: '~/Projects/M31A' },
            ],
          }),
        };
      }
      if (parsedUrl.pathname === '/v1/sessions' && init?.method === 'POST') {
        return {
          ok: true,
          status: 201,
          json: async () => ({
            ok: true,
            session: { sessionId: 'sess_ui_new', workspaceId: 'm31a' },
          }),
        };
      }
      if (parsedUrl.pathname === '/v1/sessions' && init?.method === 'GET') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            sessions: [
              { sessionId: 'sess_ui_new', workspaceId: 'm31a', title: 'UI' },
            ],
          }),
        };
      }
      if (parsedUrl.pathname === '/v1/sessions/sess_missing/resume') {
        return {
          ok: false,
          status: 404,
          json: async () => ({ error: 'Session not found: sess_missing' }),
        };
      }
      if (parsedUrl.pathname === '/v1/sessions/sess_ui_1/resume') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            session: { sessionId: 'sess_ui_1', workspaceId: 'm31a' },
          }),
        };
      }
      if (parsedUrl.pathname === '/v1/tasks' && init?.method === 'POST') {
        return {
          ok: true,
          status: 202,
          json: async () => ({
            ok: true,
            task: {
              taskId: 'task_owned_1',
              status: 'running',
              workspaceId: 'm31a',
              sessionId: 'sess_ui_1',
            },
            session: { sessionId: 'sess_ui_1' },
          }),
        };
      }
      if (parsedUrl.pathname === '/v1/tasks' && init?.method === 'GET') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            gateway: { acpConnected: true, activeTasks: 1, queuedTasks: 0 },
            tasks: [
              {
                taskId: 'task_owned_1',
                status: 'running',
                workspaceId: 'm31a',
                lastActivity: 'Editing',
              },
            ],
          }),
        };
      }
      if (parsedUrl.pathname === '/v1/tasks/task_missing') {
        return {
          ok: false,
          status: 404,
          json: async () => ({ error: 'Task not found: task_missing' }),
        };
      }
      if (parsedUrl.pathname === '/v1/tasks/task_other_user') {
        if (userParam === '1001') {
          return {
            ok: false,
            status: 403,
            json: async () => ({ error: 'Unauthorized access to task.' }),
          };
        }
      }
      if (parsedUrl.pathname === '/v1/tasks/task_owned_1') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            task: {
              taskId: 'task_owned_1',
              workspaceId: 'm31a',
              sessionId: 'sess_ui_1',
              status: 'running',
              lastActivity: 'Running tool',
            },
          }),
        };
      }
      if (parsedUrl.pathname === '/v1/tasks/task_owned_1/summary') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            taskId: 'task_owned_1',
            workspaceId: 'm31a',
            status: 'succeeded',
            summary: 'UI summary output.',
          }),
        };
      }
      if (parsedUrl.pathname === '/v1/tasks/task_owned_1/result') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            taskId: 'task_owned_1',
            workspaceId: 'm31a',
            sessionId: 'sess_ui_1',
            status: 'succeeded',
            finalResponse: 'UI full output.',
          }),
        };
      }
      if (parsedUrl.pathname === '/v1/tasks/task_owned_1/cancel') {
        if (body.updateId === 709) {
          return {
            ok: false,
            status: 409,
            json: async () => ({
              ok: false,
              error: 'Task task_owned_1 is already cancelled.',
              task: {
                taskId: 'task_owned_1',
                status: 'cancelled',
              },
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            message: 'Cancellation requested for task task_owned_1.',
            task: { taskId: 'task_owned_1', status: 'cancelled' },
          }),
        };
      }
      return {
        ok: false,
        status: 404,
        json: async () => ({ error: 'Not found' }),
      };
    };

    // Pair users 1001 and 2002
    await handleMessage(...makePrivateMsg('/pair ok', 700, 1001));
    await handleMessage(...makePrivateMsg('/pair ok', 701, 2002));
    await handleMessage(...makePrivateMsg('/use m31a', 702, 1001));
    await handleMessage(...makePrivateMsg('/use m31a', 703, 2002));
    await handleMessage(...makePrivateMsg('/task Owned work', 704, 1001));

    // Pre-existing unauthenticated ui:help and ui:pair_help work cleanly
    await handleCallbackQuery(
      {
        id: 'cb-help',
        from: { id: 9999, is_bot: false },
        data: 'ui:help',
        message: { message_id: 10, chat: { id: 9999, type: 'private' } },
      },
      { update: { update_id: 705 } },
    );
    expect(answeredCallbacks.at(-1).text).toBe('Showing commands.');

    // Exercise every notifier-generated UI callback for user 1001
    const expectedToasts = [
      ['ui:st:task_owned_1', 'Status updated.'],
      ['ui:can:task_owned_1', 'Cancellation requested.'],
      ['ui:can:task_owned_1', 'Task already finished.'], // repeated click idempotent
      ['ui:out:task_owned_1', 'Full output sent.'],
      ['ui:sum:task_owned_1', 'Summary sent.'],
      ['ui:status', 'Gateway status updated.'],
      ['ui:new', 'Created fresh session.'],
      ['ui:sessions', 'Sessions listed.'],
      ['ui:res:sess_ui_1', 'Session resumed.'],
      ['ui:workspaces', 'Workspaces listed.'],
      ['ui:ws:m31a', 'Selected m31a.'],
    ];

    let cbUpd = 707;
    for (const [data, toast] of expectedToasts) {
      await handleCallbackQuery(
        {
          id: `cb-${cbUpd}`,
          from: { id: 1001, is_bot: false },
          data,
          message: { message_id: 20, chat: { id: 1001, type: 'private' } },
        },
        { update: { update_id: cbUpd } },
      );
      expect(answeredCallbacks.at(-1).text).toBe(toast);
      cbUpd += 1;
    }

    // Repeated delivery of same update_id is acknowledged cleanly without re-executing
    const sentBeforeDup = sentMessages.length;
    await handleCallbackQuery(
      {
        id: 'cb-dup-ui',
        from: { id: 1001, is_bot: false },
        data: 'ui:new',
        message: { message_id: 20, chat: { id: 1001, type: 'private' } },
      },
      { update: { update_id: 713 } },
    );
    expect(sentMessages.length).toBe(sentBeforeDup);
    expect(answeredCallbacks.at(-1).text).toBe('Already processed.');

    // Cross-user task access blocked via local task_refs AND gateway 403
    await handleCallbackQuery(
      {
        id: 'cb-cross-local',
        from: { id: 2002, is_bot: false },
        data: 'ui:out:task_owned_1',
        message: { message_id: 21, chat: { id: 2002, type: 'private' } },
      },
      { update: { update_id: 730 } },
    );
    expect(answeredCallbacks.at(-1)).toMatchObject({
      text: 'Unauthorized access to task.',
      show_alert: true,
    });

    await handleCallbackQuery(
      {
        id: 'cb-cross-gw',
        from: { id: 1001, is_bot: false },
        data: 'ui:st:task_other_user',
        message: { message_id: 22, chat: { id: 1001, type: 'private' } },
      },
      { update: { update_id: 731 } },
    );
    expect(answeredCallbacks.at(-1)).toMatchObject({
      text: 'Unauthorized access to task.',
      show_alert: true,
    });

    // Missing task & missing session handled cleanly with alert acknowledgment
    await handleCallbackQuery(
      {
        id: 'cb-missing-task',
        from: { id: 1001, is_bot: false },
        data: 'ui:st:task_missing',
        message: { message_id: 23, chat: { id: 1001, type: 'private' } },
      },
      { update: { update_id: 732 } },
    );
    expect(answeredCallbacks.at(-1).show_alert).toBe(true);

    await handleCallbackQuery(
      {
        id: 'cb-missing-sess',
        from: { id: 1001, is_bot: false },
        data: 'ui:res:sess_missing',
        message: { message_id: 24, chat: { id: 1001, type: 'private' } },
      },
      { update: { update_id: 733 } },
    );
    expect(answeredCallbacks.at(-1).show_alert).toBe(true);

    // Unknown callback namespace rejected safely
    await handleCallbackQuery(
      {
        id: 'cb-unknown-ns',
        from: { id: 1001, is_bot: false },
        data: 'admin:drop_db:1',
        message: { message_id: 25, chat: { id: 1001, type: 'private' } },
      },
      { update: { update_id: 734 } },
    );
    expect(answeredCallbacks.at(-1).show_alert).toBe(true);
  });

  it('supports multi-tenant per-user gatewayUrl and gatewaySecret pairing', async () => {
    const requestedUrls = [];
    const authHeaders = [];
    fetchHandler = async (url, init) => {
      requestedUrls.push(url);
      authHeaders.push(init?.headers?.Authorization);
      if (url.endsWith('/v1/pair')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, workspacesCount: 1 }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          workspaces: [{ id: 'tenant-ws', name: 'Tenant', displayPath: '~/t' }],
        }),
      };
    };

    await handleMessage(
      ...makePrivateMsg(
        '/pair https://tenant-1.example.com tenant-secret-token-123456 one-time-code',
        501,
        2002,
      ),
    );
    expect(sentMessages.at(-1).text).toContain('Telegram account paired');

    await handleMessage(...makePrivateMsg('/workspaces', 502, 2002));
    expect(requestedUrls).toEqual([
      'https://tenant-1.example.com/v1/pair',
      'https://tenant-1.example.com/v1/workspaces?telegramUserId=2002',
    ]);
    expect(authHeaders).toEqual([
      'Bearer tenant-secret-token-123456',
      'Bearer tenant-secret-token-123456',
    ]);
  });
});
