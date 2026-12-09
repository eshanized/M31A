/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as fs from 'node:fs';
import type {
  ExternalSessionSummary,
  OpenCodeDiscoverySnapshot,
} from '@m31a/core';
import type {
  CommandContext,
  OpenDialogActionReturn,
  SlashCommand,
  SlashCommandActionReturn,
} from './types.js';
import { CommandKind } from './types.js';

const DISABLED_MESSAGE =
  'OpenCode external sessions are disabled. Enable ' +
  'general.externalSessions.opencode.enabled in settings to use /opencode.';
const UNAVAILABLE_MESSAGE =
  'OpenCode discovery is unavailable in this host. Ensure OpenCode is ' +
  'installed (or set general.externalSessions.opencode.executablePath / ' +
  'serverUrl), then try /opencode refresh.';
const USAGE_CONTINUE =
  'Usage: /opencode continue <number|session-id> [projectDirectory]. ' +
  'Run /opencode to browse discovered OpenCode sessions.';

type MessageReturn = Extract<SlashCommandActionReturn, { type: 'message' }>;

function errorMessage(content: string): MessageReturn {
  return { type: 'message', messageType: 'error', content };
}

function infoMessage(content: string): MessageReturn {
  return { type: 'message', messageType: 'info', content };
}

function openExternalBrowser(): OpenDialogActionReturn {
  return {
    type: 'dialog',
    dialog: 'sessionBrowser',
    props: { initialViewMode: 'external' },
  };
}

function getConfig(context: CommandContext) {
  return context.services.agentContext?.config;
}

function isOpenCodeEnabled(context: CommandContext): boolean {
  const config = getConfig(context);
  if (typeof config?.getExternalSessionConfig !== 'function') {
    return true;
  }
  return config.getExternalSessionConfig().opencode.enabled ?? true;
}

function getDiscoveryService(context: CommandContext) {
  const config = getConfig(context);
  if (typeof config?.getOpenCodeDiscoveryService !== 'function') {
    return undefined;
  }
  return config.getOpenCodeDiscoveryService();
}

type DiscoveryGuard =
  | { service: NonNullable<ReturnType<typeof getDiscoveryService>> }
  | { error: MessageReturn };

function guardDiscovery(context: CommandContext): DiscoveryGuard {
  if (!isOpenCodeEnabled(context)) {
    return { error: errorMessage(DISABLED_MESSAGE) };
  }
  const service = getDiscoveryService(context);
  if (!service) {
    return { error: errorMessage(UNAVAILABLE_MESSAGE) };
  }
  return { service };
}

function snapshotSessions(
  service: NonNullable<ReturnType<typeof getDiscoveryService>>,
): ExternalSessionSummary[] {
  if (typeof service.getSnapshot === 'function') {
    return service.getSnapshot().sessions;
  }
  return [];
}

async function currentSnapshot(
  service: NonNullable<ReturnType<typeof getDiscoveryService>>,
): Promise<OpenCodeDiscoverySnapshot | undefined> {
  if (typeof service.getSnapshot === 'function') {
    return service.getSnapshot();
  }
  if (typeof service.loadCachedMetadata === 'function') {
    return service.loadCachedMetadata();
  }
  return undefined;
}

/**
 * Sessions in the same order the external browser lists them (newest
 * first, as produced by discovery). Falls back to cached metadata and,
 * only for an explicit continue request, a forced rediscovery when no
 * sessions are known yet.
 */
async function resolveDiscoverableSessions(
  service: NonNullable<ReturnType<typeof getDiscoveryService>>,
): Promise<ExternalSessionSummary[]> {
  let sessions = snapshotSessions(service);
  if (
    sessions.length === 0 &&
    typeof service.loadCachedMetadata === 'function'
  ) {
    const cached = await service.loadCachedMetadata();
    sessions = cached.sessions;
  }
  if (sessions.length === 0 && typeof service.discoverSessions === 'function') {
    const refreshed = await service.discoverSessions({
      force: true,
      trigger: 'manual',
    });
    sessions = refreshed.sessions;
  }
  return sessions;
}

