import { AGENT_ICONS } from './agents.js';
import { STATUS_ICONS } from './status.js';
import { TOOL_ICONS } from './tools.js';
import { FILE_ICONS } from './files.js';
import { ACTION_ICONS } from './actions.js';
import { NAVIGATION_ICONS } from './navigation.js';
import type { IconDefinition, IconMode } from './types.js';

export const ICON_MODE_ENV_VAR = 'M31A_ICON_MODE';
export const DEFAULT_ICON_MODE: IconMode = 'nerd-font';

export const ICON_REGISTRY = {
  ...AGENT_ICONS,
  ...STATUS_ICONS,
  ...TOOL_ICONS,
  ...FILE_ICONS,
  ...ACTION_ICONS,
  ...NAVIGATION_ICONS,
} as const satisfies Record<string, IconDefinition>;

export type IconName = keyof typeof ICON_REGISTRY;

const FALLBACK_ICON: IconDefinition = {
  id: 'unknown',
  category: 'status',
  family: 'codicon',
  nfName: 'nf-cod-question',
  codepoint: 0xeb32,
  glyph: '?',
  ascii: '?',
  label: 'Unknown',
  slotWidth: 1,
  colorRole: 'secondary',
};

/**
 * Normalizes an arbitrary value into a valid IconMode, or undefined if invalid.
 */
export function parseIconMode(value: unknown): IconMode | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === 'nerd-font' || normalized === 'nerdfont') {
    return 'nerd-font';
  }
  if (normalized === 'ascii') {
    return 'ascii';
  }
  return undefined;
}

/**
 * Reads an explicit icon mode override from process.env.
 */
export function getIconModeFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): IconMode | undefined {
  return parseIconMode(env[ICON_MODE_ENV_VAR]);
}

/**
 * Resolves the effective icon mode.
 *
 * Precedence:
 *   1. Explicit override passed by caller
 *   2. M31A_ICON_MODE environment variable
 *   3. Configured `ui.iconMode` setting
 *   4. Default ('nerd-font')
 */
export function resolveIconMode(options?: {
  explicitMode?: IconMode;
  configuredMode?: unknown;
  env?: NodeJS.ProcessEnv;
}): IconMode {
  if (options?.explicitMode) {
    return options.explicitMode;
  }
  const envMode = getIconModeFromEnv(options?.env);
  if (envMode) {
    return envMode;
  }
  const configured = parseIconMode(options?.configuredMode);
  if (configured) {
    return configured;
  }
  return DEFAULT_ICON_MODE;
}

/**
 * Resolves icon mode for non-interactive CLI commands and scripts.
 *
 * When neither `M31A_ICON_MODE` nor an explicit/configured mode is set,
 * falls back to `'ascii'` in headless CI or non-TTY streams where Nerd Font
 * rendering cannot be assumed.
 */
export function resolveCliIconMode(options?: {
  explicitMode?: IconMode;
  configuredMode?: unknown;
  env?: NodeJS.ProcessEnv;
  isTTY?: boolean;
}): IconMode {
  if (options?.explicitMode) {
    return options.explicitMode;
  }
  const env = options?.env ?? process.env;
  const envMode = getIconModeFromEnv(env);
  if (envMode) {
    return envMode;
  }
  const configured = parseIconMode(options?.configuredMode);
  if (configured) {
    return configured;
  }
  const ci = env['CI'];
  const isCI = ci !== undefined && ci !== '' && ci !== 'false';
  const isTTY = options?.isTTY ?? Boolean(process.stdout?.isTTY);
  return isTTY && !isCI ? DEFAULT_ICON_MODE : 'ascii';
}

const ICON_LOOKUP = new Map<string, IconDefinition>(
  Object.entries(ICON_REGISTRY),
);

/**
 * Returns the icon definition for a semantic name, or a safe fallback definition
 * if an unknown identifier is passed at runtime.
 */
export function getIconDefinition(name: IconName | string): IconDefinition {
  return ICON_LOOKUP.get(name) ?? FALLBACK_ICON;
}

