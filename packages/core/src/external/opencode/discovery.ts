/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { EventEmitter } from 'node:events';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { z } from 'zod';
import type {
  ExternalInboxState,
  ExternalNormalizedTranscript,
  ExternalSessionSummary,
  ExternalTranscriptCompleteness,
  OpenCodeDiscoverySnapshot,
  OpenCodeIntegrationConfig,
} from '../types.js';
import { Storage } from '../../config/storage.js';
import { debugLogger } from '../../utils/debugLogger.js';
import {
  detectOpenCodeInstallation,
  probeOpenCodeServiceUrl,
  type CommandRunner,
  type ExecutableLookupEnv,
} from './executable.js';
import { OpenCodeApiError, OpenCodeClient } from './client.js';
import {
  normalizeOpenCodeSessionSummary,
  normalizeOpenCodeTranscript,
} from './parser.js';

const CACHE_FILENAME = 'opencode-discovery-cache.json';
const DEFAULT_MIN_REFRESH_INTERVAL_MS = 15_000;

interface PersistedDiscoveryCache {
  version: 1;
  lastRefreshedAt: string;
  executablePath?: string;
  versionString?: string;
  serverUrl?: string;
  discoveryScope?: 'global' | 'project';
  sessions: ExternalSessionSummary[];
  error?: string;
}

export interface OpenCodeDiscoveryServiceOptions {
  config?: Partial<OpenCodeIntegrationConfig>;
  cacheDir?: string;
  cwd?: string;
  minRefreshIntervalMs?: number;
  lookupEnv?: ExecutableLookupEnv;
  fetchFn?: typeof fetch;
  runCommand?: CommandRunner;
}

export type OpenCodeDiscoveryTrigger =
  | 'startup'
  | 'workspace_change'
  | 'resume_background'
  | 'session_browser_open'
  | 'manual';

export class OpenCodeDiscoveryService extends EventEmitter {
  private integrationConfig: OpenCodeIntegrationConfig;
  private readonly cacheFilePath: string;
  private cwd: string;
  private readonly minRefreshIntervalMs: number;
  private readonly lookupEnv?: ExecutableLookupEnv;
  private readonly fetchFn?: typeof fetch;
  private readonly runCommand?: CommandRunner;

  private snapshot: OpenCodeDiscoverySnapshot = {
    state: 'idle',
    installed: false,
    apiAccessible: false,
    sessions: [],
  };
  private lastRefreshStartedAt = 0;
  private inflightRefresh: Promise<OpenCodeDiscoverySnapshot> | null = null;
  private cacheLoaded = false;

  constructor(options: OpenCodeDiscoveryServiceOptions = {}) {
    super();
    this.integrationConfig = {
      enabled: options.config?.enabled ?? true,
      executablePath: options.config?.executablePath,
      serverUrl: options.config?.serverUrl,
    };
    const baseDir = options.cacheDir ?? Storage.getGlobalRuntimeDir();
    this.cacheFilePath = path.join(baseDir, CACHE_FILENAME);
    this.cwd = options.cwd ?? process.cwd();
    this.minRefreshIntervalMs =
      options.minRefreshIntervalMs ?? DEFAULT_MIN_REFRESH_INTERVAL_MS;
    this.lookupEnv = options.lookupEnv;
    this.fetchFn = options.fetchFn;
    this.runCommand = options.runCommand;
  }

  getSnapshot(): OpenCodeDiscoverySnapshot {
    return {
      ...this.snapshot,
      sessions: [...this.snapshot.sessions],
    };
  }

  updateConfig(config: Partial<OpenCodeIntegrationConfig>): void {
    this.integrationConfig = {
      ...this.integrationConfig,
      ...config,
    };
  }

  setWorkspaceDirectory(cwd: string): void {
    if (cwd && cwd !== this.cwd) {
      this.cwd = cwd;
      void this.refreshInBackground('workspace_change');
    }
  }

  async loadCachedMetadata(): Promise<OpenCodeDiscoverySnapshot> {
    if (this.cacheLoaded) {
      return this.getSnapshot();
    }
    this.cacheLoaded = true;
    try {
      const raw = await fs.readFile(this.cacheFilePath, 'utf8');
      const parsedJson: unknown = JSON.parse(raw);
      const CacheSchema = z.object({
        version: z.literal(1),
        lastRefreshedAt: z.string().optional(),
        executablePath: z.string().optional(),
        versionString: z.string().optional(),
        serverUrl: z.string().optional(),
        discoveryScope: z.enum(['global', 'project']).optional(),
        error: z.string().optional(),
        sessions: z.array(
          z.custom<ExternalSessionSummary>(
            (v) => typeof v === 'object' && v !== null,
          ),
        ),
      });
      const validated = CacheSchema.safeParse(parsedJson);
      if (validated.success) {
        const cache = validated.data;
        this.snapshot = {
          state: cache.sessions.length > 0 ? 'ready' : 'idle',
          installed: Boolean(cache.executablePath),
          executablePath: cache.executablePath,
          version: cache.versionString,
          apiAccessible: cache.sessions.length > 0,
          serverUrl: cache.serverUrl,
          discoveryScope: cache.discoveryScope,
          sessions: cache.sessions,
          lastRefreshedAt: cache.lastRefreshedAt,
          error: cache.error,
        };
      }
    } catch {
      // Cache does not exist or is unreadable; ignore cleanly.
    }
    return this.getSnapshot();
  }

