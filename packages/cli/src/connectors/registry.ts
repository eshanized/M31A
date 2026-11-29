/** Connector registry with a generic webhook connector registered by default. */
import type { ChatConnector, ConnectorIo } from './types.js';
import { WebhookConnector } from './webhook.js';
import type { WebhookConnectorOptions } from './webhook.js';

export interface ConnectorSummary {
  name: string;
  description: string;
}

export function normalizeConnectorName(name: string): string {
  return name.trim().toLowerCase();
}

export class ConnectorRegistry {
  private readonly connectors = new Map<string, ChatConnector>();

  constructor(connectors: ChatConnector[] = []) {
    for (const connector of connectors) {
      this.register(connector);
    }
  }

  register(connector: ChatConnector): void {
    const key = normalizeConnectorName(connector.name);
    if (!key) {
      throw new Error('connector name is required');
    }
    if (this.connectors.has(key)) {
      throw new Error(`connector "${key}" is already registered`);
    }
    this.connectors.set(key, connector);
  }

  get(name: string): ChatConnector | undefined {
    return this.connectors.get(normalizeConnectorName(name));
  }

  has(name: string): boolean {
    return this.connectors.has(normalizeConnectorName(name));
  }

  list(): ConnectorSummary[] {
    return [...this.connectors.values()].map((connector) => ({
      name: connector.name,
      description: connector.description,
    }));
  }

  unregister(name: string): boolean {
    return this.connectors.delete(normalizeConnectorName(name));
  }

  async startAll(io?: ConnectorIo): Promise<void> {
    for (const connector of this.connectors.values()) {
      await connector.start(io);
    }
  }

  async stopAll(io?: ConnectorIo): Promise<void> {
    for (const connector of this.connectors.values()) {
      await connector.stop(io);
    }
  }
}

export function createDefaultConnectorRegistry(
  options: {
    webhook?: Partial<WebhookConnectorOptions>;
  } = {},
): ConnectorRegistry {
  const { url = '', ...rest } = options.webhook ?? {};
  return new ConnectorRegistry([new WebhookConnector({ url, ...rest })]);
}