/**
 * Resolves an icon glyph string for the given mode (defaulting to current env/nerd-font).
 */
export function getIconGlyph(
  name: IconName | string,
  mode: IconMode = resolveIconMode(),
): string {
  const def = getIconDefinition(name);
  return mode === 'ascii' ? def.ascii : def.glyph;
}

/**
 * Resolves full icon metadata and rendered text for the given mode.
 */
export function resolveIcon(
  name: IconName | string,
  mode: IconMode = resolveIconMode(),
): {
  definition: IconDefinition;
  glyph: string;
  label: string;
  slotWidth: number;
  mode: IconMode;
} {
  const definition = getIconDefinition(name);
  const glyph = mode === 'ascii' ? definition.ascii : definition.glyph;
  return {
    definition,
    glyph,
    label: definition.label,
    slotWidth: definition.slotWidth,
    mode,
  };
}

/**
 * Returns the configured Nerd Font glyphs keyed by semantic icon name, plus
 * grouped `navigation` helpers. Useful for static constants and snapshots.
 */
export const Icons = {
  // Agents and conversation
  agent: AGENT_ICONS.agent.glyph,
  assistant: AGENT_ICONS.assistant.glyph,
  user: AGENT_ICONS.user.glyph,
  subagent: AGENT_ICONS.subagent.glyph,
  agentTeam: AGENT_ICONS.agentTeam.glyph,
  thinking: AGENT_ICONS.thinking.glyph,
  planning: AGENT_ICONS.planning.glyph,
  execution: AGENT_ICONS.execution.glyph,
  delegation: AGENT_ICONS.delegation.glyph,
  conversation: AGENT_ICONS.conversation.glyph,
  newSession: AGENT_ICONS.newSession.glyph,
  sessionHistory: AGENT_ICONS.sessionHistory.glyph,
  sessionRecovery: AGENT_ICONS.sessionRecovery.glyph,

  // Execution and status
  success: STATUS_ICONS.success.glyph,
  error: STATUS_ICONS.error.glyph,
  warning: STATUS_ICONS.warning.glyph,
  info: STATUS_ICONS.info.glyph,
  pending: STATUS_ICONS.pending.glyph,
  running: STATUS_ICONS.running.glyph,
  completed: STATUS_ICONS.completed.glyph,
  cancelled: STATUS_ICONS.cancelled.glyph,
  interrupted: STATUS_ICONS.interrupted.glyph,
  blocked: STATUS_ICONS.blocked.glyph,
  waitingForApproval: STATUS_ICONS.waitingForApproval.glyph,
  loading: STATUS_ICONS.loading.glyph,
  processing: STATUS_ICONS.processing.glyph,
  active: STATUS_ICONS.active.glyph,
  paused: STATUS_ICONS.paused.glyph,
  timedOut: STATUS_ICONS.timedOut.glyph,

  // Development tools
  code: TOOL_ICONS.code.glyph,
  terminal: TOOL_ICONS.terminal.glyph,
  shell: TOOL_ICONS.shell.glyph,
  search: TOOL_ICONS.search.glyph,
  git: TOOL_ICONS.git.glyph,
  branch: TOOL_ICONS.branch.glyph,
  diff: TOOL_ICONS.diff.glyph,
  commit: TOOL_ICONS.commit.glyph,
  test: TOOL_ICONS.test.glyph,
  build: TOOL_ICONS.build.glyph,
  debug: TOOL_ICONS.debug.glyph,
  languageServer: TOOL_ICONS.languageServer.glyph,
  mcp: TOOL_ICONS.mcp.glyph,
  browser: TOOL_ICONS.browser.glyph,
  network: TOOL_ICONS.network.glyph,
  database: TOOL_ICONS.database.glyph,
  tool: TOOL_ICONS.tool.glyph,

  // Filesystem and workspace
  file: FILE_ICONS.file.glyph,
  folder: FILE_ICONS.folder.glyph,
  readFile: FILE_ICONS.readFile.glyph,
  writeFile: FILE_ICONS.writeFile.glyph,
  editFile: FILE_ICONS.editFile.glyph,
  deleteFile: FILE_ICONS.deleteFile.glyph,
  workspace: FILE_ICONS.workspace.glyph,
  engineeringWorkspace: FILE_ICONS.engineeringWorkspace.glyph,

  // Application features and actions
  settings: ACTION_ICONS.settings.glyph,
  model: ACTION_ICONS.model.glyph,
  provider: ACTION_ICONS.provider.glyph,
  auth: ACTION_ICONS.auth.glyph,
  apiKey: ACTION_ICONS.apiKey.glyph,
  configuration: ACTION_ICONS.configuration.glyph,
  security: ACTION_ICONS.security.glyph,
  sandbox: ACTION_ICONS.sandbox.glyph,
  permissions: ACTION_ICONS.permissions.glyph,
  taskTracker: ACTION_ICONS.taskTracker.glyph,
  dependencies: ACTION_ICONS.dependencies.glyph,
  backgroundTask: ACTION_ICONS.backgroundTask.glyph,
  scheduler: ACTION_ICONS.scheduler.glyph,
  automation: ACTION_ICONS.automation.glyph,
  telegram: ACTION_ICONS.telegram.glyph,
  plugins: ACTION_ICONS.plugins.glyph,
  skills: ACTION_ICONS.skills.glyph,
  hooks: ACTION_ICONS.hooks.glyph,
  extensions: ACTION_ICONS.extensions.glyph,
  hint: ACTION_ICONS.hint.glyph,
  microphone: ACTION_ICONS.microphone.glyph,
  yolo: ACTION_ICONS.yolo.glyph,
  favorite: ACTION_ICONS.favorite.glyph,
  pinned: ACTION_ICONS.pinned.glyph,
  notification: ACTION_ICONS.notification.glyph,
  graph: ACTION_ICONS.graph.glyph,
  add: ACTION_ICONS.add.glyph,
  remove: ACTION_ICONS.remove.glyph,
  refresh: ACTION_ICONS.refresh.glyph,
  copy: ACTION_ICONS.copy.glyph,
  paste: ACTION_ICONS.paste.glyph,
  save: ACTION_ICONS.save.glyph,
  cancel: ACTION_ICONS.cancel.glyph,
  confirm: ACTION_ICONS.confirm.glyph,
  moreOptions: ACTION_ICONS.moreOptions.glyph,
  comment: ACTION_ICONS.comment.glyph,
  book: ACTION_ICONS.book.glyph,

  // Navigation and selection
  back: NAVIGATION_ICONS.back.glyph,
  forward: NAVIGATION_ICONS.forward.glyph,
  up: NAVIGATION_ICONS.up.glyph,
  down: NAVIGATION_ICONS.down.glyph,
  expand: NAVIGATION_ICONS.expand.glyph,
  collapse: NAVIGATION_ICONS.collapse.glyph,
  chevronLeft: NAVIGATION_ICONS.chevronLeft.glyph,
  chevronUp: NAVIGATION_ICONS.chevronUp.glyph,
  dropdown: NAVIGATION_ICONS.dropdown.glyph,
  open: NAVIGATION_ICONS.open.glyph,
  close: NAVIGATION_ICONS.close.glyph,
  select: NAVIGATION_ICONS.select.glyph,
  unselect: NAVIGATION_ICONS.unselect.glyph,
  bullet: NAVIGATION_ICONS.bullet.glyph,

  navigation: {
    right: NAVIGATION_ICONS.forward.glyph,
    left: NAVIGATION_ICONS.back.glyph,
    up: NAVIGATION_ICONS.up.glyph,
    down: NAVIGATION_ICONS.down.glyph,
    expand: NAVIGATION_ICONS.expand.glyph,
    collapse: NAVIGATION_ICONS.collapse.glyph,
  },
} as const satisfies Record<IconName, string> & {
  readonly navigation: Record<string, string>;
};
