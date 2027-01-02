import type { MergedSettings } from './settings.js';

/**
 * The single inventory of sidebar sections.
 *
 * `ALL_ITEMS` are the user-configurable sections: the sidebar editor toggles
 * exactly these, and the live sidebar renders a configurable item only while
 * it is selected (no fallback block may reintroduce a deselected item).
 * Sections rendered outside this list must be classified in
 * `AUTOMATIC_SIDEBAR_SECTIONS` below instead of becoming implicit toggles.
 */
export const ALL_ITEMS = [
  {
    id: 'workspace',
    header: 'workspace (/directory)',
    description: 'Current working directory',
    kind: 'configurable',
  },
  {
    id: 'git-branch',
    header: 'branch',
    description: 'Current git branch name (not shown when unavailable)',
    kind: 'configurable',
  },
  {
    id: 'sandbox',
    header: 'sandbox',
    description: 'Sandbox type and trust indicator',
    kind: 'configurable',
  },
  {
    id: 'model-name',
    header: '/model',
    description: 'Current model identifier',
    kind: 'configurable',
  },
  {
    id: 'context-used',
    header: 'context',
    description:
      'Context window usage (used / total, remaining, and percentage when space permits)',
    kind: 'configurable',
  },
  {
    id: 'code-changes',
    header: 'diff',
    description: 'Lines added/removed in the session (not shown when zero)',
    kind: 'configurable',
  },
  {
    id: 'token-count',
    header: 'tokens',
    description:
      'Total and thinking tokens used in the session (not shown when zero)',
    kind: 'configurable',
  },
] as const;

export interface AutomaticSidebarSection {
  id: string;
  label: string;
  description: string;
}

/**
 * Sections rendered outside the ordered item list. Most now have a display
 * toggle in `DISPLAY_TOGGLES` below (surfaced in the sidebar editor); only
 * transient indicators remain always-on when active, so mode and error
 * visibility cannot be hidden accidentally. Documented here so the
 * ordered/automatic distinction is explicit rather than implicit in
 * component code.
 */
export const AUTOMATIC_SIDEBAR_SECTIONS: readonly AutomaticSidebarSection[] = [
  {
    id: 'provider-badge',
    label: 'Provider badge',
    description:
      'Header setup and active-provider key status (toggle: showProviderBadge)',
  },
  {
    id: 'status-and-todos',
    label: 'Session status and todos',
    description:
      'Context summary (full layout) and todo tray; when this toggle is off or no sidebar is shown, the todo tray falls back above the composer (toggle: showSessionStatus)',
  },
  {
    id: 'transient-indicators',
    label: 'Transient indicators',
    description:
      'Approval mode, vim/shell/copy mode, reduced motion, and error count when active',
  },
  {
    id: 'turn-summary',
    label: 'Turn count summary',
    description:
      'Sidebar footer: approval mode, thinking tokens, turn count, and the hide shortcut (toggle: showFooter)',
  },
];

export interface SidebarDisplayToggle {
  id: string;
  label: string;
  description: string;
  /** Full settings path, e.g. `ui.sidebar.showProviderBadge`. */
  setting: string;
}

/**
 * Boolean display toggles for sidebar blocks that live outside the ordered
 * item list. The sidebar editor renders one checkbox per entry; the live
 * sidebar treats a missing/false setting as off only when explicitly false
 * (all default to shown).
 */
export const DISPLAY_TOGGLES: readonly SidebarDisplayToggle[] = [
  {
    id: 'provider-badge',
    label: 'Provider badge',
    description: 'Header setup/provider key badge (e.g. NIM · key)',
    setting: 'ui.sidebar.showProviderBadge',
  },
  {
    id: 'session-status',
    label: 'Session status and todos',
    description: 'Context summary line and todo tray below the items',
    setting: 'ui.sidebar.showSessionStatus',
  },
  {
    id: 'footer',
    label: 'Sidebar footer',
    description:
      'Approval mode, thinking tokens, turn count, and hide shortcut at the bottom',
    setting: 'ui.sidebar.showFooter',
  },
];

export type SidebarItemId = (typeof ALL_ITEMS)[number]['id'];

export const DEFAULT_ORDER = [
  'workspace',
  'git-branch',
  'sandbox',
  'model-name',
  'context-used',
  'code-changes',
  'token-count',
];

export function deriveItemsFromLegacySettings(
  settings: MergedSettings,
): string[] {
  const defaults = ['workspace', 'git-branch', 'sandbox', 'model-name'];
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
  const source = (
    settings.ui?.sidebar?.items ?? deriveItemsFromLegacySettings(settings)
  ).filter((id: string) => VALID_IDS.has(id));

  const others = DEFAULT_ORDER.filter((id) => !source.includes(id));

  return {
    orderedIds: [...source, ...others],
    selectedIds: new Set(source),
  };
}
