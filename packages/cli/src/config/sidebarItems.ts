import type { MergedSettings } from './settings.js';

export const ALL_ITEMS = [
  {
    id: 'workspace',
    header: 'workspace (/directory)',
    description: 'Current working directory',
  },
  {
    id: 'git-branch',
    header: 'branch',
    description: 'Current git branch name (not shown when unavailable)',
  },
  {
    id: 'sandbox',
    header: 'sandbox',
    description: 'Sandbox type and trust indicator',
  },
  {
    id: 'model-name',
    header: '/model',
    description: 'Current model identifier',
  },
  {
    id: 'openrouter-quota',
    header: 'OpenRouter quota',
    description:
      'OpenRouter free-model daily allowance and observed requests per minute',
  },
  {
    id: 'context-used',
    header: 'context',
    description: 'Percentage of context window used',
  },
  {
    id: 'memory-usage',
    header: 'memory',
    description: 'Memory used by the application',
  },
  {
    id: 'session-id',
    header: 'session',
    description: 'Unique identifier for the current session',
  },
  {
    id: 'hostname',
    header: 'machine',
    description: 'Current machine hostname',
  },
  {
    id: 'auth',
    header: '/auth',
    description: 'Current authentication info',
  },
  {
    id: 'code-changes',
    header: 'diff',
    description: 'Lines added/removed in the session (not shown when zero)',
  },
  {
    id: 'token-count',
    header: 'tokens',
    description: 'Total tokens used in the session (not shown when zero)',
  },
] as const;

export type SidebarItemId = (typeof ALL_ITEMS)[number]['id'];

export const DEFAULT_ORDER = [
  'workspace',
  'git-branch',
  'sandbox',
  'model-name',
  'openrouter-quota',
  'context-used',
  'memory-usage',
  'session-id',
  'hostname',
  'auth',
  'code-changes',
  'token-count',
];

export function deriveItemsFromLegacySettings(
  settings: MergedSettings,
): string[] {
  const defaults = [
    'workspace',
    'git-branch',
    'sandbox',
    'model-name',
    'openrouter-quota',
  ];
  const items = [...defaults];

  const remove = (arr: string[], id: string) => {
    const idx = arr.indexOf(id);
    if (idx !== -1) arr.splice(idx, 1);
  };

  if (settings.ui.sidebar.hideCWD) remove(items, 'workspace');
  if (settings.ui.sidebar.hideSandboxStatus) remove(items, 'sandbox');
  if (settings.ui.sidebar.hideModelInfo) {
    remove(items, 'model-name');
    remove(items, 'context-used');
  }
  if (
    !settings.ui.sidebar.hideContextPercentage &&
    !items.includes('context-used')
  ) {
    const modelIdx = items.indexOf('model-name');
    if (modelIdx !== -1) items.splice(modelIdx + 1, 0, 'context-used');
    else items.push('context-used');
  }
  if (settings.ui.showMemoryUsage) items.push('memory-usage');

  return items;
}

const VALID_IDS: Set<string> = new Set(ALL_ITEMS.map((i) => i.id));

/**
 * Resolves the ordered list and selected set of sidebar items from settings.
 * Used by SidebarConfigDialog to initialize and reset state.
 */
export function resolveSidebarState(settings: MergedSettings): {
  orderedIds: string[];
  selectedIds: Set<string>;
} {
  const showUserIdentity = settings.ui?.showUserIdentity !== false;
  const filteredValidIds = showUserIdentity
    ? VALID_IDS
    : new Set([...VALID_IDS].filter((id) => id !== 'auth'));

  const source = (
    settings.ui?.sidebar?.items ?? deriveItemsFromLegacySettings(settings)
  ).filter((id: string) => filteredValidIds.has(id));

  const others = DEFAULT_ORDER.filter(
    (id) => !source.includes(id) && filteredValidIds.has(id),
  );

  return {
    orderedIds: [...source, ...others],
    selectedIds: new Set(source),
  };
}