  private async persistCache(): Promise<void> {
    try {
      await fs.mkdir(path.dirname(this.cacheFilePath), { recursive: true });
      const payload: PersistedDiscoveryCache = {
        version: 1,
        lastRefreshedAt:
          this.snapshot.lastRefreshedAt ?? new Date().toISOString(),
        executablePath: this.snapshot.executablePath,
        versionString: this.snapshot.version,
        serverUrl: this.snapshot.serverUrl,
        discoveryScope: this.snapshot.discoveryScope,
        sessions: this.snapshot.sessions,
        error: this.snapshot.error,
      };
      const tmpPath = `${this.cacheFilePath}.tmp-${process.pid}`;
      await fs.writeFile(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
      await fs.rename(tmpPath, this.cacheFilePath);
    } catch (error) {
      debugLogger.debug(
        `[OpenCodeDiscovery] Failed to persist discovery cache: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * Starts a non-blocking background discovery refresh. Safe to call during
   * startup, workspace switches, app resume, or dialog open without blocking M31A.
   */
  refreshInBackground(
    trigger: OpenCodeDiscoveryTrigger,
  ): Promise<OpenCodeDiscoverySnapshot> {
    return this.discoverSessions({
      force: trigger === 'manual',
      trigger,
    });
  }

  /**
   * Discovers OpenCode installation status and session metadata without fetching
   * complete message transcripts.
   */
  async discoverSessions(options?: {
    force?: boolean;
    trigger?: OpenCodeDiscoveryTrigger;
  }): Promise<OpenCodeDiscoverySnapshot> {
    if (!this.integrationConfig.enabled) {
      this.snapshot = {
        state: 'unavailable',
        installed: false,
        apiAccessible: false,
        sessions: [],
        error: 'OpenCode external session discovery is disabled in settings.',
      };
      this.emit('updated', this.getSnapshot());
      return this.getSnapshot();
    }

    await this.loadCachedMetadata();

    if (this.inflightRefresh) {
      return this.inflightRefresh;
    }

    const now = Date.now();
    if (
      !options?.force &&
      this.lastRefreshStartedAt > 0 &&
      now - this.lastRefreshStartedAt < this.minRefreshIntervalMs
    ) {
      return this.getSnapshot();
    }

    this.lastRefreshStartedAt = now;
    this.snapshot = {
      ...this.snapshot,
      state: 'discovering',
      error: undefined,
    };
    this.emit('updated', this.getSnapshot());

    this.inflightRefresh = this.performDiscovery().finally(() => {
      this.inflightRefresh = null;
    });
    return this.inflightRefresh;
  }

  private async performDiscovery(): Promise<OpenCodeDiscoverySnapshot> {
    try {
      const detection = await detectOpenCodeInstallation(
        this.integrationConfig.executablePath,
        this.lookupEnv,
      );

      let serverUrl = this.integrationConfig.serverUrl?.trim() || undefined;
      if (!serverUrl && detection.available && detection.executablePath) {
        serverUrl = await probeOpenCodeServiceUrl(
          detection.executablePath,
          this.runCommand ?? this.lookupEnv?.runCommand,
          this.lookupEnv?.env,
        );
      }

      if (!detection.available && !serverUrl) {
        this.snapshot = {
          state: 'unavailable',
          installed: false,
          apiAccessible: false,
          sessions: [],
          lastRefreshedAt: new Date().toISOString(),
          error:
            detection.error ??
            'OpenCode is not installed or unavailable on this system.',
        };
        this.emit('updated', this.getSnapshot());
        return this.getSnapshot();
      }

      const client = this.createClient(detection.executablePath, serverUrl);
      const listResult = await client.listSessions();

      const deduped = new Map<string, ExternalSessionSummary>();
      for (const rawSession of listResult.sessions) {
        try {
          const normalized = normalizeOpenCodeSessionSummary(rawSession, {
            sourceInstance: listResult.sourceInstance,
            discoveryScope: listResult.discoveryScope,
          });
          const existing = deduped.get(normalized.externalSessionId);
          if (
            !existing ||
            Date.parse(normalized.updatedAt) >= Date.parse(existing.updatedAt)
          ) {
            deduped.set(normalized.externalSessionId, normalized);
          }
        } catch (parseErr) {
          debugLogger.debug(
            `[OpenCodeDiscovery] Skipping malformed session summary: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`,
          );
        }
      }

      const sessions = Array.from(deduped.values()).sort(
        (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
      );

      this.snapshot = {
        state: 'ready',
        installed: detection.available,
        executablePath: detection.executablePath,
        version: detection.version,
        apiAccessible: true,
        serverUrl,
        discoveryScope: listResult.discoveryScope,
        sessions,
        lastRefreshedAt: new Date().toISOString(),
        ...(listResult.warnings.length > 0
          ? { error: listResult.warnings.join(' ') }
          : {}),
      };

      await this.persistCache();
      this.emit('updated', this.getSnapshot());
      return this.getSnapshot();
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : 'Failed to discover OpenCode sessions.';
      const isUnavailable =
        error instanceof OpenCodeApiError &&
        (error.code === 'NOT_INSTALLED' || error.code === 'SERVER_UNAVAILABLE');
      this.snapshot = {
        ...this.snapshot,
        state: isUnavailable ? 'unavailable' : 'error',
        apiAccessible: false,
        lastRefreshedAt: new Date().toISOString(),
        error: message,
      };
      this.emit('updated', this.getSnapshot());
      return this.getSnapshot();
    }
  }

  createClient(executablePath?: string, serverUrl?: string): OpenCodeClient {
    return new OpenCodeClient({
      executablePath:
        executablePath ??
        this.snapshot.executablePath ??
        this.integrationConfig.executablePath,
      serverUrl:
        serverUrl ??
        this.snapshot.serverUrl ??
        this.integrationConfig.serverUrl,
      cwd: this.cwd,
      env: this.lookupEnv?.env,
      fetchFn: this.fetchFn,
      runCommand: this.runCommand ?? this.lookupEnv?.runCommand,
    });
  }

  /**
   * Fetches and normalizes the complete transcript for a single selected
   * OpenCode session on demand (for Preview or Continue in M31A).
   */
  async fetchNormalizedTranscript(
    sessionId: string,
  ): Promise<ExternalNormalizedTranscript> {
    if (!this.snapshot.executablePath && !this.snapshot.serverUrl) {
      await this.discoverSessions({ force: true, trigger: 'manual' });
    }
    const client = this.createClient();
    const rawSession = await client.getSession(sessionId);
    const messagesResult = await client.getSessionMessages(sessionId);

    let messages = messagesResult.messages;
    const warnings: string[] = [];

    const transcriptCompleteness: ExternalTranscriptCompleteness =
      messagesResult.paginationFailed
        ? 'pagination_failed'
        : messagesResult.truncatedBySafetyLimit
          ? 'truncated'
          : 'complete';

    if (messagesResult.truncatedBySafetyLimit) {
      warnings.push(
        `Session ${sessionId} exceeded pagination page limit; retrieved ${messages.length} messages.`,
      );
    }
    if (messagesResult.paginationFailed && messagesResult.paginationError) {
      warnings.push(messagesResult.paginationError);
    }

    // Optionally supplement metadata/messages from experimental export ONLY if
    // message endpoint returned empty (never replace unsettled assistant turns,
    // and never to conceal a truncated/partially retrieved history).
    if (messages.length === 0 && transcriptCompleteness === 'complete') {
      const expExport = await client.getExperimentalSessionExport(sessionId);
      if (expExport?.messages && expExport.messages.length > 0) {
        messages = expExport.messages;
        warnings.push(
          'Used experimental OpenCode export endpoint because message history endpoint returned empty.',
        );
      }
    }

    // Pending inbox items are separate from delivered history. Retrieval
    // failure is recorded explicitly — never treated as a verified-empty
    // inbox. A 404/unsupported error after the session itself resolved
    // means this OpenCode version does not expose the inbox endpoint.
    let rawInboxItems: Array<Record<string, unknown>> = [];
    let inboxState: ExternalInboxState = 'unavailable';
    let inboxError: string | undefined;
    try {
      const inboxResult = await client.getSessionInbox(sessionId);
      rawInboxItems = inboxResult.items;
      inboxState = inboxResult.items.length > 0 ? 'complete' : 'empty';
    } catch (error) {
      inboxError = error instanceof Error ? error.message : String(error);
      inboxState =
        error instanceof OpenCodeApiError &&
        (error.code === 'SESSION_NOT_FOUND' ||
          error.code === 'UNSUPPORTED_VERSION')
          ? 'unsupported'
          : 'unavailable';
      warnings.push(
        `Pending OpenCode inbox could not be retrieved (${inboxState}): ${inboxError}`,
      );
    }

    const normalized = normalizeOpenCodeTranscript(rawSession, messages, {
      sourceInstance: client.getSourceInstance(),
      discoveryScope: this.snapshot.discoveryScope ?? 'global',
      providerVersion: this.snapshot.version,
      rawInboxItems,
      inboxState,
      ...(inboxError ? { inboxError } : {}),
      transcriptCompleteness,
    });
    normalized.warnings.push(...warnings);
    return normalized;
  }
}
