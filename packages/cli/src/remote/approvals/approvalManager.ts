import { randomBytes } from 'node:crypto';
import type * as acp from '@agentclientprotocol/sdk';
import { ToolConfirmationOutcome } from '@m31a/core';
import { redactRemoteSecrets } from '../security/secrets.js';
import type { PendingApprovalSnapshot } from '../types/index.js';
import type { TelegramNotifier } from '../notifications/telegramNotifier.js';

const MAX_DESCRIPTION_CHARS = 500;
const MAX_DIFF_PREVIEW_CHARS = 900;

interface PendingApprovalEntry {
  snapshot: PendingApprovalSnapshot;
  timer: NodeJS.Timeout;
  resolve: (response: acp.RequestPermissionResponse) => void;
}

export interface ApprovalResolveResult {
  ok: boolean;
  statusCode: number;
  status: string;
  message: string;
  approval?: PendingApprovalSnapshot;
}

export interface CreateApprovalContext {
  taskId: string;
  sessionId: string;
  workspaceId: string;
  telegramUserId: number;
  chatId: number;
  request: acp.RequestPermissionRequest;
}

function truncateSanitized(text: string, maxChars: number): string {
  const clean = redactRemoteSecrets(text).trim();
  if (clean.length <= maxChars) {
    return clean;
  }
  return `${clean.slice(0, Math.max(0, maxChars - 3))}...`;
}

function buildDiffPreview(
  diff: Extract<acp.ToolCallContent, { type: 'diff' }>,
): string {
  const oldLines = (diff.oldText ?? '').split('\n').slice(0, 12);
  const newLines = diff.newText.split('\n').slice(0, 12);
  const preview = [
    `--- ${diff.path}`,
    ...oldLines.map((line) => `- ${line}`),
    ...newLines.map((line) => `+ ${line}`),
  ].join('\n');
  return truncateSanitized(preview, MAX_DIFF_PREVIEW_CHARS);
}

export interface SelectedApprovalOptionIds {
  allowOnceOptionId?: string;
  allowAlwaysOptionId?: string;
  rejectOptionId?: string;
}

/**
 * Maps ACP permission options to explicit remote actions without ever
 * elevating a one-time approval (`allow_once`) to a persistent `allow_always`.
 */
export function selectApprovalOptionIds(
  options: readonly acp.PermissionOption[],
): SelectedApprovalOptionIds {
  const allowOnce =
    options.find(
      (opt) =>
        opt.kind === 'allow_once' &&
        opt.optionId === ToolConfirmationOutcome.ProceedOnce,
    ) ?? options.find((opt) => opt.kind === 'allow_once');

  const allowAlways = options.find((opt) => opt.kind === 'allow_always');

  const rejectOnce =
    options.find(
      (opt) =>
        opt.kind === 'reject_once' &&
        opt.optionId === ToolConfirmationOutcome.Cancel,
    ) ?? options.find((opt) => opt.kind === 'reject_once');

  return {
    ...(allowOnce ? { allowOnceOptionId: allowOnce.optionId } : {}),
    ...(allowAlways ? { allowAlwaysOptionId: allowAlways.optionId } : {}),
    ...(rejectOnce ? { rejectOptionId: rejectOnce.optionId } : {}),
  };
}

function describePermissionRequest(request: acp.RequestPermissionRequest): {
  operation: string;
  target?: string;
  description: string;
  diffPreview?: string;
} {
  const title = truncateSanitized(
    request.toolCall.title || 'Execute operation',
    200,
  );
  const firstLocation = request.toolCall.locations?.[0]?.path;
  let target = firstLocation
    ? truncateSanitized(firstLocation, 240)
    : undefined;
  const descriptionParts: string[] = [];
  let diffPreview: string | undefined;

  for (const item of request.toolCall.content ?? []) {
    if (item.type === 'diff') {
      if (!target && item.path) {
        target = truncateSanitized(item.path, 240);
      }
      if (!diffPreview) {
        diffPreview = buildDiffPreview(item);
      }
    } else if (item.type === 'content' && item.content.type === 'text') {
      descriptionParts.push(item.content.text);
    }
  }

  const kindLabel = request.toolCall.kind
    ? `${request.toolCall.kind}: ${title}`
    : title;

  return {
    operation: kindLabel,
    ...(target ? { target } : {}),
    description: truncateSanitized(
      descriptionParts.join('\n') || title,
      MAX_DESCRIPTION_CHARS,
    ),
    ...(diffPreview ? { diffPreview } : {}),
  };
}

/**
 * Coordinates ACP `requestPermission` callbacks with remote Telegram inline
 * approval buttons. Enforces single-use opaque IDs, user/chat binding,
 * strict timeouts (defaulting to rejection/cancellation), and task cancellation.
 */
export class ApprovalManager {
  private readonly pending = new Map<string, PendingApprovalEntry>();
  private readonly history = new Map<string, PendingApprovalSnapshot>();