function isExistingDirectory(dir: string): boolean {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

const listAction = async (
  context: CommandContext,
): Promise<SlashCommandActionReturn> => {
  const guard = guardDiscovery(context);
  if ('error' in guard) {
    return guard.error;
  }
  return openExternalBrowser();
};

const refreshAction = async (
  context: CommandContext,
): Promise<SlashCommandActionReturn> => {
  const guard = guardDiscovery(context);
  if ('error' in guard) {
    return guard.error;
  }
  const { service } = guard;
  try {
    const refresh =
      typeof service.refreshInBackground === 'function'
        ? service.refreshInBackground('manual')
        : typeof service.discoverSessions === 'function'
          ? service.discoverSessions({ force: true, trigger: 'manual' })
          : undefined;
    // Discovery continues in the background; the browser opened below
    // subscribes to updates and shows progress/completion.
    void Promise.resolve(refresh).catch(() => undefined);
  } catch {
    // A failed refresh is surfaced by the browser's discovery snapshot.
  }
  return openExternalBrowser();
};

const statusAction = async (
  context: CommandContext,
): Promise<SlashCommandActionReturn> => {
  const guard = guardDiscovery(context);
  if ('error' in guard) {
    return guard.error;
  }
  const snapshot = await currentSnapshot(guard.service);
  if (!snapshot) {
    return errorMessage(UNAVAILABLE_MESSAGE);
  }
  const lines = [
    `OpenCode external sessions: ${snapshot.state}`,
    snapshot.installed
      ? `Installed: yes${snapshot.version ? ` (OpenCode v${snapshot.version})` : ''}`
      : 'Installed: no (OpenCode CLI/server not detected)',
    `Discovery scope: ${snapshot.discoveryScope ?? 'local'}`,
    `Sessions discovered: ${snapshot.sessions.length}`,
  ];
  if (snapshot.executablePath) {
    lines.push(`Executable: ${snapshot.executablePath}`);
  }
  if (snapshot.serverUrl) {
    lines.push(`Server: ${snapshot.serverUrl}`);
  }
  if (snapshot.lastRefreshedAt) {
    lines.push(`Last refreshed: ${snapshot.lastRefreshedAt}`);
  }
  if (snapshot.error) {
    lines.push(`Error: ${snapshot.error}`);
  }
  lines.push(
    snapshot.sessions.length > 0
      ? 'Run /opencode to browse and continue a session, or ' +
          '/opencode continue <number|session-id> to continue directly.'
      : 'Run /opencode refresh to discover OpenCode sessions.',
  );
  return infoMessage(lines.join('\n'));
};

const continueAction = async (
  context: CommandContext,
  args: string,
): Promise<SlashCommandActionReturn | void> => {
  const guard = guardDiscovery(context);
  if ('error' in guard) {
    return guard.error;
  }

  const continueExternalSession = context.ui.continueExternalSession;
  if (typeof continueExternalSession !== 'function') {
    return errorMessage(
      'Direct continuation is not available in this host. ' +
        'Use /opencode to browse OpenCode sessions and press Enter to continue.',
    );
  }

  const tokens = args.trim().split(/\s+/).filter(Boolean);
  const selector = tokens[0];
  if (!selector) {
    return errorMessage(USAGE_CONTINUE);
  }
  const targetProjectDirectory = tokens.slice(1).join(' ') || undefined;

  let sessions: ExternalSessionSummary[];
  try {
    sessions = await resolveDiscoverableSessions(guard.service);
  } catch (error) {
    return errorMessage(
      `Could not discover OpenCode sessions: ${
        error instanceof Error ? error.message : String(error)
      } Try /opencode refresh.`,
    );
  }

  if (sessions.length === 0) {
    return errorMessage(
      'No OpenCode sessions discovered. Ensure OpenCode is running or ' +
        'installed, then try /opencode refresh.',
    );
  }

  let session: ExternalSessionSummary | undefined;
  if (/^\d+$/.test(selector)) {
    const number = Number.parseInt(selector, 10);
    if (
      !Number.isSafeInteger(number) ||
      number < 1 ||
      number > sessions.length
    ) {
      return errorMessage(
        `No OpenCode session #${selector}. ${sessions.length} session(s) discovered; run /opencode to list them.`,
      );
    }
    session = sessions[number - 1];
  } else {
    session = sessions.find((s) => s.externalSessionId === selector);
    if (!session) {
      return errorMessage(
        `No OpenCode session found with ID "${selector}". ` +
          'Run /opencode to browse discovered sessions, then use its number or ID.',
      );
    }
  }

  let resolvedTargetDirectory = targetProjectDirectory;
  if (!resolvedTargetDirectory) {
    const dir = session.projectDirectory?.trim();
    if (!dir) {
      return errorMessage(
        `OpenCode session "${session.title}" (${session.externalSessionId}) has no project directory. ` +
          `Pass one explicitly: /opencode continue ${selector} <projectDirectory>, or use /opencode and confirm the directory in the browser.`,
      );
    }
    if (!isExistingDirectory(dir)) {
      return errorMessage(
        `OpenCode session "${session.title}" (${session.externalSessionId}) project directory "${dir}" does not exist or is not accessible. ` +
          `Pass an existing directory explicitly: /opencode continue ${selector} <projectDirectory>, or use /opencode to confirm the directory in the browser.`,
      );
    }
    resolvedTargetDirectory = dir;
  } else if (!isExistingDirectory(resolvedTargetDirectory)) {
    return errorMessage(
      `Project directory "${resolvedTargetDirectory}" does not exist or is not accessible. Pass an existing directory, or omit it to use the session's own project directory.`,
    );
  }

  try {
    await continueExternalSession(session, resolvedTargetDirectory);
  } catch (error) {
    return errorMessage(
      `Failed to continue OpenCode session "${session.title}" in M31A: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  return undefined;
};

const listCommand: SlashCommand = {
  name: 'list',
  description: 'Open the OpenCode external session browser',
  kind: CommandKind.BUILT_IN,
  autoExecute: true,
  takesArgs: false,
  action: listAction,
};

const refreshCommand: SlashCommand = {
  name: 'refresh',
  altNames: ['reload'],
  description:
    'Refresh OpenCode session discovery and open the external session browser',
  kind: CommandKind.BUILT_IN,
  autoExecute: true,
  takesArgs: false,
  action: refreshAction,
};

const statusCommand: SlashCommand = {
  name: 'status',
  description: 'Show OpenCode discovery status',
  kind: CommandKind.BUILT_IN,
  autoExecute: true,
  takesArgs: false,
  action: statusAction,
};

const continueCommand: SlashCommand = {
  name: 'continue',
  altNames: ['resume', 'load', 'open'],
  description:
    'Continue an OpenCode session directly. Usage: /opencode continue <number|session-id> [projectDirectory]',
  kind: CommandKind.BUILT_IN,
  autoExecute: false,
  requiresArgs: true,
  action: continueAction,
  completion: async (context, partialArg) => {
    const service = getDiscoveryService(context);
    if (!service || !isOpenCodeEnabled(context)) {
      return [];
    }
    try {
      const snapshot = await currentSnapshot(service);
      return (snapshot?.sessions ?? [])
        .map((session) => session.externalSessionId)
        .filter((id) => id.startsWith(partialArg));
    } catch {
      return [];
    }
  },
};

export const opencodeSubCommands: SlashCommand[] = [
  listCommand,
  refreshCommand,
  statusCommand,
  continueCommand,
];

export const opencodeCommand: SlashCommand = {
  name: 'opencode',
  altNames: ['external-sessions'],
  description:
    'Browse and continue OpenCode sessions in M31A (opens the external session browser)',
  kind: CommandKind.BUILT_IN,
  autoExecute: true,
  action: async (
    context: CommandContext,
    args: string,
  ): Promise<SlashCommandActionReturn | void> => {
    const trimmed = args.trim();
    if (!trimmed) {
      return listAction(context);
    }
    // The slash processor resolves known subcommands before invoking this
    // action; this fallback covers direct invocation (for example via
    // `/resume opencode ...` manual parsing) and unknown subcommands.
    const [first, ...rest] = trimmed.split(/\s+/);
    const restArgs = rest.join(' ');
    switch (first.toLowerCase()) {
      case 'list':
        return listAction(context);
      case 'refresh':
      case 'reload':
        return refreshAction(context);
      case 'status':
        return statusAction(context);
      case 'continue':
      case 'resume':
      case 'load':
      case 'open':
        return continueAction(context, restArgs);
      default:
        return errorMessage(
          `Unknown /opencode subcommand "${first}". Available: list, refresh, status, continue. Usage: /opencode continue <number|session-id> [projectDirectory].`,
        );
    }
  },
  subCommands: opencodeSubCommands,
};
