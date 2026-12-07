import { index, integer, table, text } from 'sdk/db';

/**
 * Telegram-side paired developer state.
 * Telegram Serverless SQLite does not enforce foreign keys; referential
 * integrity across tables is maintained in handler code.
 */
export const pairedUsers = table('paired_users', {
  telegramUserId: integer('telegram_user_id').primaryKey(),
  chatId: integer('chat_id').notNull(),
  gatewayUrl: text('gateway_url'),
  gatewaySecret: text('gateway_secret'),
  selectedWorkspaceId: text('selected_workspace_id'),
  activeSessionId: text('active_session_id'),
  pairedAt: integer('paired_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/**
 * Atomic update claim and bounded retention log for Telegram webhook updates.
 * Status lifecycle:
 *   - "processing": actively claimed by a handler invocation (never purged by cleanup)
 *   - "completed": finished and safe to deduplicate until expiresAt (24h default)
 *   - "failed": transient unhandled failure prior to completion; eligible for retry takeover
 */
export const processedUpdates = table(
  'processed_updates',
  {
    updateId: integer('update_id').primaryKey(),
    telegramUserId: integer('telegram_user_id').notNull(),
    kind: text('kind').notNull(),
    status: text('status').notNull().default('completed'),
    claimToken: text('claim_token'),
    resultText: text('result_text'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull().default(0),
    expiresAt: integer('expires_at').notNull().default(0),
  },
  (t) => ({
    statusExpiresIdx: index('processed_updates_status_expires_idx').on(
      t.status,
      t.expiresAt,
    ),
    createdIdx: index('processed_updates_created_idx').on(t.createdAt),
  }),
);

/**
 * Lightweight Telegram-side references to remote tasks submitted by the user.
 * Authoritative execution state and full transcripts remain on M31A locally.
 * Active/pending references and references tied to active sessions are exempt
 * from retention cleanup.
 */
export const taskRefs = table(
  'task_refs',
  {
    taskId: text('task_id').primaryKey(),
    telegramUserId: integer('telegram_user_id').notNull(),
    chatId: integer('chat_id').notNull(),
    workspaceId: text('workspace_id').notNull(),
    sessionId: text('session_id').notNull(),
    status: text('status').notNull(),
    promptPreview: text('prompt_preview').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    expiresAt: integer('expires_at').notNull().default(0),
  },
  (t) => ({
    userCreatedIdx: index('task_refs_user_created_idx').on(
      t.telegramUserId,
      t.createdAt,
    ),
    statusUpdatedIdx: index('task_refs_status_updated_idx').on(
      t.status,
      t.updatedAt,
    ),
    sessionIdx: index('task_refs_session_idx').on(t.sessionId),
  }),
);
