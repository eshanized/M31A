const TELEGRAM_API_BASE = 'https://api.telegram.org';

export function redactBotToken(text, token) {
  let clean = String(text ?? '');
  if (token) {
    clean = clean.split(token).join('[REDACTED_TOKEN]');
  }
  return clean.replace(/\/bot\d{5,}:[A-Za-z0-9_-]{10,}/g, '/bot[REDACTED]');
}

export class TelegramBotApiClient {
  constructor(options = {}) {
    this.botToken = options.botToken ?? '';
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.apiBase = options.apiBase ?? TELEGRAM_API_BASE;
  }

  async callMethod(method, payload = {}) {
    if (!this.botToken) {
      return {
        ok: false,
        error_code: 500,
        description: 'TELEGRAM_BOT_TOKEN is not configured on cloud server.',
      };
    }
    try {
      const response = await this.fetchImpl(
        `${this.apiBase}/bot${this.botToken}/${method}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(35_000),
        },
      );
      const parsed = await response.json();
      if (!parsed || typeof parsed !== 'object') {
        return {
          ok: false,
          error_code: response.status,
          description: 'Invalid Telegram API JSON response.',
        };
      }
      return parsed;
    } catch (error) {
      return {
        ok: false,
        error_code: 502,
        description: redactBotToken(
          error instanceof Error ? error.message : String(error),
          this.botToken,
        ),
      };
    }
  }

  async callWithHtmlFallback(method, payload = {}) {
    const resp = await this.callMethod(method, payload);
    if (
      payload.parse_mode &&
      resp &&
      !resp.ok &&
      resp.error_code === 400 &&
      typeof resp.description === 'string' &&
      resp.description.toLowerCase().includes('parse entities')
    ) {
      const { parse_mode: _dropped, ...rest } = payload;
      const plainText = String(rest.text ?? '')
        .replace(/<[^>]+>/g, '')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, '&');
      return this.callMethod(method, { ...rest, text: plainText });
    }
    return resp;
  }

  sendMessage(payload) {
    return this.callWithHtmlFallback('sendMessage', payload);
  }

  editMessageText(payload) {
    return this.callWithHtmlFallback('editMessageText', payload);
  }

  answerCallbackQuery(payload) {
    return this.callMethod('answerCallbackQuery', payload);
  }

  getMe() {
    return this.callMethod('getMe', {});
  }

  getUpdates(payload = {}) {
    return this.callMethod('getUpdates', payload);
  }

  setMyCommands(commands) {
    return this.callMethod('setMyCommands', { commands });
  }
}
