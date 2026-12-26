/** Minimal chat connector abstractions. No external chat SDKs are required. */
export interface ConnectorIo {
  writeln(text?: string): void;
  writeErr(text: string): void;
}

export interface ChatMessage {
  id: string;
  channel: string;
  sender: string;
  text: string;
  timestamp: number;
  raw?: unknown;
}

export interface OutboundMessage {
  channel: string;
  text: string;
}

export type ConnectorStatus = 'stopped' | 'running';
export type MessageHandler = (message: ChatMessage) => void | Promise<void>;

export interface FetchResponseLike {
  ok: boolean;
  status: number;
  text?: () => Promise<string>;
}

/** Small subset of `fetch` so tests can inject a fake without a network. */
export type FetchLike = (
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  },
) => Promise<FetchResponseLike>;

export interface ChatConnector {
  readonly name: string;
  readonly description: string;
  start(io?: ConnectorIo): Promise<void>;
  stop(io?: ConnectorIo): Promise<void>;
  status(): ConnectorStatus;
  onMessage(handler: MessageHandler): () => void;
  send(message: OutboundMessage): Promise<void>;
}
