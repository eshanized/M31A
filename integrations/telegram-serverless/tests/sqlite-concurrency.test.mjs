import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
} catch {
  DatabaseSync = null;
}

let sqliteDb;
const sentMessages = [];
const answeredCallbacks = [];
let fetchHandler = async () => ({
  ok: true,
  status: 200,
  json: async () => ({ ok: true }),
});

function toRowWithJsProps(tableDef, sqlRow) {
  if (!sqlRow) {
    return undefined;
  }
  const out = {};
  for (const [jsProp, col] of Object.entries(tableDef.__cols)) {
    out[jsProp] = sqlRow[col.sqlName];
  }
  return out;
}

function buildSqlWhere(cond, params) {
  if (!cond) {
    return '1 = 1';
  }
  switch (cond.op) {
    case 'eq':
      params.push(cond.val);
      return `${cond.col.sqlName} = ?`;
    case 'gt':
      params.push(cond.val);
      return `${cond.col.sqlName} > ?`;
    case 'lt':
      params.push(cond.val);
      return `${cond.col.sqlName} < ?`;
    case 'lte':
      params.push(cond.val);
      return `${cond.col.sqlName} <= ?`;
    case 'isNotNull':
      return `${cond.col.sqlName} IS NOT NULL`;
    case 'inArray': {
      if (cond.vals.length === 0) {
        return '1 = 0';
      }
      const placeholders = cond.vals.map(() => '?').join(', ');
      params.push(...cond.vals);
      return `${cond.col.sqlName} IN (${placeholders})`;
    }
    case 'notInArray': {
      if (cond.vals.length === 0) {
        return '1 = 1';
      }
      const placeholders = cond.vals.map(() => '?').join(', ');
      params.push(...cond.vals);
      return `${cond.col.sqlName} NOT IN (${placeholders})`;
    }
    case 'and':
      if (cond.conds.length === 0) {
        return '1 = 1';
      }
      return `(${cond.conds.map((c) => buildSqlWhere(c, params)).join(' AND ')})`;
    case 'or':
      if (cond.conds.length === 0) {
        return '1 = 0';
      }
      return `(${cond.conds.map((c) => buildSqlWhere(c, params)).join(' OR ')})`;
    default:
      throw new Error(`Unsupported SQL condition: ${cond.op}`);
  }
}

