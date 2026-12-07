import { stripUnsafeCharacters } from '../../ui/utils/textUtils.js';
import { redactRemoteSecrets } from '../security/secrets.js';
import type {
  PendingApprovalSnapshot,
  RemoteTaskRecord,
} from '../types/index.js';

const TELEGRAM_API_BASE = 'https://api.telegram.org';
const MAX_TELEGRAM_MESSAGE_CHARS = 3800;

export interface TelegramInlineKeyboardButton {
  text: string;
  callback_data: string;
}

export interface TelegramReplyMarkup {
  inline_keyboard: TelegramInlineKeyboardButton[][];
}

export interface TelegramSendMessageParams {
  chat_id: number;
  text: string;
  parse_mode?: 'HTML';
  reply_markup?: TelegramReplyMarkup;
}

export interface TelegramEditMessageParams {
  chat_id: number;
  message_id: number;
  text: string;
  parse_mode?: 'HTML';
  reply_markup?: TelegramReplyMarkup;
}

export interface TelegramApiResponse {
  ok: boolean;
  result?: {
    message_id?: number;
  };
  error_code?: number;
  description?: string;
  parameters?: {
    retry_after?: number;
  };
}

export type FetchLike = (
  input: string,
  init?: RequestInit,
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

export interface TelegramNotifierOptions {
  getBotToken: () => Promise<string | null>;
  callRelayApi?: (
    method: 'sendMessage' | 'editMessageText',
    payload: TelegramSendMessageParams | TelegramEditMessageParams,
  ) => Promise<TelegramApiResponse | undefined>;
  isRelayAvailable?: () => boolean;
  enabled?: boolean;
  notificationIntervalMs?: number;
  fetchImpl?: FetchLike;
  onError?: (message: string) => void;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function stripHtmlFormatting(value: string): string {
  return value
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');
}

function makeCallbackButton(
  text: string,
  callbackData: string,
): TelegramInlineKeyboardButton | null {
  if (Buffer.byteLength(callbackData, 'utf8') > 64) {
    return null;
  }
  return { text, callback_data: callbackData };
}

function compactKeyboardRows(
  rows: Array<Array<TelegramInlineKeyboardButton | null>>,
): TelegramReplyMarkup | undefined {
  const cleaned = rows
    .map((r) => r.filter((b): b is TelegramInlineKeyboardButton => b !== null))
    .filter((r) => r.length > 0);
  return cleaned.length > 0 ? { inline_keyboard: cleaned } : undefined;
}

export function sanitizeTelegramText(
  text: string,
  maxChars = MAX_TELEGRAM_MESSAGE_CHARS,
): string {
  const stripped = stripUnsafeCharacters(text);
  const redacted = redactRemoteSecrets(stripped);
  const trimmed = redacted.trim();
  if (trimmed.length <= maxChars) {
    return trimmed;
  }
  return `${trimmed.slice(0, Math.max(0, maxChars - 24))}\n\n[output truncated]`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseTelegramApiResponse(raw: unknown): TelegramApiResponse {
  if (!isRecord(raw)) {
    return { ok: false, description: 'Invalid Telegram API response' };
  }
  const ok = raw['ok'] === true;
  const resultRaw = raw['result'];
  const resultMsgId = isRecord(resultRaw) ? resultRaw['message_id'] : undefined;
  const result =
    typeof resultMsgId === 'number' ? { message_id: resultMsgId } : undefined;
  const paramsRaw = raw['parameters'];
  const retryAfterVal = isRecord(paramsRaw)
    ? paramsRaw['retry_after']
    : undefined;
  const retryAfter =
    typeof retryAfterVal === 'number' ? retryAfterVal : undefined;
  const errorCodeVal = raw['error_code'];
  const descriptionVal = raw['description'];
  return {
    ok,
    result,
    error_code: typeof errorCodeVal === 'number' ? errorCodeVal : undefined,
    description:
      typeof descriptionVal === 'string' ? descriptionVal : undefined,
    parameters:
      retryAfter !== undefined ? { retry_after: retryAfter } : undefined,
  };
}

export class TelegramNotifier {
  private readonly enabled: boolean;
  private readonly notificationIntervalMs: number;
  private readonly fetchImpl: FetchLike;
  private rateLimitedUntil = 0;

  constructor(private readonly options: TelegramNotifierOptions) {
    this.enabled = options.enabled ?? true;
    this.notificationIntervalMs = options.notificationIntervalMs ?? 2500;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async getOutboundCapability(): Promise<{
    ready: boolean;
    transport: 'bot_api' | 'relay' | 'none' | 'disabled';
  }> {
    if (!this.enabled) {
      return { ready: false, transport: 'disabled' };
    }
    const token = await this.options.getBotToken().catch(() => null);
    if (token) {
      return { ready: true, transport: 'bot_api' };
    }
    if (this.options.isRelayAvailable?.()) {
      return { ready: true, transport: 'relay' };
    }
    return { ready: false, transport: 'none' };
  }

  private reportError(error: unknown, botToken?: string | null): void {
    const raw = error instanceof Error ? error.message : String(error);
    const safe = redactRemoteSecrets(raw, botToken ? [botToken] : []);
    this.options.onError?.(safe);
  }

  private async callBotApi(
    method: 'sendMessage' | 'editMessageText',
    payload: TelegramSendMessageParams | TelegramEditMessageParams,
    attempt = 0,
  ): Promise<number | undefined> {
    if (!this.enabled) {
      return undefined;
    }
    const token = await this.options.getBotToken().catch(() => null);
    if (!token && !this.options.callRelayApi) {
      this.reportError(
        `Telegram ${method} skipped: no bot token configured and no relay transport available.`,
      );
      return undefined;
    }

    const now = Date.now();
    if (this.rateLimitedUntil > now) {
      const waitMs = Math.min(this.rateLimitedUntil - now, 10_000);
      await new Promise((r) => setTimeout(r, waitMs));
    }

    try {
      let httpStatus = 200;
      let parsed: TelegramApiResponse;
      if (token) {
        const response = await this.fetchImpl(
          `${TELEGRAM_API_BASE}/bot${token}/${method}`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(10_000),
          },
        );
        httpStatus = response.status;
        parsed = parseTelegramApiResponse(await response.json());
      } else {
        const relayResp = await this.options.callRelayApi!(method, payload);
        if (!relayResp) {
          this.reportError(
            `Telegram ${method} skipped: no bot token configured and no active cloud relay tunnel.`,
          );
          return undefined;
        }
        parsed = relayResp;
        httpStatus = parsed.ok ? 200 : (parsed.error_code ?? 502);
      }
      if (parsed.ok) {
        return parsed.result?.message_id;
      }

      if (httpStatus === 429 || parsed.error_code === 429) {
        const retryAfterSec = parsed.parameters?.retry_after ?? 2;
        const retryDelayMs = Math.min(
          Math.max(retryAfterSec, 1) * 1000,
          15_000,
        );
        this.rateLimitedUntil = Date.now() + retryDelayMs;
        if (attempt < 1) {
          await new Promise((r) => setTimeout(r, retryDelayMs));
          return await this.callBotApi(method, payload, attempt + 1);
        }
      }

      // Fallback to plain text if Telegram rejects HTML entities.
      if (
        payload.parse_mode &&
        (httpStatus === 400 || parsed.error_code === 400) &&
        parsed.description?.toLowerCase().includes('parse entities') &&
        attempt < 1
      ) {
        const { parse_mode: _dropped, ...rest } = payload;
        return await this.callBotApi(
          method,
          { ...rest, text: stripHtmlFormatting(rest.text) },
          attempt + 1,
        );
      }

      // Telegram returns 400 "message is not modified" when editing identical text; ignore quietly.
      if (
        parsed.description &&
        parsed.description.toLowerCase().includes('message is not modified')
      ) {
        return undefined;
      }

      this.reportError(
        `Telegram ${method} failed (${httpStatus}): ${parsed.description ?? 'unknown error'}`,
        token,
      );
      return undefined;
    } catch (error: unknown) {
      this.reportError(error, token);
      return undefined;
    }
  }

  async sendMessage(
    chatId: number,
    text: string,
    replyMarkup?: TelegramReplyMarkup,
    parseMode?: 'HTML',
  ): Promise<number | undefined> {
    return this.callBotApi('sendMessage', {
      chat_id: chatId,
      text: sanitizeTelegramText(text),
      ...(parseMode ? { parse_mode: parseMode } : {}),
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    });
  }

  async editMessageText(
    chatId: number,
    messageId: number,
    text: string,
    replyMarkup?: TelegramReplyMarkup,
    parseMode?: 'HTML',
  ): Promise<void> {
    await this.callBotApi('editMessageText', {
      chat_id: chatId,
      message_id: messageId,
      text: sanitizeTelegramText(text),
      ...(parseMode ? { parse_mode: parseMode } : {}),
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    });
  }

  async sendTaskStarted(task: RemoteTaskRecord): Promise<number | undefined> {
    const lines = [
      '<b>⚡ M31A Working</b>',
      '',
      `<b>📁 Workspace:</b> <code>${escapeHtml(task.workspaceId)}</code>`,
      `<b>🆔 Task ID:</b> <code>${escapeHtml(task.taskId)}</code>`,
      `<b>💬 Session:</b> <code>${escapeHtml(task.sessionId)}</code>`,
      '',
      `<b>Status:</b> ${escapeHtml(task.status)}`,
      task.lastActivity
        ? `<b>📌 Activity:</b> <i>${escapeHtml(task.lastActivity)}</i>`
        : '<i>Starting execution...</i>',
    ];
    const markup = compactKeyboardRows([
      [
        makeCallbackButton('📊 Check Status', `ui:st:${task.taskId}`),
        makeCallbackButton('🛑 Cancel Task', `ui:can:${task.taskId}`),
      ],
    ]);
    return this.sendMessage(task.chatId, lines.join('\n'), markup, 'HTML');
  }

  async sendPermissionRequest(
    approval: PendingApprovalSnapshot,
  ): Promise<number | undefined> {
    const lines = [
      '<b>🔐 M31A Permission Request</b>',
      '',
      `<b>📁 Workspace:</b> <code>${escapeHtml(approval.workspaceId)}</code>`,
      `<b>🆔 Task:</b> <code>${escapeHtml(approval.taskId)}</code>`,
      '',
      '<b>Operation:</b>',
      `<code>${escapeHtml(approval.operation)}</code>`,
    ];
    if (approval.target) {
      lines.push(
        '',
        '<b>Target:</b>',
        `<code>${escapeHtml(approval.target)}</code>`,
      );
    }
    if (approval.description) {
      lines.push('', '<b>Description:</b>', escapeHtml(approval.description));
    }
    if (approval.diffPreview) {
      lines.push(
        '',
        '<b>Diff preview:</b>',
        `<pre>${escapeHtml(approval.diffPreview)}</pre>`,
      );
    }
    const expiresInSec = Math.max(
      1,
      Math.round((approval.expiresAt - Date.now()) / 1000),
    );
    lines.push('', `<i>⏳ Expires in ${expiresInSec}s.</i>`);

    return this.sendMessage(
      approval.chatId,
      lines.join('\n'),
      {
        inline_keyboard: [
          [
            {
              text: '✅ Allow once',
              callback_data: `ap:a:${approval.approvalId}`,
            },
            {
              text: '🛑 Reject',
              callback_data: `ap:r:${approval.approvalId}`,
            },
          ],
        ],
      },
      'HTML',
    );
  }

  async updatePermissionResolved(
    approval: PendingApprovalSnapshot,
    outcomeLabel: string,
  ): Promise<void> {
    if (!approval.notificationMessageId) {
      return;
    }
    const lines = [
      `<b>🔐 M31A Permission Request (${escapeHtml(outcomeLabel)})</b>`,
      '',
      `<b>📁 Workspace:</b> <code>${escapeHtml(approval.workspaceId)}</code>`,
      `<b>🆔 Task:</b> <code>${escapeHtml(approval.taskId)}</code>`,
      `<b>Operation:</b> <code>${escapeHtml(approval.operation)}</code>`,
    ];
    if (approval.target) {
      lines.push(`<b>Target:</b> <code>${escapeHtml(approval.target)}</code>`);
    }
    await this.editMessageText(
      approval.chatId,
      approval.notificationMessageId,
      lines.join('\n'),
      { inline_keyboard: [] },
      'HTML',
    );
  }

  async sendTaskTerminalNotification(task: RemoteTaskRecord): Promise<void> {
    const header =
      task.status === 'succeeded'
        ? '<b>✅ M31A Task Completed</b>'
        : task.status === 'cancelled'
          ? '<b>🛑 M31A Task Cancelled</b>'
          : task.status === 'interrupted'
            ? '<b>⚠️ M31A Task Interrupted</b>'
            : '<b>❌ M31A Task Failed</b>';

    const lines = [
      header,
      '',
      `<b>📁 Workspace:</b> <code>${escapeHtml(task.workspaceId)}</code>`,
      `<b>🆔 Task ID:</b> <code>${escapeHtml(task.taskId)}</code>`,
      `<b>💬 Session:</b> <code>${escapeHtml(task.sessionId)}</code>`,
      `<b>Status:</b> ${escapeHtml(task.status)}`,
    ];

    if (task.summary) {
      lines.push('', '<b>📝 Summary:</b>', escapeHtml(task.summary));
    } else if (task.error) {
      lines.push('', '<b>❌ Reason:</b>', escapeHtml(task.error));
    }

    const rows: Array<Array<TelegramInlineKeyboardButton | null>> = [];
    if (task.status === 'succeeded' && task.finalResponse) {
      lines.push(
        '',
        `<i>Tap Full Result below or run</i> <code>/result ${escapeHtml(task.taskId)}</code>`,
      );
      rows.push([
        makeCallbackButton('📄 Full Result', `ui:out:${task.taskId}`),
        makeCallbackButton('📝 Summary', `ui:sum:${task.taskId}`),
      ]);
      rows.push([
        makeCallbackButton('📊 Status', 'ui:status'),
        makeCallbackButton('✨ New Session', 'ui:new'),
      ]);
    } else if (task.status === 'interrupted') {
      lines.push(
        '',
        `<i>Use</i> <code>/resume ${escapeHtml(task.sessionId)}</code> <i>when ready.</i>`,
      );
      rows.push([
        makeCallbackButton('▶️ Resume Session', `ui:res:${task.sessionId}`),
        makeCallbackButton('📊 Status', 'ui:status'),
      ]);
    } else {
      rows.push([
        makeCallbackButton('📊 Status', 'ui:status'),
        makeCallbackButton('💬 Sessions', 'ui:sessions'),
      ]);
    }

    await this.sendMessage(
      task.chatId,
      lines.join('\n'),
      compactKeyboardRows(rows),
      'HTML',
    );
  }

  /**
   * Batches progress updates for an active task and edits the task's Telegram
   * status message at a controlled interval without flooding the Bot API.
   */
  createProgressBatcher(options: {
    getTaskSnapshot: () => RemoteTaskRecord | undefined;
    onMessageId?: (messageId: number) => void;
  }): {
    recordActivity: (line: string) => void;
    recordResponseChunk: () => void;
    flush: (force?: boolean) => Promise<void>;
    stop: () => void;
  } {
    let timer: NodeJS.Timeout | undefined;
    let dirty = false;
    let stopped = false;
    let lastRenderedText = '';
    let lastSentAt = 0;
    let statusMessageId = options.getTaskSnapshot()?.notificationMessageId;
    let charCount = 0;
    const recentActivities: string[] = [];

    const render = (task: RemoteTaskRecord): string => {
      const lines = [
        '<b>⚡ M31A Task Progress</b>',
        '',
        `<b>📁 Workspace:</b> <code>${escapeHtml(task.workspaceId)}</code>`,
        `<b>🆔 Task ID:</b> <code>${escapeHtml(task.taskId)}</code>`,
        `<b>Status:</b> ${escapeHtml(task.status)}`,
      ];
      if (recentActivities.length > 0) {
        lines.push('', '<b>📌 Recent activity:</b>');
        for (const item of recentActivities.slice(-5)) {
          lines.push(`• ${escapeHtml(item)}`);
        }
      }
      if (charCount > 0) {
        lines.push('', `<i>✍️ Response chunks streamed: ${charCount}</i>`);
      }
      return lines.join('\n');
    };

    const flush = async (force = false): Promise<void> => {
      if (stopped && !force) {
        return;
      }
      const task = options.getTaskSnapshot();
      if (!task) {
        return;
      }
      if (!dirty && !force) {
        return;
      }
      const now = Date.now();
      if (!force && now - lastSentAt < this.notificationIntervalMs) {
        return;
      }
      dirty = false;
      const text = sanitizeTelegramText(render(task));
      if (!text || text === lastRenderedText) {
        return;
      }
      lastRenderedText = text;
      lastSentAt = now;

      const progressMarkup = compactKeyboardRows([
        [
          makeCallbackButton('📊 Status', `ui:st:${task.taskId}`),
          makeCallbackButton('🛑 Cancel', `ui:can:${task.taskId}`),
        ],
      ]);

      if (statusMessageId === undefined) {
        const createdId = await this.sendMessage(
          task.chatId,
          text,
          progressMarkup,
          'HTML',
        );
        if (createdId !== undefined) {
          statusMessageId = createdId;
          options.onMessageId?.(createdId);
        }
      } else {
        await this.editMessageText(
          task.chatId,
          statusMessageId,
          text,
          progressMarkup,
          'HTML',
        );
      }
    };

    const scheduleFlush = () => {
      if (stopped || timer) {
        return;
      }
      timer = setTimeout(() => {
        timer = undefined;
        void flush(false);
      }, this.notificationIntervalMs);
      timer.unref?.();
    };

    return {
      recordActivity: (line: string) => {
        if (stopped) {
          return;
        }
        const cleaned = sanitizeTelegramText(line, 180);
        if (!cleaned) {
          return;
        }
        if (recentActivities[recentActivities.length - 1] !== cleaned) {
          recentActivities.push(cleaned);
          if (recentActivities.length > 10) {
            recentActivities.shift();
          }
        }
        dirty = true;
        scheduleFlush();
      },
      recordResponseChunk: () => {
        if (stopped) {
          return;
        }
        charCount += 1;
        dirty = true;
        scheduleFlush();
      },
      flush,
      stop: () => {
        stopped = true;
        if (timer) {
          clearTimeout(timer);
          timer = undefined;
        }
      },
    };
  }
}
