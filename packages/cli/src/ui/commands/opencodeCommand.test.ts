import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ExternalSessionSummary,
  OpenCodeDiscoverySnapshot,
} from '@m31a/core';
import { opencodeCommand } from './opencodeCommand.js';
import { resumeCommand } from './resumeCommand.js';
import { chatCommand } from './chatCommand.js';
import { parseSlashCommand } from '../../utils/commands.js';
import type { CommandContext } from './types.js';

function makeSession(
  overrides: Partial<ExternalSessionSummary> = {},
): ExternalSessionSummary {
  return {
    provider: 'opencode',
    externalSessionId: 'ses_1',
    sourceInstance: 'cli:/usr/bin/opencode',
    title: 'Finish the thing',
    projectDirectory: '/nonexistent-m31a-test-project',
    createdAt: '2026-12-08T10:00:00.000Z',
    updatedAt: '2026-12-08T10:05:00.000Z',
    discoveryScope: 'global',
    sourceFingerprint: 'fp-1',
    ...overrides,
  };
}

function makeSnapshot(
  sessions: ExternalSessionSummary[],
): OpenCodeDiscoverySnapshot {
  return {
    state: 'ready',
    installed: true,
    executablePath: '/usr/bin/opencode',
    version: '2.4.6',
    apiAccessible: true,
    discoveryScope: 'global',
    sessions,
    lastRefreshedAt: '2026-12-08T10:06:00.000Z',
  };
}

interface MockDiscovery {
  getSnapshot: ReturnType<typeof vi.fn>;
  loadCachedMetadata: ReturnType<typeof vi.fn>;
  discoverSessions: ReturnType<typeof vi.fn>;
  refreshInBackground: ReturnType<typeof vi.fn>;
}

function makeDiscovery(sessions: ExternalSessionSummary[]): MockDiscovery {
  const snapshot = makeSnapshot(sessions);
  return {
    getSnapshot: vi.fn().mockReturnValue(snapshot),
    loadCachedMetadata: vi.fn().mockResolvedValue(snapshot),
    discoverSessions: vi.fn().mockResolvedValue(snapshot),
    refreshInBackground: vi.fn().mockResolvedValue(snapshot),
  };
}

function makeContext({
  enabled = true,
  discovery,
  continueExternalSession,
}: {
  enabled?: boolean;
  discovery?: MockDiscovery | undefined;
  continueExternalSession?: ReturnType<typeof vi.fn>;
} = {}): CommandContext {
  return {
    services: {
      agentContext: {
        config: {
          getExternalSessionConfig: () => ({ opencode: { enabled } }),
          getOpenCodeDiscoveryService: () => discovery,
        },
      },
      settings: {},
      git: undefined,
      logger: {},
    },
    ui: {
      addItem: vi.fn(),
      clear: vi.fn(),
      pendingItem: null,
      setPendingItem: vi.fn(),
      loadHistory: vi.fn(),
      toggleVoiceMode: vi.fn(),
      toggleDebugProfiler: vi.fn(),
      toggleVimEnabled: vi.fn(),
      reloadCommands: vi.fn(),
      openAgentConfigDialog: vi.fn(),
      extensionsUpdateState: new Map(),
      dispatchExtensionStateUpdate: vi.fn(),
      addConfirmUpdateExtensionRequest: vi.fn(),
      setConfirmationRequest: vi.fn(),
      removeComponent: vi.fn(),
      toggleBackgroundTasks: vi.fn(),
      toggleShortcutsHelp: vi.fn(),
      continueExternalSession,
    },
    session: { stats: {}, sessionShellAllowlist: new Set() },
  } as unknown as CommandContext;
}

function getSubCommand(name: string) {
  return opencodeCommand.subCommands?.find((c) => c.name === name);
}

