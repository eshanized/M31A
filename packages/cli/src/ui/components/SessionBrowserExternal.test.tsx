/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { render } from '../../test-utils/render.js';
import { waitFor } from '../../test-utils/async.js';
import type {
  Config,
  ExternalNormalizedTranscript,
  ExternalSessionSummary,
  OpenCodeDiscoverySnapshot,
} from '@m31a/core';
import { SessionBrowser, type SessionBrowserState } from './SessionBrowser.js';
import { ExternalSessionsPanel } from './SessionBrowser/ExternalSessionsPanel.js';
import { getSessionFiles } from '../../utils/sessionUtils.js';

const mockListAll = vi.fn().mockResolvedValue([]);

vi.mock('@m31a/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@m31a/core')>();
  class MockExternalImportRegistry {
    listAll = mockListAll;
  }
  return {
    ...actual,
    ExternalImportRegistry: MockExternalImportRegistry,
  };
});

const keypressHandlers: Array<(key: unknown) => void> = [];

vi.mock('../hooks/useTerminalSize.js', () => ({
  useTerminalSize: () => ({ columns: 150, rows: 30 }),
}));

vi.mock('../hooks/useKeypress.js', () => ({
  useKeypress: (
    handler: (key: unknown) => void,
    options: { isActive: boolean },
  ) => {
    if (options?.isActive) {
      keypressHandlers.push(handler);
    }
  },
}));

vi.mock('../../utils/sessionUtils.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../utils/sessionUtils.js')>();
  return {
    ...actual,
    getSessionFiles: vi.fn().mockResolvedValue([]),
  };
});

function triggerKey(
  partialKey: Partial<{
    name: string;
    shift: boolean;
    alt: boolean;
    ctrl: boolean;
    cmd: boolean;
    sequence: string;
  }>,
) {
  const handler = keypressHandlers[keypressHandlers.length - 1];
  if (!handler) {
    throw new Error('No keypress handler registered');
  }
  act(() => {
    handler({
      name: '',
      shift: false,
      alt: false,
      ctrl: false,
      cmd: false,
      insertable: false,
      sequence: '',
      ...partialKey,
    });
  });
}

