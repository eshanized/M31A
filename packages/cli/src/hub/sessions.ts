/** In-memory session registry and bounded event log for the local hub. */
import { randomUUID } from 'node:crypto';

export interface HubEvent {
  id: string;
  sessionId: string;
  /** e.g. "text.delta", "tool.call", "session.attached". */
  type: string;
  payload: unknown;
  at: number;
  source?: string;
}

export interface HubSession {
  id: string;
  prompt?: string;
  workspaceRoot?: string;
  createdAt: number;
  /** Client ids currently attached to this session. */
  attached: Set<string>;
  events: HubEvent[];
}

export interface SessionSummary {
  id: string;
  prompt?: string;
  workspaceRoot?: string;
  createdAt: number;
  attachedClients: string[];
  eventCount: number;
}

export interface CreateSessionInput {
  id?: string;
  prompt?: string;
  workspaceRoot?: string;
}

const DEFAULT_MAX_EVENTS = 500;

export class SessionRegistry {
  private readonly sessions = new Map<string, HubSession>();

  constructor(
    private readonly options: { maxEvents?: number; clock?: () => number } = {},
  ) {}

  private now(): number {
    return this.options.clock ? this.options.clock() : Date.now();
  }

  create(input: CreateSessionInput = {}): HubSession {
    const id = input.id?.trim() || randomUUID();
    if (this.sessions.has(id)) {
      throw new Error(`session "${id}" already exists`);
    }
    const session: HubSession = {
      id,
      ...(input.prompt ? { prompt: input.prompt } : {}),
      ...(input.workspaceRoot ? { workspaceRoot: input.workspaceRoot } : {}),
      createdAt: this.now(),
      attached: new Set<string>(),
      events: [],
    };
    this.sessions.set(id, session);
    return session;
  }

  get(id: string): HubSession | undefined {
    return this.sessions.get(id);
  }

  has(id: string): boolean {
    return this.sessions.has(id);
  }

  list(): HubSession[] {
    return [...this.sessions.values()];
  }

  summaries(): SessionSummary[] {
    return this.list().map((session) => ({
      id: session.id,
      ...(session.prompt ? { prompt: session.prompt } : {}),
      ...(session.workspaceRoot
        ? { workspaceRoot: session.workspaceRoot }
        : {}),
      createdAt: session.createdAt,
      attachedClients: [...session.attached],
      eventCount: session.events.length,
    }));
  }

  remove(id: string): boolean {
    return this.sessions.delete(id);
  }

  attach(sessionId: string, clientId: string): HubSession | undefined {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return undefined;
    }
    session.attached.add(clientId);
    return session;
  }

  detach(sessionId: string, clientId: string): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return false;
    }
    return session.attached.delete(clientId);
  }

  clientsFor(sessionId: string): string[] {
    const session = this.sessions.get(sessionId);
    return session ? [...session.attached] : [];
  }

  recordEvent(
    sessionId: string,
    input: { type: string; payload?: unknown; source?: string },
  ): HubEvent | undefined {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return undefined;
    }
    const event: HubEvent = {
      id: randomUUID(),
      sessionId,
      type: input.type,
      payload: input.payload,
      at: this.now(),
      ...(input.source ? { source: input.source } : {}),
    };
    session.events.push(event);
    const max = this.options.maxEvents ?? DEFAULT_MAX_EVENTS;
    if (session.events.length > max) {
      session.events.splice(0, session.events.length - max);
    }
    return event;
  }
}
