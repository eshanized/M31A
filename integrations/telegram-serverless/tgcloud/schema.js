import { table, integer, text } from 'sdk/db';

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
 * Processed Telegram update_id log for strict handler idempotency.
 */
export const processedUpdates = table('processed_updates', {
  updateId: integer('update_id').primaryKey(),
  telegramUserId: integer('telegram_user_id').notNull(),
  kind: text('kind').notNull(),
  createdAt: integer('created_at').notNull(),
});

/**
 * Lightweight Telegram-side references to remote tasks submitted by the user.
 * Authoritative execution state and full transcripts remain on M31A locally.
 */
export const taskRefs = table('task_refs', {
  taskId: text('task_id').primaryKey(),
  telegramUserId: integer('telegram_user_id').notNull(),
  chatId: integer('chat_id').notNull(),
  workspaceId: text('workspace_id').notNull(),
  sessionId: text('session_id').notNull(),
  status: text('status').notNull(),
  promptPreview: text('prompt_preview').notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});