describe('SessionBrowser external OpenCode integration', () => {
  let tempProjectDir: string;

  beforeEach(() => {
    keypressHandlers.length = 0;
    tempProjectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm31a-sb-ext-'));
    vi.mocked(getSessionFiles).mockResolvedValue([]);
    mockListAll.mockReset();
    mockListAll.mockResolvedValue([]);
  });

  afterEach(() => {
    fs.rmSync(tempProjectDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('discovers OpenCode sessions, previews transcript on demand, shows source details, refreshes, and continues in M31A', async () => {
    const emitter = new EventEmitter();
    const snapshot: OpenCodeDiscoverySnapshot = {
      state: 'ready',
      installed: true,
      executablePath: '/usr/bin/opencode',
      version: '2.4.6',
      apiAccessible: true,
      discoveryScope: 'global',
      error: 'Session discovery is incomplete; older sessions may be missing.',
      sessions: [
        {
          provider: 'opencode',
          externalSessionId: 'ses_ext_1',
          sourceInstance: 'cli:/usr/bin/opencode',
          title: 'Finish OpenCode integration',
          projectId: 'proj_1',
          projectDirectory: tempProjectDir,
          createdAt: '2026-12-08T10:00:00.000Z',
          updatedAt: new Date().toISOString(),
          isActive: true,
          hasInterruptedTurn: true,
          outcome: 'failed',
          discoveryScope: 'global',
          sourceFingerprint: 'fp-1',
        },
      ],
    };

    const transcript: ExternalNormalizedTranscript = {
      provider: 'opencode',
      parserVersion: '1.0.0',
      providerVersion: '2.4.6',
      session: snapshot.sessions[0],
      messages: [
        {
          id: 'm1',
          kind: 'user',
          timestamp: '2026-12-08T10:00:01.000Z',
          text: 'Please finish the OpenCode parser',
          toolActivities: [],
          fileReferences: [],
        },
        {
          id: 'm2',
          kind: 'assistant',
          timestamp: '2026-12-08T10:00:02.000Z',
          text: 'Running tests before quota error',
          toolActivities: [
            {
              id: 't1',
              name: 'bash',
              state: 'completed',
              command: 'npm test',
              exitCode: 0,
            },
          ],
          fileReferences: [],
          isIncomplete: true,
          error: { type: 'provider.free-limit', message: 'Quota exceeded' },
        },
      ],
      snapshotTakenAt: '2026-12-08T10:01:00.000Z',
      snapshotIsActive: true,
      hasInterruptedTurn: true,
      sourceFingerprint: 'fp-1',
      warnings: [],
    };

    const discoverSessions = vi.fn().mockResolvedValue(snapshot);
    const fetchNormalizedTranscript = vi.fn().mockResolvedValue(transcript);
    const discoveryService = Object.assign(emitter, {
      getSnapshot: () => snapshot,
      loadCachedMetadata: vi.fn().mockResolvedValue(snapshot),
      refreshInBackground: vi.fn().mockResolvedValue(snapshot),
      discoverSessions,
      fetchNormalizedTranscript,
    });

    const config = {
      storage: {
        getProjectTempDir: () => path.join(tempProjectDir, '.tmp'),
      },
      getSessionId: () => 'native-current',
      getProjectRoot: () => tempProjectDir,
      getOpenCodeDiscoveryService: () => discoveryService,
    } as unknown as Config;

    const onContinueExternalSession = vi.fn().mockResolvedValue(undefined);

    let rendered!: Awaited<ReturnType<typeof render>>;
    await act(async () => {
      rendered = await render(
        <SessionBrowser
          config={config}
          onResumeSession={vi.fn()}
          onContinueExternalSession={onContinueExternalSession}
          onDeleteSession={vi.fn().mockResolvedValue(undefined)}
          onExit={vi.fn()}
        />,
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    const { lastFrame, waitUntilReady } = rendered;

    await waitFor(() => {
      expect(lastFrame()).toContain('OpenCode External Sessions: 1 discovered');
    });

    // Switch to External OpenCode view
    triggerKey({ sequence: 'e' });
    await act(async () => {
      await waitUntilReady();
    });
    expect(lastFrame()).toContain('OpenCode External Sessions');
    expect(lastFrame()).toContain('Session discovery is incomplete');
    expect(lastFrame()).toContain('Finish OpenCode integration');
    expect(lastFrame()).toContain('[ACTIVE]');
    expect(lastFrame()).toContain('[INTERRUPTED]');

    // Preview on demand
    await act(async () => {
      triggerKey({ sequence: 'i' });
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(fetchNormalizedTranscript).toHaveBeenCalledWith('ses_ext_1');
      expect(lastFrame()).toContain('Please finish the OpenCode parser');
      expect(lastFrame()).toContain('Tools (read-only): bash[completed]');
    });

    // Source details
    triggerKey({ sequence: 'D' });
    await act(async () => {
      await waitUntilReady();
    });
    expect(lastFrame()).toContain('External Session ID: ses_ext_1');
    expect(lastFrame()).toContain('Fingerprint: fp-1');

    // Manual refresh
    triggerKey({ sequence: 'R' });
    await act(async () => {
      await waitUntilReady();
    });
    expect(discoverSessions).toHaveBeenCalledWith({
      force: true,
      trigger: 'manual',
    });

    // Continue in M31A
    await act(async () => {
      triggerKey({ name: 'enter' });
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(onContinueExternalSession).toHaveBeenCalledWith(
        expect.objectContaining({ externalSessionId: 'ses_ext_1' }),
        tempProjectDir,
      );
    });
  });

  it('covers keyboard navigation, paging, preview variants, prompt confirmation, errors, and live updates', async () => {
    const otherExistingDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'm31a-sb-other-'),
    );
    try {
      const makeSummary = (
        idx: number,
        overrides: Partial<ExternalSessionSummary> = {},
      ): ExternalSessionSummary => ({
        provider: 'opencode',
        externalSessionId: `ses_${idx}`,
        sourceInstance: 'cli:/usr/bin/opencode',
        title: `Session #${idx} ${'x'.repeat(120)}`,
        projectDirectory: tempProjectDir,
        createdAt: '2026-12-08T10:00:00.000Z',
        updatedAt: new Date(Date.now() - idx * 60_000).toISOString(),
        isActive: false,
        hasInterruptedTurn: false,
        discoveryScope: 'global',
        sourceFingerprint: `fp-${idx}`,
        ...overrides,
      });

      const sessions: ExternalSessionSummary[] = [
        makeSummary(0, { projectDirectory: undefined }),
        makeSummary(1, {
          projectDirectory: path.join(tempProjectDir, 'missing'),
        }),
        makeSummary(2, { projectDirectory: otherExistingDir }),
        ...Array.from({ length: 16 }, (_, k) => makeSummary(k + 3)),
      ];

      mockListAll.mockResolvedValue([
        {
          version: 1,
          provider: 'opencode',
          externalSessionId: 'ses_0',
          sourceInstance: 'cli:/usr/bin/opencode',
          nativeSessionId: 'nat-0',
          nativeFilePath: '/tmp/nat-0.jsonl',
          projectDirectory: tempProjectDir,
          sourceFingerprint: 'fp-0',
          importedAt: '2026-12-08T10:00:00.000Z',
          updatedAt: '2026-12-08T10:00:00.000Z',
          continuedInM31a: true,
        },
        {
          version: 1,
          provider: 'opencode',
          externalSessionId: 'ses_1',
          sourceInstance: 'cli:/usr/bin/opencode',
          nativeSessionId: 'nat-1',
          nativeFilePath: '/tmp/nat-1.jsonl',
          projectDirectory: tempProjectDir,
          sourceFingerprint: 'fp-1',
          importedAt: '2026-12-08T10:00:00.000Z',
          updatedAt: '2026-12-08T10:00:00.000Z',
          continuedInM31a: false,
        },
        {
          version: 1,
          provider: 'opencode',
          externalSessionId: 'ses_2',
          sourceInstance: 'cli:/usr/bin/opencode',
          nativeSessionId: 'nat-2',
          nativeFilePath: '/tmp/nat-2.jsonl',
          projectDirectory: tempProjectDir,
          sourceFingerprint: 'fp-old',
          importedAt: '2026-12-08T10:00:00.000Z',
          updatedAt: '2026-12-08T10:00:00.000Z',
          continuedInM31a: false,
        },
      ]);

      vi.mocked(getSessionFiles).mockResolvedValue([
        {
          id: 'nat-curr',
          file: 'nat-curr.jsonl',
          fileName: 'nat-curr.jsonl',
          startTime: '2026-12-08T09:00:00.000Z',
          lastUpdated: '2026-12-08T10:00:00.000Z',
          messageCount: 2,
          displayName: 'Native one',
          firstUserMessage: 'Hello',
          isCurrentSession: true,
          index: 0,
        },
      ]);

      const emitter = new EventEmitter();
      const snapshot: OpenCodeDiscoverySnapshot = {
        state: 'ready',
        installed: true,
        apiAccessible: true,
        discoveryScope: 'global',
        sessions,
      };

      const fetchNormalizedTranscript = vi
        .fn()
        .mockResolvedValueOnce({
          provider: 'opencode',
          parserVersion: '1.0.0',
          session: sessions[0],
          messages: [
            {
              id: 'u-long',
              kind: 'user',
              timestamp: '2026-12-08T10:00:00.000Z',
              text: 'U'.repeat(280),
              toolActivities: [],
              fileReferences: [],
            },
            {
              id: 'a-long',
              kind: 'assistant',
              timestamp: '2026-12-08T10:00:01.000Z',
              text: 'A'.repeat(280),
              toolActivities: [],
              fileReferences: [],
              isIncomplete: true,
            },
            {
              id: 'sh-1',
              kind: 'shell',
              timestamp: '2026-12-08T10:00:02.000Z',
              text: '',
              toolActivities: [],
              fileReferences: [],
              shellCommand: 'npm run lint',
              shellExitCode: 1,
            },
            {
              id: 'sh-2',
              kind: 'shell',
              timestamp: '2026-12-08T10:00:03.000Z',
              text: '',
              toolActivities: [],
              fileReferences: [],
              shellCommand: 'echo running',
            },
          ],
          snapshotTakenAt: '2026-12-08T10:01:00.000Z',
          snapshotIsActive: false,
          hasInterruptedTurn: true,
          sourceFingerprint: 'fp-0',
          warnings: [],
        } satisfies ExternalNormalizedTranscript)
        .mockRejectedValueOnce(new Error('network timeout'))
        .mockRejectedValueOnce('raw preview fail');

      const discoveryService = Object.assign(emitter, {
        getSnapshot: () => snapshot,
        loadCachedMetadata: vi.fn().mockResolvedValue(snapshot),
        refreshInBackground: vi.fn().mockResolvedValue(snapshot),
        discoverSessions: vi.fn().mockResolvedValue(snapshot),
        fetchNormalizedTranscript,
      });

      const onExit = vi.fn();
      const onContinueExternalSession = vi
        .fn()
        .mockRejectedValueOnce(new Error('import exploded'))
        .mockRejectedValueOnce('raw continue fail')
        .mockResolvedValue(undefined);

      const config = {
        storage: {
          getProjectTempDir: () => path.join(tempProjectDir, '.tmp'),
        },
        getSessionId: () => 'nat-curr',
        getProjectRoot: () => tempProjectDir,
        getOpenCodeDiscoveryService: () => discoveryService,
      } as unknown as Config;

      let rendered!: Awaited<ReturnType<typeof render>>;
      await act(async () => {
        rendered = await render(
          <SessionBrowser
            config={config}
            onResumeSession={vi.fn()}
            onContinueExternalSession={onContinueExternalSession}
            onDeleteSession={vi.fn().mockResolvedValue(undefined)}
            onExit={onExit}
          />,
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(rendered.lastFrame()).toContain('Source: Native M31A');
        expect(rendered.lastFrame()).toContain('19 discovered');
      });

      // Emit live update event (including listAll error fallback coverage)
      await act(async () => {
        emitter.emit('updated', snapshot);
        await Promise.resolve();
      });

      // Switch native -> external with Tab, then back and forth with e
      triggerKey({ name: 'tab' });
      await act(async () => {
        await rendered.waitUntilReady();
      });
      expect(rendered.lastFrame()).toContain('continued');
      triggerKey({ sequence: 'e' });
      triggerKey({ name: 'tab' });

      // Preview ses_0 (long msg + incomplete turn + shell) then close with Esc
      await act(async () => {
        triggerKey({ sequence: 'i' });
        await Promise.resolve();
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(rendered.lastFrame()).toContain('INTERRUPTED: incomplete turn');
        expect(rendered.lastFrame()).toContain(
          'Shell (read-only): npm run lint exit=1',
        );
      });
      triggerKey({ name: 'escape' }); // closes preview

      // Details toggle D twice + reopen + Esc closes details
      triggerKey({ sequence: 'D' });
      await act(async () => {
        await rendered.waitUntilReady();
      });
      expect(rendered.lastFrame()).toContain('External Session ID: ses_0');
      triggerKey({ sequence: 'D' }); // toggle off
      triggerKey({ sequence: 'D' }); // reopen
      triggerKey({ name: 'escape' }); // closes details

      // Missing projectDirectory opens prompt: type, backspace, unhandled key, Esc cancels
      triggerKey({ sequence: 'c' });
      await act(async () => {
        await rendered.waitUntilReady();
      });
      expect(rendered.lastFrame()).toContain('no project directory metadata');
      triggerKey({ sequence: 'x' });
      triggerKey({ name: 'backspace' });
      triggerKey({ name: 'up' });
      triggerKey({ name: 'escape' });

      // Reopen prompt and confirm with enter -> triggers rejecting Error onContinueExternalSession
      triggerKey({ sequence: 'c' });
      await act(async () => {
        triggerKey({ name: 'enter' });
        await Promise.resolve();
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(rendered.lastFrame()).toContain('import exploded');
      });

      // Move down to ses_1 (nonexistent directory) + preview Error reject + open nonexistent prompt
      triggerKey({ name: 'down' });
      await act(async () => {
        triggerKey({ sequence: 'i' });
        await Promise.resolve();
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(rendered.lastFrame()).toContain(
          'Preview unavailable: network timeout',
        );
      });
      triggerKey({ sequence: 'i' }); // toggle off
      triggerKey({ name: 'enter' }); // ses_1 nonexistent dir prompt
      await waitFor(() => {
        // Normalize box borders and wrapping whitespace because long temp paths
        // (e.g. macOS /var/folders/...) wrap the prompt across lines.
        const normalizedFrame = (rendered.lastFrame() ?? '').replace(
          /[│\s]+/g,
          ' ',
        );
        expect(normalizedFrame).toContain('does not exist or is');
      });
      triggerKey({ name: 'escape' });

      // Move down to ses_2 (mismatched existing directory) + preview string reject + confirm -> string error reject
      triggerKey({ name: 'down' });
      await act(async () => {
        triggerKey({ sequence: 'i' });
        await Promise.resolve();
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(rendered.lastFrame()).toContain('Preview unavailable.');
      });
      triggerKey({ sequence: 'i' });
      triggerKey({ name: 'enter' }); // differs from current workspace
      await waitFor(() => {
        // The sentence wraps across bordered lines at narrow widths;
        // assert both fragments on the whitespace-normalized frame.
        const normalizedFrame = rendered.lastFrame().replace(/\s+/g, ' ');
        expect(normalizedFrame).toContain('differs from');
        expect(normalizedFrame).toContain('current workspace');
      });
      await act(async () => {
        triggerKey({ name: 'enter' });
        await Promise.resolve();
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(rendered.lastFrame()).toContain('raw continue fail');
      });

      // Paging & scrolling (pagedown, down, up, pageup)
      triggerKey({ name: 'pagedown' });
      triggerKey({ name: 'down' });
      triggerKey({ name: 'up' });
      triggerKey({ name: 'pageup' });

      // Ctrl+R manual refresh + unhandled external key
      triggerKey({ ctrl: true, name: 'r' });
      triggerKey({ sequence: 'z' });

      // Empty snapshot in external view -> key ignored when !selectedExt
      await act(async () => {
        emitter.emit('updated', {
          state: 'ready',
          installed: true,
          apiAccessible: true,
          sessions: [],
        });
        await Promise.resolve();
      });
      triggerKey({ sequence: 'i' });

      // applyExternalSnapshot catch path + Escape / q exits
      mockListAll.mockRejectedValueOnce(new Error('registry broken'));
      await act(async () => {
        emitter.emit('updated', snapshot);
        await Promise.resolve();
      });
      triggerKey({ sequence: 'q' });
      triggerKey({ name: 'escape' });
      expect(onExit).toHaveBeenCalledTimes(2);
    } finally {
      fs.rmSync(otherExistingDir, { recursive: true, force: true });
    }
  });

  it('opens directly in the external OpenCode view when initialViewMode is external', async () => {
    const emitter = new EventEmitter();
    const snapshot: OpenCodeDiscoverySnapshot = {
      state: 'ready',
      installed: true,
      executablePath: '/usr/bin/opencode',
      version: '2.4.6',
      apiAccessible: true,
      discoveryScope: 'global',
      sessions: [
        {
          provider: 'opencode',
          externalSessionId: 'ses_direct',
          sourceInstance: 'cli:/usr/bin/opencode',
          title: 'Directly opened OpenCode session',
          projectDirectory: tempProjectDir,
          createdAt: '2026-12-08T10:00:00.000Z',
          updatedAt: '2026-12-08T10:00:00.000Z',
          discoveryScope: 'global',
          sourceFingerprint: 'fp-direct',
        },
      ],
    };
    const discoveryService = Object.assign(emitter, {
      getSnapshot: () => snapshot,
      loadCachedMetadata: vi.fn().mockResolvedValue(snapshot),
      refreshInBackground: vi.fn().mockResolvedValue(snapshot),
      discoverSessions: vi.fn().mockResolvedValue(snapshot),
      fetchNormalizedTranscript: vi.fn(),
    });
    const config = {
      storage: {
        getProjectTempDir: () => path.join(tempProjectDir, '.tmp'),
      },
      getSessionId: () => 'native-current',
      getProjectRoot: () => tempProjectDir,
      getOpenCodeDiscoveryService: () => discoveryService,
    } as unknown as Config;

    let rendered!: Awaited<ReturnType<typeof render>>;
    await act(async () => {
      rendered = await render(
        <SessionBrowser
          config={config}
          onResumeSession={vi.fn()}
          onContinueExternalSession={vi.fn().mockResolvedValue(undefined)}
          onDeleteSession={vi.fn().mockResolvedValue(undefined)}
          onExit={vi.fn()}
          initialViewMode="external"
        />,
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    const { lastFrame, waitUntilReady } = rendered;

    await waitFor(() => {
      expect(lastFrame()).toContain('OpenCode External Sessions (1 discovered');
    });
    await waitFor(() => {
      expect(lastFrame()).toContain('Directly opened OpenCode session');
    });
    await act(async () => {
      await waitUntilReady();
    });
  });

  it('handles missing onContinueExternalSession handler and renders all ExternalSessionsPanel states', async () => {
    const emitter = new EventEmitter();
    const snapshot: OpenCodeDiscoverySnapshot = {
      state: 'ready',
      installed: true,
      apiAccessible: true,
      discoveryScope: 'global',
      sessions: [
        {
          provider: 'opencode',
          externalSessionId: 'ses_no_handler',
          sourceInstance: 'cli',
          title: 'No Handler',
          projectDirectory: tempProjectDir,
          createdAt: '2026-12-08T10:00:00.000Z',
          updatedAt: '2026-12-08T10:00:00.000Z',
          isActive: false,
          hasInterruptedTurn: false,
          discoveryScope: 'global',
          sourceFingerprint: 'fp-nh',
        },
      ],
    };
    const discoveryService = Object.assign(emitter, {
      getSnapshot: () => snapshot,
      loadCachedMetadata: vi.fn().mockResolvedValue(snapshot),
      refreshInBackground: vi.fn().mockResolvedValue(snapshot),
      discoverSessions: vi.fn().mockResolvedValue(snapshot),
      fetchNormalizedTranscript: vi.fn(),
    });
    const config = {
      storage: {
        getProjectTempDir: () => path.join(tempProjectDir, '.tmp'),
      },
      getSessionId: () => 'nat-nh',
      getProjectRoot: () => tempProjectDir,
      getOpenCodeDiscoveryService: () => discoveryService,
    } as unknown as Config;

    let rendered!: Awaited<ReturnType<typeof render>>;
    await act(async () => {
      rendered = await render(
        <SessionBrowser
          config={config}
          onResumeSession={vi.fn()}
          onDeleteSession={vi.fn().mockResolvedValue(undefined)}
          onExit={vi.fn()}
        />,
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    triggerKey({ sequence: 'e' });
    triggerKey({ name: 'enter' });
    await act(async () => {
      await rendered.waitUntilReady();
    });
    expect(rendered.lastFrame()).toContain(
      'External session continuation handler is not configured.',
    );

    // Direct ExternalSessionsPanel render states
    const baseState = {
      terminalWidth: 120,
      externalActiveIndex: 1,
      externalScrollOffset: 1,
      externalContinuing: true,
      externalContinueError: 'continue boom',
      externalProjectPrompt: {
        session: snapshot.sessions[0],
        input: tempProjectDir,
        reason: 'Confirm target dir',
      },
    } as unknown as SessionBrowserState;

    const fullSession: ExternalSessionSummary = {
      provider: 'opencode',
      externalSessionId: 'ses_p1',
      sourceInstance: 'http://localhost',
      title: 'Panel Full',
      parentSessionId: 'ses_parent',
      createdAt: '',
      updatedAt: '2026-12-08T10:00:00.000Z',
      messageCount: 12,
      importStatus: 'source_updated',
      importedNativeSessionId: 'nat_123',
      outcome: 'completed',
      isActive: false,
      hasInterruptedTurn: false,
      discoveryScope: 'project',
      sourceFingerprint: 'fp-p1',
    };

    const panelStates: SessionBrowserState[] = [
      {
        ...baseState,
        externalSnapshot: {
          state: 'discovering',
          installed: true,
          apiAccessible: false,
          discoveryScope: 'project',
          sessions: [],
          error: 'fatal error',
        },
        externalSessions: [],
      },
      {
        ...baseState,
        externalSnapshot: {
          state: 'unavailable',
          installed: false,
          apiAccessible: true,
          sessions: [],
          error: 'warning note',
        },
        externalSessions: [],
      },
      {
        ...baseState,
        externalSnapshot: {
          state: 'ready',
          installed: true,
          apiAccessible: true,
          sessions: [],
        },
        externalSessions: [],
      },
      {
        ...baseState,
        externalSnapshot: {
          state: 'ready',
          installed: true,
          apiAccessible: true,
          sessions: [fullSession],
        },
        externalSessions: [
          {
            ...fullSession,
            externalSessionId: 'ses_p0',
            importStatus: 'imported',
          },
          fullSession,
        ],
        externalDetailsSession: fullSession,
        externalPreviewSession: fullSession,
        externalPreviewLoading: true,
        externalPreviewText: '',
      },
      {
        ...baseState,
        externalSnapshot: {
          state: 'ready',
          installed: true,
          apiAccessible: true,
          sessions: [fullSession],
        },
        externalSessions: [{ ...fullSession, projectDirectory: '/' }],
        externalActiveIndex: 0,
        externalScrollOffset: 0,
        externalPreviewSession: fullSession,
        externalPreviewLoading: false,
        externalPreviewText: '',
      },
      {
        ...baseState,
        externalSnapshot: undefined,
        externalSessions: undefined,
        externalActiveIndex: undefined,
        externalScrollOffset: undefined,
      },
    ];

    for (const s of panelStates) {
      let panelRender!: Awaited<ReturnType<typeof render>>;
      await act(async () => {
        panelRender = await render(
          <ExternalSessionsPanel state={s} formatRelativeTime={() => '1m'} />,
        );
      });
      expect(panelRender.lastFrame()).toContain('OpenCode External Sessions');
      panelRender.unmount();
    }
  });
});
