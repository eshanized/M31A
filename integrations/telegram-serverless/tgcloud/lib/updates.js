import { db } from 'sdk';
import { and, eq, gt, inArray, isNotNull, lte, notInArray, or } from 'sdk/db';
import { pairedUsers, processedUpdates, taskRefs } from '../schema.js';

export const PROCESSED_UPDATE_RETENTION_MS = 24 * 60 * 60 * 1000;
export const STALE_PROCESSING_CLAIM_MS = 60 * 1000;
export const TERMINAL_TASK_REF_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const CLEANUP_BATCH_LIMIT = 50;
export const CLEANUP_INTERVAL_MS = 60 * 1000;

export const TERMINAL_TASK_STATUSES = [
  'succeeded',
  'failed',
  'cancelled',
  'interrupted',
];
export const TERMINAL_TASK_STATUS_SET = new Set(TERMINAL_TASK_STATUSES);

let lastCleanupRunAt = 0;

function makeClaimToken() {
  if (
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.randomUUID === 'function'
  ) {
    return globalThis.crypto.randomUUID();
  }
  return `clm_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
}

function firstReturnedRow(result) {
  if (Array.isArray(result)) {
    return result[0];
  }
  return undefined;
}

export function isUpdateRecordExpired(record, now = Date.now()) {
  if (!record) {
    return true;
  }
  if (typeof record.expiresAt === 'number' && record.expiresAt > 0) {
    return record.expiresAt <= now;
  }
  return record.createdAt + PROCESSED_UPDATE_RETENTION_MS <= now;
}

function isProcessingClaimStale(record, now = Date.now()) {
  const updatedAt =
    typeof record.updatedAt === 'number' && record.updatedAt > 0
      ? record.updatedAt
      : record.createdAt;
  return now - updatedAt > STALE_PROCESSING_CLAIM_MS;
}

/**
 * Atomically claims ownership of a Telegram update_id in SQLite before any
 * side effects run. Uses primary-key conflict handling (onConflictDoNothing)
 * and optimistic CAS updates for stale/expired/failed takeovers.
 *
 * Operational database errors are never swallowed as duplicate acknowledgments.
 */
export async function claimUpdate(
  updateId,
  telegramUserId,
  kind,
  now = Date.now(),
) {
  if (typeof updateId !== 'number') {
    return { claimed: true, claimToken: null, trackInDb: false };
  }

  const claimToken = makeClaimToken();
  const expiresAt = now + PROCESSED_UPDATE_RETENTION_MS;

  const inserted = firstReturnedRow(
    await db
      .insert(processedUpdates)
      .values({
        updateId,
        telegramUserId,
        kind,
        status: 'processing',
        claimToken,
        resultText: null,
        createdAt: now,
        updatedAt: now,
        expiresAt,
      })
      .onConflictDoNothing()
      .returning()
      .run(),
  );

  if (inserted) {
    return {
      claimed: true,
      claimToken,
      trackInDb: true,
      recovered: false,
    };
  }

  const existing = await db
    .select()
    .from(processedUpdates)
    .where(eq(processedUpdates.updateId, updateId))
    .get();

  if (!existing) {
    // Row was concurrently purged between insert and select; attempt one fresh claim.
    const retried = firstReturnedRow(
      await db
        .insert(processedUpdates)
        .values({
          updateId,
          telegramUserId,
          kind,
          status: 'processing',
          claimToken,
          resultText: null,
          createdAt: now,
          updatedAt: now,
          expiresAt,
        })
        .onConflictDoNothing()
        .returning()
        .run(),
    );
    if (retried) {
      return {
        claimed: true,
        claimToken,
        trackInDb: true,
        recovered: false,
      };
    }
    return { claimed: false, reason: 'in_progress' };
  }

  const status = existing.status ?? 'completed';

  if (status === 'processing') {
    if (!isProcessingClaimStale(existing, now)) {
      return { claimed: false, reason: 'in_progress', existing };
    }
    const existingUpdatedAt = existing.updatedAt ?? 0;
    const taken = firstReturnedRow(
      await db
        .update(processedUpdates)
        .set({
          telegramUserId,
          kind,
          status: 'processing',
          claimToken,
          resultText: null,
          updatedAt: now,
          expiresAt,
        })
        .where(
          and(
            eq(processedUpdates.updateId, updateId),
            eq(processedUpdates.status, 'processing'),
            eq(processedUpdates.updatedAt, existingUpdatedAt),
          ),
        )
        .returning()
        .run(),
    );
    if (taken) {
      return {
        claimed: true,
        claimToken,
        trackInDb: true,
        recovered: true,
      };
    }
    return { claimed: false, reason: 'in_progress' };
  }

  if (status === 'failed' || isUpdateRecordExpired(existing, now)) {
    const existingUpdatedAt = existing.updatedAt ?? 0;
    const retried = firstReturnedRow(
      await db
        .update(processedUpdates)
        .set({
          telegramUserId,
          kind,
          status: 'processing',
          claimToken,
          resultText: null,
          updatedAt: now,
          expiresAt,
        })
        .where(
          and(
            eq(processedUpdates.updateId, updateId),
            eq(processedUpdates.status, status),
            eq(processedUpdates.updatedAt, existingUpdatedAt),
          ),
        )
        .returning()
        .run(),
    );
    if (retried) {
      return {
        claimed: true,
        claimToken,
        trackInDb: true,
        recovered: status === 'failed',
      };
    }
    return { claimed: false, reason: 'in_progress' };
  }

  return { claimed: false, reason: 'completed', existing };
}

export async function completeUpdateClaim(
  updateId,
  claimToken,
  resultText = null,
  now = Date.now(),
) {
  if (typeof updateId !== 'number' || !claimToken) {
    return false;
  }
  const updated = firstReturnedRow(
    await db
      .update(processedUpdates)
      .set({
        status: 'completed',
        resultText:
          typeof resultText === 'string' ? resultText.slice(0, 500) : null,
        updatedAt: now,
        expiresAt: now + PROCESSED_UPDATE_RETENTION_MS,
      })
      .where(
        and(
          eq(processedUpdates.updateId, updateId),
          eq(processedUpdates.claimToken, claimToken),
        ),
      )
      .returning()
      .run(),
  );
  return Boolean(updated);
}

export async function failUpdateClaim(
  updateId,
  claimToken,
  errorText = null,
  now = Date.now(),
) {
  if (typeof updateId !== 'number' || !claimToken) {
    return false;
  }
  const updated = firstReturnedRow(
    await db
      .update(processedUpdates)
      .set({
        status: 'failed',
        resultText:
          typeof errorText === 'string' ? errorText.slice(0, 500) : null,
        updatedAt: now,
        expiresAt: now + PROCESSED_UPDATE_RETENTION_MS,
      })
      .where(
        and(
          eq(processedUpdates.updateId, updateId),
          eq(processedUpdates.claimToken, claimToken),
        ),
      )
      .returning()
      .run(),
  );
  return Boolean(updated);
}

/**
 * Deletes bounded batches of expired completed/failed update records and
 * expired terminal task references while preserving active processing claims,
 * active/pending tasks, and task references belonging to active sessions.
 */
export async function cleanupExpiredRecords(
  now = Date.now(),
  batchLimit = CLEANUP_BATCH_LIMIT,
) {
  const updateCutoff = now - PROCESSED_UPDATE_RETENTION_MS;
  const expiredUpdates = await db
    .select({ updateId: processedUpdates.updateId })
    .from(processedUpdates)
    .where(
      and(
        inArray(processedUpdates.status, ['completed', 'failed']),
        or(
          and(
            gt(processedUpdates.expiresAt, 0),
            lte(processedUpdates.expiresAt, now),
          ),
          and(
            eq(processedUpdates.expiresAt, 0),
            lte(processedUpdates.createdAt, updateCutoff),
          ),
        ),
      ),
    )
    .limit(batchLimit)
    .all();

  let deletedUpdates = 0;
  if (expiredUpdates.length > 0) {
    const ids = expiredUpdates.map((row) => row.updateId);
    const res = await db
      .delete(processedUpdates)
      .where(
        and(
          inArray(processedUpdates.updateId, ids),
          inArray(processedUpdates.status, ['completed', 'failed']),
          or(
            and(
              gt(processedUpdates.expiresAt, 0),
              lte(processedUpdates.expiresAt, now),
            ),
            and(
              eq(processedUpdates.expiresAt, 0),
              lte(processedUpdates.createdAt, updateCutoff),
            ),
          ),
        ),
      )
      .run();
    deletedUpdates = res?.changes ?? ids.length;
  }

  const activeSessionRows = await db
    .select({ activeSessionId: pairedUsers.activeSessionId })
    .from(pairedUsers)
    .where(isNotNull(pairedUsers.activeSessionId))
    .all();
  const activeSessionIds = activeSessionRows
    .map((r) => r.activeSessionId)
    .filter((id) => typeof id === 'string' && id.length > 0);

  const taskCutoff = now - TERMINAL_TASK_REF_RETENTION_MS;
  const expiredTaskConditions = [
    inArray(taskRefs.status, TERMINAL_TASK_STATUSES),
    or(
      and(gt(taskRefs.expiresAt, 0), lte(taskRefs.expiresAt, now)),
      and(eq(taskRefs.expiresAt, 0), lte(taskRefs.updatedAt, taskCutoff)),
    ),
  ];
  if (activeSessionIds.length > 0) {
    expiredTaskConditions.push(
      notInArray(taskRefs.sessionId, activeSessionIds),
    );
  }

  const expiredTasks = await db
    .select({ taskId: taskRefs.taskId })
    .from(taskRefs)
    .where(and(...expiredTaskConditions))
    .limit(batchLimit)
    .all();

  let deletedTaskRefs = 0;
  if (expiredTasks.length > 0) {
    const taskIds = expiredTasks.map((row) => row.taskId);
    const deleteTaskConditions = [
      inArray(taskRefs.taskId, taskIds),
      inArray(taskRefs.status, TERMINAL_TASK_STATUSES),
      or(
        and(gt(taskRefs.expiresAt, 0), lte(taskRefs.expiresAt, now)),
        and(eq(taskRefs.expiresAt, 0), lte(taskRefs.updatedAt, taskCutoff)),
      ),
    ];
    if (activeSessionIds.length > 0) {
      deleteTaskConditions.push(
        notInArray(taskRefs.sessionId, activeSessionIds),
      );
    }
    const res = await db
      .delete(taskRefs)
      .where(and(...deleteTaskConditions))
      .run();
    deletedTaskRefs = res?.changes ?? taskIds.length;
  }

  return { deletedUpdates, deletedTaskRefs };
}

export async function maybeRunRetentionCleanup(now = Date.now()) {
  if (lastCleanupRunAt !== 0 && now - lastCleanupRunAt < CLEANUP_INTERVAL_MS) {
    return null;
  }
  lastCleanupRunAt = now;
  try {
    return await cleanupExpiredRecords(now);
  } catch {
    return null;
  }
}

export function resetCleanupThrottleForTests() {
  lastCleanupRunAt = 0;
}
