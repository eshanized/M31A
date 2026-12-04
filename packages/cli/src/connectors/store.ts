/** JSON-backed connector configuration store under `<dataDir>/connectors/`. */
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { ConnectorRegistry } from './registry.js';
import { WebhookConnector } from './webhook.js';

export interface StoredWebhookConnector {
  name: string;
  url: string;
  description?: string;
  headers?: Record<string, string>;
  secret?: string;
  enabled: boolean;
  createdAt: number;
}

interface PersistedConnectorState {
  version: 1;
  connectors: StoredWebhookConnector[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isStoredWebhookConnector(
  value: unknown,
): value is StoredWebhookConnector {
  if (!isRecord(value)) {
    return false;
  }
  const name = value['name'];
  const url = value['url'];
  return typeof name === 'string' && typeof url === 'string';
}

export class ConnectorStore {
  readonly filePath: string;
  private state: PersistedConnectorState = { version: 1, connectors: [] };

  constructor(dataDir: string, fileName = 'connectors.json') {
    this.filePath = join(resolve(dataDir), 'connectors', fileName);
    this.load();
  }

  /** Reload state from disk so multi-process changes stay visible. */
  reload(): void {
    this.load();
  }

  private load(): void {
    if (!existsSync(this.filePath)) {
      return;
    }
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.filePath, 'utf8'));
      if (
        !isRecord(parsed) ||
        parsed['version'] !== 1 ||
        !Array.isArray(parsed['connectors'])
      ) {
        return;
      }
      this.state = {
        version: 1,
        connectors: parsed['connectors'].filter(isStoredWebhookConnector),
      };
    } catch {
      this.state = { version: 1, connectors: [] };
    }
  }

  private persist(): void {
    mkdirSync(dirname(this.filePath), { recursive: true, mode: 0o700 });
    const tempPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
    writeFileSync(tempPath, `${JSON.stringify(this.state, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    renameSync(tempPath, this.filePath);
  }

  list(): StoredWebhookConnector[] {
    this.reload();
    return this.state.connectors.map((c) => ({ ...c }));
  }

  get(name: string): StoredWebhookConnector | undefined {
    this.reload();
    const key = name.trim().toLowerCase();
    const found = this.state.connectors.find(
      (c) => c.name.trim().toLowerCase() === key,
    );
    return found ? { ...found } : undefined;
  }

  upsert(input: {
    name: string;
    url: string;
    description?: string;
    headers?: Record<string, string>;
    secret?: string;
    enabled?: boolean;
  }): StoredWebhookConnector {
    this.reload();
    const name = input.name.trim();
    const url = input.url.trim();
    if (!name) {
      throw new Error('connector name is required');
    }
    if (!url) {
      throw new Error('connector url is required');
    }
    const key = name.toLowerCase();
    const existingIdx = this.state.connectors.findIndex(
      (c) => c.name.trim().toLowerCase() === key,
    );
    const existing =
      existingIdx >= 0 ? this.state.connectors[existingIdx] : undefined;
    const record: StoredWebhookConnector = {
      name,
      url,
      ...(input.description ? { description: input.description } : {}),
      ...(input.headers ? { headers: { ...input.headers } } : {}),
      ...(input.secret ? { secret: input.secret } : {}),
      enabled: input.enabled ?? true,
      createdAt: existing ? existing.createdAt : Date.now(),
    };
    if (existingIdx >= 0) {
      this.state.connectors[existingIdx] = record;
    } else {
      this.state.connectors.push(record);
    }
    this.persist();
    return { ...record };
  }

  setEnabled(
    name: string,
    enabled: boolean,
  ): StoredWebhookConnector | undefined {
    this.reload();
    const key = name.trim().toLowerCase();
    const found = this.state.connectors.find(
      (c) => c.name.trim().toLowerCase() === key,
    );
    if (!found) {
      return undefined;
    }
    found.enabled = enabled;
    this.persist();
    return { ...found };
  }

  remove(name: string): boolean {
    this.reload();
    const key = name.trim().toLowerCase();
    const before = this.state.connectors.length;
    this.state.connectors = this.state.connectors.filter(
      (c) => c.name.trim().toLowerCase() !== key,
    );
    if (this.state.connectors.length === before) {
      return false;
    }
    this.persist();
    return true;
  }

  toRegistry(): ConnectorRegistry {
    this.reload();
    const items = this.state.connectors.map(
      (entry) =>
        new WebhookConnector({
          name: entry.name,
          url: entry.url,
          description: entry.description,
          headers: entry.headers,
          secret: entry.secret,
          initialStatus: entry.enabled ? 'running' : 'stopped',
        }),
    );
    return new ConnectorRegistry(items);
  }
}