describe('opencodeCommand', () => {
  let tempProjectDir: string;
  let sessions: ExternalSessionSummary[];

  beforeEach(() => {
    tempProjectDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'm31a-opencode-cmd-'),
    );
    sessions = [
      makeSession({
        externalSessionId: 'ses_1',
        title: 'First session',
        projectDirectory: tempProjectDir,
      }),
      makeSession({
        externalSessionId: 'ses_2',
        title: 'Second session',
        projectDirectory: tempProjectDir,
        sourceFingerprint: 'fp-2',
      }),
    ];
  });

  afterEach(() => {
    fs.rmSync(tempProjectDir, { recursive: true, force: true });
    vi.clearAllMocks();
  });

  it('exposes list, refresh, status, and continue subcommands', () => {
    expect(opencodeCommand.subCommands?.map((c) => c.name)).toEqual([
      'list',
      'refresh',
      'status',
      'continue',
    ]);
  });

  it('bare /opencode opens the session browser in the external view', async () => {
    const context = makeContext({ discovery: makeDiscovery(sessions) });
    const result = await opencodeCommand.action?.(context, '');
    expect(result).toEqual({
      type: 'dialog',
      dialog: 'sessionBrowser',
      props: { initialViewMode: 'external' },
    });
  });

  it('/opencode list opens the session browser in the external view', async () => {
    const context = makeContext({ discovery: makeDiscovery(sessions) });
    const result = await getSubCommand('list')?.action?.(context, '');
    expect(result).toEqual({
      type: 'dialog',
      dialog: 'sessionBrowser',
      props: { initialViewMode: 'external' },
    });
  });

  it('/opencode refresh forces discovery and opens the external view', async () => {
    const discovery = makeDiscovery(sessions);
    const context = makeContext({ discovery });
    const result = await getSubCommand('refresh')?.action?.(context, '');
    expect(discovery.refreshInBackground).toHaveBeenCalledWith('manual');
    expect(result).toEqual({
      type: 'dialog',
      dialog: 'sessionBrowser',
      props: { initialViewMode: 'external' },
    });
  });

  it('returns an error instead of a dialog when OpenCode sessions are disabled', async () => {
    const discovery = makeDiscovery(sessions);
    const context = makeContext({ enabled: false, discovery });
    const result = await opencodeCommand.action?.(context, '');
    expect(result).toMatchObject({
      type: 'message',
      messageType: 'error',
      content: expect.stringContaining('disabled'),
    });
    expect(discovery.refreshInBackground).not.toHaveBeenCalled();
  });

  it('returns an error when the discovery service is unavailable', async () => {
    const context = makeContext({ discovery: undefined });
    const result = await opencodeCommand.action?.(context, '');
    expect(result).toMatchObject({
      type: 'message',
      messageType: 'error',
      content: expect.stringContaining('discovery is unavailable'),
    });
  });

  it('/opencode status reports discovery state without opening a dialog', async () => {
    const context = makeContext({ discovery: makeDiscovery(sessions) });
    const result = await getSubCommand('status')?.action?.(context, '');
    expect(result).toMatchObject({
      type: 'message',
      messageType: 'info',
      content: expect.stringContaining('Sessions discovered: 2'),
    });
    expect(result).toMatchObject({
      content: expect.stringContaining('OpenCode v2.4.6'),
    });
  });

  it('parent action rejects unknown subcommands with usage', async () => {
    const context = makeContext({ discovery: makeDiscovery(sessions) });
    const result = await opencodeCommand.action?.(context, 'bogus');
    expect(result).toMatchObject({
      type: 'message',
      messageType: 'error',
      content: expect.stringContaining('Unknown /opencode subcommand "bogus"'),
    });
    expect(result).toMatchObject({
      content: expect.stringContaining('list, refresh, status, continue'),
    });
  });

  describe('continue subcommand', () => {
    it('continues by 1-based number using the discovered order', async () => {
      const discovery = makeDiscovery(sessions);
      const continueExternalSession = vi.fn().mockResolvedValue(undefined);
      const context = makeContext({ discovery, continueExternalSession });

      const result = await getSubCommand('continue')?.action?.(context, '2');

      expect(result).toBeUndefined();
      expect(continueExternalSession).toHaveBeenCalledWith(
        sessions[1],
        tempProjectDir,
      );
      expect(discovery.discoverSessions).not.toHaveBeenCalled();
    });

    it('continues by exact session ID', async () => {
      const continueExternalSession = vi.fn().mockResolvedValue(undefined);
      const context = makeContext({
        discovery: makeDiscovery(sessions),
        continueExternalSession,
      });

      await getSubCommand('continue')?.action?.(context, 'ses_1');

      expect(continueExternalSession).toHaveBeenCalledWith(
        sessions[0],
        tempProjectDir,
      );
    });

    it('accepts an explicit project directory override', async () => {
      const continueExternalSession = vi.fn().mockResolvedValue(undefined);
      const context = makeContext({
        discovery: makeDiscovery(sessions),
        continueExternalSession,
      });

      await getSubCommand('continue')?.action?.(
        context,
        `ses_1 ${tempProjectDir}`,
      );

      expect(continueExternalSession).toHaveBeenCalledWith(
        sessions[0],
        tempProjectDir,
      );
    });

    it('rediscovers sessions when the snapshot is still empty', async () => {
      const discovery = makeDiscovery(sessions);
      discovery.getSnapshot.mockReturnValue(makeSnapshot([]));
      discovery.loadCachedMetadata.mockResolvedValue(makeSnapshot([]));
      const continueExternalSession = vi.fn().mockResolvedValue(undefined);
      const context = makeContext({ discovery, continueExternalSession });

      await getSubCommand('continue')?.action?.(context, '1');

      expect(discovery.discoverSessions).toHaveBeenCalledWith({
        force: true,
        trigger: 'manual',
      });
      expect(continueExternalSession).toHaveBeenCalledWith(
        sessions[0],
        tempProjectDir,
      );
    });

    it('requires a selector', async () => {
      const continueExternalSession = vi.fn().mockResolvedValue(undefined);
      const context = makeContext({
        discovery: makeDiscovery(sessions),
        continueExternalSession,
      });

      const result = await getSubCommand('continue')?.action?.(context, '');

      expect(result).toMatchObject({
        type: 'message',
        messageType: 'error',
        content: expect.stringContaining('Usage: /opencode continue'),
      });
      expect(continueExternalSession).not.toHaveBeenCalled();
    });

    it('rejects unknown IDs and out-of-range numbers', async () => {
      const continueExternalSession = vi.fn().mockResolvedValue(undefined);
      const context = makeContext({
        discovery: makeDiscovery(sessions),
        continueExternalSession,
      });

      const unknownId = await getSubCommand('continue')?.action?.(
        context,
        'ses_nope',
      );
      expect(unknownId).toMatchObject({
        content: expect.stringContaining(
          'No OpenCode session found with ID "ses_nope"',
        ),
      });

      const outOfRange = await getSubCommand('continue')?.action?.(
        context,
        '9',
      );
      expect(outOfRange).toMatchObject({
        content: expect.stringContaining('No OpenCode session #9'),
      });
      expect(continueExternalSession).not.toHaveBeenCalled();
    });

    it('reports when no sessions were discovered', async () => {
      const discovery = makeDiscovery([]);
      const continueExternalSession = vi.fn().mockResolvedValue(undefined);
      const context = makeContext({ discovery, continueExternalSession });

      const result = await getSubCommand('continue')?.action?.(context, '1');

      expect(result).toMatchObject({
        content: expect.stringContaining('No OpenCode sessions discovered'),
      });
      expect(continueExternalSession).not.toHaveBeenCalled();
    });

    it('requires an explicit directory when the session has none', async () => {
      const orphan = makeSession({
        externalSessionId: 'ses_orphan',
        projectDirectory: undefined,
      });
      const continueExternalSession = vi.fn().mockResolvedValue(undefined);
      const context = makeContext({
        discovery: makeDiscovery([orphan]),
        continueExternalSession,
      });

      const result = await getSubCommand('continue')?.action?.(
        context,
        'ses_orphan',
      );

      expect(result).toMatchObject({
        content: expect.stringContaining('has no project directory'),
      });
      expect(continueExternalSession).not.toHaveBeenCalled();
    });

    it('rejects a session whose project directory no longer exists', async () => {
      const gone = makeSession({
        externalSessionId: 'ses_gone',
        projectDirectory: '/nonexistent-m31a-gone-project',
      });
      const continueExternalSession = vi.fn().mockResolvedValue(undefined);
      const context = makeContext({
        discovery: makeDiscovery([gone]),
        continueExternalSession,
      });

      const result = await getSubCommand('continue')?.action?.(
        context,
        'ses_gone',
      );

      expect(result).toMatchObject({
        content: expect.stringContaining('does not exist or is not accessible'),
      });
      expect(continueExternalSession).not.toHaveBeenCalled();
    });

    it('directs the user to the browser when direct continuation is unavailable', async () => {
      const context = makeContext({ discovery: makeDiscovery(sessions) });

      const result = await getSubCommand('continue')?.action?.(context, '1');

      expect(result).toMatchObject({
        content: expect.stringContaining('not available in this host'),
      });
    });

    it('surfaces continuation failures as an error message', async () => {
      const continueExternalSession = vi
        .fn()
        .mockRejectedValue(new Error('boom'));
      const context = makeContext({
        discovery: makeDiscovery(sessions),
        continueExternalSession,
      });

      const result = await getSubCommand('continue')?.action?.(context, '1');

      expect(result).toMatchObject({
        type: 'message',
        messageType: 'error',
        content: expect.stringContaining('Failed to continue'),
      });
      expect(result).toMatchObject({
        content: expect.stringContaining('boom'),
      });
    });

    it('parent action delegates continue arguments', async () => {
      const continueExternalSession = vi.fn().mockResolvedValue(undefined);
      const context = makeContext({
        discovery: makeDiscovery(sessions),
        continueExternalSession,
      });

      await opencodeCommand.action?.(context, 'continue ses_2');

      expect(continueExternalSession).toHaveBeenCalledWith(
        sessions[1],
        tempProjectDir,
      );
    });

    it('completes session IDs from the current snapshot', async () => {
      const context = makeContext({ discovery: makeDiscovery(sessions) });
      const completion = getSubCommand('continue')?.completion;

      await expect(completion?.(context, 'ses_')).resolves.toEqual([
        'ses_1',
        'ses_2',
      ]);
      await expect(completion?.(context, 'ses_2')).resolves.toEqual(['ses_2']);
    });
  });

  describe('integration with /resume and /chat', () => {
    it('is exposed under both /resume and /chat', () => {
      expect(
        resumeCommand.subCommands?.some((c) => c.name === 'opencode'),
      ).toBe(true);
      expect(chatCommand.subCommands?.some((c) => c.name === 'opencode')).toBe(
        true,
      );
    });

    it('parses /opencode continue through the shared slash parser', () => {
      const parsed = parseSlashCommand('/opencode continue 1', [
        opencodeCommand,
      ]);
      expect(parsed.commandToExecute?.name).toBe('continue');
      expect(parsed.args).toBe('1');
      expect(parsed.canonicalPath).toEqual(['opencode', 'continue']);
    });

    it('parses /resume opencode and /chat opencode continue through the shared slash parser', () => {
      const resumeParsed = parseSlashCommand('/resume opencode', [
        resumeCommand,
      ]);
      expect(resumeParsed.commandToExecute?.name).toBe('opencode');
      expect(resumeParsed.args).toBe('');

      const chatParsed = parseSlashCommand('/chat opencode continue ses_1', [
        chatCommand,
      ]);
      expect(chatParsed.commandToExecute?.name).toBe('continue');
      expect(chatParsed.args).toBe('ses_1');
      expect(chatParsed.canonicalPath).toEqual([
        'chat',
        'opencode',
        'continue',
      ]);
    });
  });
});