  constructor(
    private readonly options: {
      approvalTimeoutMs: number;
      notifier?: TelegramNotifier;
      onApprovalStateChanged?: (snapshot: PendingApprovalSnapshot) => void;
    },
  ) {}

  listPending(filter?: {
    telegramUserId?: number;
    taskId?: string;
  }): PendingApprovalSnapshot[] {
    const items: PendingApprovalSnapshot[] = [];
    for (const entry of this.pending.values()) {
      if (
        filter?.telegramUserId !== undefined &&
        entry.snapshot.telegramUserId !== filter.telegramUserId
      ) {
        continue;
      }
      if (
        filter?.taskId !== undefined &&
        entry.snapshot.taskId !== filter.taskId
      ) {
        continue;
      }
      items.push({ ...entry.snapshot });
    }
    return items;
  }

  getApproval(approvalId: string): PendingApprovalSnapshot | undefined {
    const active = this.pending.get(approvalId);
    if (active) {
      return { ...active.snapshot };
    }
    const historical = this.history.get(approvalId);
    return historical ? { ...historical } : undefined;
  }

  async requestPermission(
    ctx: CreateApprovalContext,
  ): Promise<acp.RequestPermissionResponse> {
    const approvalId = `apr_${randomBytes(6).toString('hex')}`;
    const now = Date.now();
    const { allowOnceOptionId, rejectOptionId } = selectApprovalOptionIds(
      ctx.request.options,
    );
    const details = describePermissionRequest(ctx.request);

    // Fail closed if ACP did not supply an explicit allow_once option;
    // never substitute allow_always or fabricate a permission option ID.
    if (!allowOnceOptionId) {
      const deniedSnapshot: PendingApprovalSnapshot = {
        approvalId,
        taskId: ctx.taskId,
        sessionId: ctx.sessionId,
        workspaceId: ctx.workspaceId,
        telegramUserId: ctx.telegramUserId,
        chatId: ctx.chatId,
        operation: details.operation,
        ...(details.target ? { target: details.target } : {}),
        description: details.description,
        ...(details.diffPreview ? { diffPreview: details.diffPreview } : {}),
        ...(rejectOptionId ? { rejectOptionId } : {}),
        createdAt: now,
        expiresAt: now,
        status: 'rejected',
        resolvedAt: now,
      };
      this.recordHistory(deniedSnapshot);
      this.options.onApprovalStateChanged?.(deniedSnapshot);
      return { outcome: { outcome: 'cancelled' } };
    }

    const snapshot: PendingApprovalSnapshot = {
      approvalId,
      taskId: ctx.taskId,
      sessionId: ctx.sessionId,
      workspaceId: ctx.workspaceId,
      telegramUserId: ctx.telegramUserId,
      chatId: ctx.chatId,
      operation: details.operation,
      ...(details.target ? { target: details.target } : {}),
      description: details.description,
      ...(details.diffPreview ? { diffPreview: details.diffPreview } : {}),
      allowOptionId: allowOnceOptionId,
      ...(rejectOptionId ? { rejectOptionId } : {}),
      createdAt: now,
      expiresAt: now + this.options.approvalTimeoutMs,
      status: 'pending',
    };

    const responsePromise = new Promise<acp.RequestPermissionResponse>(
      (resolve) => {
        const timer = setTimeout(() => {
          void this.expireApproval(approvalId);
        }, this.options.approvalTimeoutMs);
        timer.unref?.();

        this.pending.set(approvalId, {
          snapshot,
          timer,
          resolve,
        });
      },
    );

    this.options.onApprovalStateChanged?.({ ...snapshot });

    if (this.options.notifier) {
      let msgId: number | undefined;
      try {
        msgId = await this.options.notifier.sendPermissionRequest(snapshot);
      } catch {
        msgId = undefined;
      }
      if (msgId === undefined) {
        // Outbound approval prompt could not be delivered; fail closed immediately
        // instead of hanging until approvalTimeoutMs expires.
        await this.cancelApproval(approvalId);
        return responsePromise;
      }
      const current = this.pending.get(approvalId);
      if (current) {
        current.snapshot.notificationMessageId = msgId;
      }
    }

    return responsePromise;
  }

