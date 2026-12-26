/** Generic webhook connector: JSON POST out, authenticated normalized messages in. */
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type {
  ChatConnector,
  ChatMessage,
  ConnectorStatus,
  FetchLike,
  MessageHandler,
  OutboundMessage,
} from './types.js';

export interface WebhookConnectorOptions {
  /** Outbound webhook URL. */
  url: string;
  name?: string;
  description?: string;
  headers?: Record<string, string>;
  /** Optional shared secret for HMAC-SHA256 or Bearer inbound verification. */
  secret?: string;
  initialStatus?: ConnectorStatus;
  fetch?: FetchLike;
  clock?: () => number;
  idFactory?: () => string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function stringField(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

export class WebhookConnector implements ChatConnector {
  readonly name: string;
  readonly description: string;
  private readonly fetchImpl: FetchLike;
  private readonly handlers = new Set<MessageHandler>();
  private state: ConnectorStatus = 'stopped';

  constructor(private readonly options: WebhookConnectorOptions) {
    this.name = options.name ?? 'webhook';
    this.description =
      options.description ?? 'Generic JSON webhook chat connector';
    this.fetchImpl = options.fetch ?? globalThis.fetch;
    this.state = options.initialStatus ?? 'stopped';
  }

  async start(): Promise<void> {
    this.state = 'running';
  }

  async stop(): Promise<void> {
    this.state = 'stopped';
  }

  status(): ConnectorStatus {
    return this.state;
  }

  onMessage(handler: MessageHandler): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  hasSecret(): boolean {
    return Boolean(this.options.secret && this.options.secret.length > 0);
  }

  /**
   * Verify inbound HMAC-SHA256 (`x-m31a-signature` / `x-hub-signature-256`)
   * or Bearer `authorization` header against the configured secret.
   */
  verifyRequest(
    rawBody: string,
    headers: Record<string, string | undefined>,
  ): boolean {
    const secret = this.options.secret;
    if (!secret) {
      return false;
    }
    const sigHeader =
      headers['x-m31a-signature'] ?? headers['x-hub-signature-256'];
    if (sigHeader) {
      const normalized = sigHeader.trim().replace(/^sha256=/i, '');
      const expected = createHmac('sha256', secret)
        .update(rawBody)
        .digest('hex');
      if (normalized.length !== expected.length) {
        return false;
      }
      return timingSafeEqual(
        Buffer.from(normalized, 'utf8'),
        Buffer.from(expected, 'utf8'),
      );
    }
    const authHeader = headers['authorization'];
    if (authHeader) {
      const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
      const token = match?.[1]?.trim();
      if (!token || token.length !== secret.length) {
        return false;
      }
      return timingSafeEqual(
        Buffer.from(token, 'utf8'),
        Buffer.from(secret, 'utf8'),
      );
    }
    return false;
  }

  /** Normalize common webhook shapes into a ChatMessage. */
  normalizeInbound(payload: unknown): ChatMessage | undefined {
    if (typeof payload === 'string') {
      return {
        id: this.newId(),
        channel: 'default',
        sender: 'webhook',
        text: payload,
        timestamp: this.now(),
        raw: payload,
      };
    }
    if (!isRecord(payload)) {
      return undefined;
    }
    const textValue =
      payload['text'] ??
      (isRecord(payload['message']) ? payload['message']['text'] : undefined);
    if (typeof textValue !== 'string' || !textValue.trim()) {
      return undefined;
    }
    const senderValue = payload['sender'] ?? payload['from'];
    const senderName = isRecord(senderValue)
      ? stringField(senderValue['name'], 'webhook')
      : stringField(senderValue, 'webhook');
    return {
      id: this.newId(),
      channel: stringField(payload['channel'], 'default'),
      sender: senderName,
      text: textValue.trim(),
      timestamp: this.now(),
      raw: payload,
    };
  }

  /** Normalize, dispatch to subscribers, and return the resulting message. */
  async receive(payload: unknown): Promise<ChatMessage | undefined> {
    const message = this.normalizeInbound(payload);
    if (!message) {
      return undefined;
    }
    await Promise.all(
      [...this.handlers].map((handler) => Promise.resolve(handler(message))),
    );
    return message;
  }

  async send(message: OutboundMessage): Promise<void> {
    const targetUrl = this.options.url.trim();
    if (!targetUrl) {
      throw new Error(
        `connector "${this.name}" has no configured URL; add one with "m31a connect add ${this.name} <url>"`,
      );
    }
    const response = await this.fetchImpl(targetUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(this.options.headers ?? {}),
      },
      body: JSON.stringify({ channel: message.channel, text: message.text }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      throw new Error(`webhook delivery failed with status ${response.status}`);
    }
  }

  private newId(): string {
    return this.options.idFactory ? this.options.idFactory() : randomUUID();
  }

  private now(): number {
    return this.options.clock ? this.options.clock() : Date.now();
  }
}