vi.mock('sdk', () => ({
  api: {
    sendMessage: vi.fn(async (params) => {
      sentMessages.push(params);
      return { message_id: sentMessages.length };
    }),
    editMessageText: vi.fn(async (params) => ({
      message_id: params.message_id,
    })),
    answerCallbackQuery: vi.fn(async (params) => {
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
          let limitCount = null;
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
              const params = [];
              const whereSql = buildSqlWhere(cond, params);
              const selectSql = projection
                ? Object.entries(projection)
                    .map(([alias, col]) => `${col.sqlName} AS ${alias}`)
                    .join(', ')
                : '*';
              const row = sqliteDb
                .prepare(
                  `SELECT ${selectSql} FROM ${tableDef.__tableName} WHERE ${whereSql} LIMIT 1`,
                )
                .get(...params);
              if (!row) {
                return undefined;
              }
              return projection ? { ...row } : toRowWithJsProps(tableDef, row);
            },
            async all() {
              const params = [];
              const whereSql = buildSqlWhere(cond, params);
              const selectSql = projection
                ? Object.entries(projection)
                    .map(([alias, col]) => `${col.sqlName} AS ${alias}`)
                    .join(', ')
                : '*';
              const limitSql =
                typeof limitCount === 'number' ? ` LIMIT ${limitCount}` : '';
              const rows = sqliteDb
                .prepare(
                  `SELECT ${selectSql} FROM ${tableDef.__tableName} WHERE ${whereSql}${limitSql}`,
                )
                .all(...params);
              return projection
                ? rows.map((r) => ({ ...r }))
                : rows.map((r) => toRowWithJsProps(tableDef, r));
            },
          };
          return query;
        },
      };
    },
    insert(tableDef) {
      return {
        values(row) {
          let conflictMode = null;
          let conflictSpec = null;
          let shouldReturn = false;
          const builder = {
            onConflictDoNothing() {
              conflictMode = 'nothing';
              return builder;
            },
            onConflictDoUpdate(spec) {
              conflictMode = 'update';
              conflictSpec = spec;
              return builder;
            },
            returning() {
              shouldReturn = true;
              return builder;
            },
            async run() {
              const cols = [];
              const vals = [];
              for (const [jsProp, col] of Object.entries(tableDef.__cols)) {
                const v =
                  row[jsProp] !== undefined ? row[jsProp] : col.defaultVal;
                if (v !== undefined) {
                  cols.push(col.sqlName);
                  vals.push(v);
                }
              }
              const placeholders = vals.map(() => '?').join(', ');
              let sql = `INSERT INTO ${tableDef.__tableName} (${cols.join(', ')}) VALUES (${placeholders})`;
              if (conflictMode === 'nothing') {
                sql += ' ON CONFLICT DO NOTHING';
              } else if (conflictMode === 'update' && conflictSpec) {
                const targetCol = conflictSpec.target.sqlName;
                const setEntries = Object.entries(conflictSpec.set);
                const setSql = setEntries
                  .map(([k]) => `${tableDef.__cols[k].sqlName} = ?`)
                  .join(', ');
                for (const [, v] of setEntries) {
                  vals.push(v);
                }
                sql += ` ON CONFLICT(${targetCol}) DO UPDATE SET ${setSql}`;
              }
              if (shouldReturn) {
                sql += ' RETURNING *';
                const rows = sqliteDb.prepare(sql).all(...vals);
                return rows.map((r) => toRowWithJsProps(tableDef, r));
              }
              const res = sqliteDb.prepare(sql).run(...vals);
              return { changes: Number(res.changes) };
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
              const params = [];
              const setParts = [];
              for (const [k, v] of Object.entries(updates)) {
                setParts.push(`${tableDef.__cols[k].sqlName} = ?`);
                params.push(v);
              }
              const whereSql = buildSqlWhere(cond, params);
              let sql = `UPDATE ${tableDef.__tableName} SET ${setParts.join(', ')} WHERE ${whereSql}`;
              if (shouldReturn) {
                sql += ' RETURNING *';
                const rows = sqliteDb.prepare(sql).all(...params);
                return rows.map((r) => toRowWithJsProps(tableDef, r));
              }
              const res = sqliteDb.prepare(sql).run(...params);
              return { changes: Number(res.changes) };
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
          const params = [];
          const whereSql = buildSqlWhere(cond, params);
          const res = sqliteDb
            .prepare(`DELETE FROM ${tableDef.__tableName} WHERE ${whereSql}`)
            .run(...params);
          return { changes: Number(res.changes) };
        },
      };
    },
  },
}));