  async resolveDecision(params: {
    approvalId: string;
    telegramUserId: number;
    chatId: number;
    decision: 'allow_once' | 'reject';
  }): Promise<ApprovalResolveResult> {
    const entry = this.pending.get(params.approvalId);
    if (!entry) {
      const past = this.history.get(params.approvalId);
      if (!past) {
        return {
          ok: false,
          statusCode: 404,
          status: 'not_found',
          message: 'Approval request not found.',
        };
      }
      if (past.telegramUserId !== params.telegramUserId) {
        return {
          ok: false,
          statusCode: 403,
          status: 'forbidden',
          message: 'Unauthorized user for this approval request.',
        };
      }
      return {
        ok: false,
        statusCode: 409,
        status: past.status,
        message: `Approval request is already ${past.status}.`,
        approval: { ...past },
      };
    }

    if (
      entry.snapshot.telegramUserId !== params.telegramUserId ||
      entry.snapshot.chatId !== params.chatId
    ) {
      return {
        ok: false,
        statusCode: 403,
        status: 'forbidden',
        message: 'Unauthorized user or chat for this approval request.',
      };
    }

    const now = Date.now();
    if (now > entry.snapshot.expiresAt) {
      await this.expireApproval(params.approvalId);
      return {
        ok: false,
        statusCode: 409,
        status: 'expired',
        message: 'Approval request has expired and was rejected.',
        approval: this.getApproval(params.approvalId),
      };
    }

    const isApproved = params.decision === 'allow_once';
    if (isApproved && !entry.snapshot.allowOptionId) {
      clearTimeout(entry.timer);
      this.pending.delete(params.approvalId);
      const denied: PendingApprovalSnapshot = {
        ...entry.snapshot,
        status: 'rejected',
        resolvedAt: now,
      };
      this.recordHistory(denied);
      this.options.onApprovalStateChanged?.(denied);
      entry.resolve({ outcome: { outcome: 'cancelled' } });
      return {
        ok: false,
        statusCode: 409,
        status: 'unavailable',
        message:
          'One-time approval option is unavailable for this request; operation rejected.',
        approval: denied,
      };
    }

    clearTimeout(entry.timer);
    this.pending.delete(params.approvalId);

    const finalized: PendingApprovalSnapshot = {
      ...entry.snapshot,
      status: isApproved ? 'approved' : 'rejected',
      resolvedAt: now,
    };
    this.recordHistory(finalized);
    this.options.onApprovalStateChanged?.(finalized);

    if (isApproved) {
      entry.resolve({
        outcome: {
          outcome: 'selected',
          optionId: finalized.allowOptionId!,
        },
      });
    } else if (finalized.rejectOptionId) {
      entry.resolve({
        outcome: {
          outcome: 'selected',
          optionId: finalized.rejectOptionId,
        },
      });
    } else {
      entry.resolve({
        outcome: { outcome: 'cancelled' },
      });
    }

    if (this.options.notifier) {
      await this.options.notifier.updatePermissionResolved(
        finalized,
        isApproved ? 'Allowed once' : 'Rejected',
      );
    }

    return {
      ok: true,
      statusCode: 200,
      status: finalized.status,
      message: isApproved ? 'Operation allowed once.' : 'Operation rejected.',
      approval: finalized,
    };
  }

  private async expireApproval(approvalId: string): Promise<void> {
    const entry = this.pending.get(approvalId);
    if (!entry) {
      return;
    }
    clearTimeout(entry.timer);
    this.pending.delete(approvalId);

    const finalized: PendingApprovalSnapshot = {
      ...entry.snapshot,
      status: 'expired',
      resolvedAt: Date.now(),
    };
    this.recordHistory(finalized);
    this.options.onApprovalStateChanged?.(finalized);

    entry.resolve({
      outcome: { outcome: 'cancelled' },
    });

    if (this.options.notifier) {
      await this.options.notifier.updatePermissionResolved(
        finalized,
        'Expired — rejected',
      );
    }
  }

  async cancelBySession(sessionId: string): Promise<number> {
    const matching = Array.from(this.pending.values()).filter(
      (entry) => entry.snapshot.sessionId === sessionId,
    );
    await Promise.all(
      matching.map((entry) => this.cancelApproval(entry.snapshot.approvalId)),
    );
    return matching.length;
  }

  async cancelByTask(taskId: string): Promise<number> {
    const matching = Array.from(this.pending.values()).filter(
      (entry) => entry.snapshot.taskId === taskId,
    );
    await Promise.all(
      matching.map((entry) => this.cancelApproval(entry.snapshot.approvalId)),
    );
    return matching.length;
  }

  async cancelAll(): Promise<void> {
    const ids = Array.from(this.pending.keys());
    await Promise.all(ids.map((id) => this.cancelApproval(id)));
  }

  private async cancelApproval(approvalId: string): Promise<void> {
    const entry = this.pending.get(approvalId);
    if (!entry) {
      return;
    }
    clearTimeout(entry.timer);
    this.pending.delete(approvalId);

    const finalized: PendingApprovalSnapshot = {
      ...entry.snapshot,
      status: 'cancelled',
      resolvedAt: Date.now(),
    };
    this.recordHistory(finalized);
    this.options.onApprovalStateChanged?.(finalized);

    entry.resolve({
      outcome: { outcome: 'cancelled' },
    });

    if (this.options.notifier) {
      await this.options.notifier.updatePermissionResolved(
        finalized,
        'Cancelled',
      );
    }
  }

  private recordHistory(snapshot: PendingApprovalSnapshot): void {
    this.history.set(snapshot.approvalId, snapshot);
    if (this.history.size > 500) {
      const oldestKey = this.history.keys().next().value;
      if (oldestKey) {
        this.history.delete(oldestKey);
      }
    }
  }
}