vi.mock('sdk/db', () => {
  const makeCol = (sqlName, colType) => ({
    sqlName,
    colType,
    isPk: false,
    isNotNull: false,
    primaryKey() {
      this.isPk = true;
      return this;
    },
    notNull() {
      this.isNotNull = true;
      return this;
    },
    default(val) {
      this.defaultVal = val;
      return this;
    },
  });
  return {
    table(name, cols) {
      const def = { __tableName: name, __cols: cols };
      for (const [jsProp, col] of Object.entries(cols)) {
        col.propKey = jsProp;
        def[jsProp] = col;
      }
      return def;
    },
    index: () => ({ on: () => ({}) }),
    integer: (sqlName) => makeCol(sqlName, 'INTEGER'),
    text: (sqlName) => makeCol(sqlName, 'TEXT'),
    eq: (col, val) => ({ op: 'eq', col, val }),
    gt: (col, val) => ({ op: 'gt', col, val }),
    lt: (col, val) => ({ op: 'lt', col, val }),
    lte: (col, val) => ({ op: 'lte', col, val }),
    isNotNull: (col) => ({ op: 'isNotNull', col }),
    inArray: (col, vals) => ({ op: 'inArray', col, vals }),
    notInArray: (col, vals) => ({ op: 'notInArray', col, vals }),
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
  claimUpdate,
  cleanupExpiredRecords,
  PROCESSED_UPDATE_RETENTION_MS,
  resetCleanupThrottleForTests,
  STALE_PROCESSING_CLAIM_MS,
  TERMINAL_TASK_REF_RETENTION_MS,
} = await import('../tgcloud/lib/updates.js');

function initSchema(dbInstance) {
  dbInstance.exec(`
    CREATE TABLE paired_users (
      telegram_user_id INTEGER PRIMARY KEY,
      chat_id INTEGER NOT NULL,
      gateway_url TEXT,
      gateway_secret TEXT,
      selected_workspace_id TEXT,
      active_session_id TEXT,
      paired_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE processed_updates (
      update_id INTEGER PRIMARY KEY,
      telegram_user_id INTEGER NOT NULL,
      kind TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'completed',
      claim_token TEXT,
      result_text TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL DEFAULT 0,
      expires_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX processed_updates_status_expires_idx
      ON processed_updates (status, expires_at);
    CREATE INDEX processed_updates_created_idx
      ON processed_updates (created_at);
    CREATE TABLE task_refs (
      task_id TEXT PRIMARY KEY,
      telegram_user_id INTEGER NOT NULL,
      chat_id INTEGER NOT NULL,
      workspace_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      status TEXT NOT NULL,
      prompt_preview TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX task_refs_user_created_idx
      ON task_refs (telegram_user_id, created_at);
    CREATE INDEX task_refs_status_updated_idx
      ON task_refs (status, updated_at);
    CREATE INDEX task_refs_session_idx
      ON task_refs (session_id);
  `);
}

describe.runIf(Boolean(DatabaseSync))(
  'Telegram Serverless SQLite atomic claims and bounded retention',
  () => {
    beforeEach(() => {
      sqliteDb = new DatabaseSync(':memory:');
      initSchema(sqliteDb);
      resetCleanupThrottleForTests();
      sentMessages.length = 0;
      answeredCallbacks.length = 0;

      sqliteDb
        .prepare(
          `INSERT INTO paired_users (
          telegram_user_id, chat_id, selected_workspace_id, active_session_id, paired_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(1001, 1001, 'm31a', 'sess_active', 1000, 1000);
    });

    afterEach(() => {
      sqliteDb?.close();
    });

    it('prevents duplicate task submission under concurrent webhook deliveries using real SQLite PK constraints', async () => {
      let taskPostCount = 0;
      let releaseGateway;
      fetchHandler = async (url, init) => {
        const parsed = new URL(url);
        if (parsed.pathname === '/v1/tasks' && init?.method === 'POST') {
          taskPostCount += 1;
          await new Promise((resolve) => {
            releaseGateway = resolve;
          });
          return {
            ok: true,
            status: 202,
            json: async () => ({
              ok: true,
              task: {
                taskId: 'task_concurrent_1',
                status: 'queued',
                workspaceId: 'm31a',
                sessionId: 'sess_active',
              },
              session: { sessionId: 'sess_active' },
            }),
          };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      };

      const msg = {
        chat: { id: 1001, type: 'private' },
        from: { id: 1001, is_bot: false, first_name: 'Dev' },
        text: 'Run audit concurrently',
      };

      // Launch two simultaneous deliveries of the same update_id
      const p1 = handleMessage(msg, { update: { update_id: 4242 } });
      const p2 = handleMessage(msg, { update: { update_id: 4242 } });

      await new Promise((r) => setTimeout(r, 15));
      expect(taskPostCount).toBe(1);

      releaseGateway();
      await Promise.all([p1, p2]);

      expect(taskPostCount).toBe(1);
      expect(sentMessages).toHaveLength(1);
      const storedUpdate = sqliteDb
        .prepare('SELECT status FROM processed_updates WHERE update_id = 4242')
        .get();
      expect(storedUpdate.status).toBe('completed');

      // Concurrent callback_query deliveries of same update_id execute once
      let approvalCalls = 0;
      let releaseApproval;
      fetchHandler = async (url) => {
        if (new URL(url).pathname.startsWith('/v1/approvals/')) {
          approvalCalls += 1;
          await new Promise((resolve) => {
            releaseApproval = resolve;
          });
          return {
            ok: true,
            status: 200,
            json: async () => ({ ok: true, status: 'approved' }),
          };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      };

      const cbQuery = (id) => ({
        id,
        from: { id: 1001, is_bot: false },
        data: 'ap:a:apr_concurrent',
        message: { message_id: 1, chat: { id: 1001, type: 'private' } },
      });
      const cb1 = handleCallbackQuery(cbQuery('cb_1'), {
        update: { update_id: 5252 },
      });
      const cb2 = handleCallbackQuery(cbQuery('cb_2'), {
        update: { update_id: 5252 },
      });
      await new Promise((r) => setTimeout(r, 15));
      expect(approvalCalls).toBe(1);
      releaseApproval();
      await Promise.all([cb1, cb2]);
      expect(approvalCalls).toBe(1);
      expect(answeredCallbacks.map((a) => a.text)).toContain(
        'Request already in progress.',
      );
    });

    it('recovers stale processing claims and failed claims, propagates DB errors, and enforces bounded retention', async () => {
      const now = 10_000_000_000;

      // Seed stale processing claim, fresh processing claim, expired completed update, recent completed update
      sqliteDb
        .prepare(
          `INSERT INTO processed_updates (
          update_id, telegram_user_id, kind, status, claim_token, created_at, updated_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          101,
          1001,
          '/task',
          'processing',
          'old-claim',
          now - STALE_PROCESSING_CLAIM_MS - 5000,
          now - STALE_PROCESSING_CLAIM_MS - 5000,
          now + 100_000,
        );
      sqliteDb
        .prepare(
          `INSERT INTO processed_updates (
          update_id, telegram_user_id, kind, status, claim_token, created_at, updated_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          102,
          1001,
          '/task',
          'processing',
          'active-claim',
          now - 1000,
          now - 1000,
          now + 100_000,
        );
      sqliteDb
        .prepare(
          `INSERT INTO processed_updates (
          update_id, telegram_user_id, kind, status, claim_token, created_at, updated_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          103,
          1001,
          '/task',
          'completed',
          'done-expired',
          now - PROCESSED_UPDATE_RETENTION_MS - 5000,
          now - PROCESSED_UPDATE_RETENTION_MS - 5000,
          now - 1000,
        );
      sqliteDb
        .prepare(
          `INSERT INTO processed_updates (
          update_id, telegram_user_id, kind, status, claim_token, created_at, updated_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          104,
          1001,
          '/task',
          'completed',
          'done-recent',
          now - 1000,
          now - 1000,
          now + PROCESSED_UPDATE_RETENTION_MS,
        );
      sqliteDb
        .prepare(
          `INSERT INTO processed_updates (
          update_id, telegram_user_id, kind, status, claim_token, created_at, updated_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          105,
          1001,
          '/task',
          'failed',
          'failed-claim',
          now - 1000,
          now - 1000,
          now + 100_000,
        );

      // Concurrent stale takeover: only one winner can claim update_id 101
      const [staleWinA, staleWinB] = await Promise.all([
        claimUpdate(101, 1001, '/task', now),
        claimUpdate(101, 1001, '/task', now),
      ]);
      expect(
        [staleWinA.claimed, staleWinB.claimed].filter(Boolean),
      ).toHaveLength(1);

      // Failed claim (105) can be retried
      const retryFailed = await claimUpdate(105, 1001, '/task', now);
      expect(retryFailed.claimed).toBe(true);

      // Seed task_refs:
      // - active/pending tasks past retention age -> MUST BE PRESERVED
      // - terminal task on active_session_id past retention age -> MUST BE PRESERVED
      // - terminal tasks on inactive session past retention age -> DELETED (bounded)
      // - recent terminal task -> MUST BE PRESERVED
      const oldTs = now - TERMINAL_TASK_REF_RETENTION_MS - 10_000;
      const insertRef = sqliteDb.prepare(
        `INSERT INTO task_refs (
        task_id, telegram_user_id, chat_id, workspace_id, session_id, status, prompt_preview, created_at, updated_at, expires_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      insertRef.run(
        't_running_old',
        1001,
        1001,
        'm31a',
        'sess_other',
        'running',
        'p',
        oldTs,
        oldTs,
        0,
      );
      insertRef.run(
        't_wait_old',
        1001,
        1001,
        'm31a',
        'sess_other',
        'waiting_approval',
        'p',
        oldTs,
        oldTs,
        0,
      );
      insertRef.run(
        't_active_sess_done',
        1001,
        1001,
        'm31a',
        'sess_active',
        'succeeded',
        'p',
        oldTs,
        oldTs,
        now - 1,
      );
      insertRef.run(
        't_expired_done_1',
        1001,
        1001,
        'm31a',
        'sess_old',
        'succeeded',
        'p',
        oldTs,
        oldTs,
        now - 1,
      );
      insertRef.run(
        't_expired_done_2',
        1001,
        1001,
        'm31a',
        'sess_old',
        'failed',
        'p',
        oldTs,
        oldTs,
        now - 1,
      );
      insertRef.run(
        't_recent_done',
        1001,
        1001,
        'm31a',
        'sess_old',
        'succeeded',
        'p',
        now - 100,
        now - 100,
        now + 100_000,
      );

      // Bounded batch limit = 1 deletes 1 expired task ref and 1 expired update
      const batch1 = await cleanupExpiredRecords(now, 1);
      expect(batch1).toEqual({ deletedUpdates: 1, deletedTaskRefs: 1 });

      // Second bounded batch cleans remaining expired task ref
      const batch2 = await cleanupExpiredRecords(now, 10);
      expect(batch2).toEqual({ deletedUpdates: 0, deletedTaskRefs: 1 });

      // Verify protected records remain intact
      const remainingUpdateIds = sqliteDb
        .prepare('SELECT update_id FROM processed_updates ORDER BY update_id')
        .all()
        .map((r) => r.update_id);
      expect(remainingUpdateIds).toEqual([101, 102, 104, 105]);

      const remainingTaskIds = sqliteDb
        .prepare('SELECT task_id FROM task_refs ORDER BY task_id')
        .all()
        .map((r) => r.task_id);
      expect(remainingTaskIds).toEqual([
        't_active_sess_done',
        't_recent_done',
        't_running_old',
        't_wait_old',
      ]);

      // Duplicate delivery after expired update record (103) was purged can be re-claimed cleanly
      const afterExpiry = await claimUpdate(103, 1001, '/task', now + 1);
      expect(afterExpiry.claimed).toBe(true);

      // Concurrent cleanup + normal message handling works safely without deleting active processing
      fetchHandler = async () => ({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, workspaces: [] }),
      });
      const [,] = await Promise.all([
        cleanupExpiredRecords(now + 2, 10),
        handleMessage(
          {
            chat: { id: 1001, type: 'private' },
            from: { id: 1001, is_bot: false },
            text: '/workspaces',
          },
          { update: { update_id: 9001 } },
        ),
      ]);
      const stillActive = sqliteDb
        .prepare('SELECT status FROM processed_updates WHERE update_id = 102')
        .get();
      expect(stillActive.status).toBe('processing');

      // Operational SQLite error is NOT swallowed as a duplicate
      sqliteDb.exec('DROP TABLE processed_updates');
      await expect(claimUpdate(9999, 1001, '/task', now)).rejects.toThrow();
    });
  },
);
