import type {
  LoadableSettingScope,
  Settings,
  SettingsFile,
} from '../config/settings.js';
import {
  getSettingsSchema,
  type SettingDefinition,
  type SettingsSchema,
  type SettingsType,
  type SettingsValue,
} from '../config/settingsSchema.js';
import { ExperimentFlags, type Config } from '@m31a/core';

// The schema is now nested, but many parts of the UI and logic work better
// with a flattened structure and dot-notation keys. This section flattens the
// schema into a map for easier lookups.

type FlattenedSchema = Record<string, SettingDefinition & { key: string }>;

function flattenSchema(schema: SettingsSchema, prefix = ''): FlattenedSchema {
  let result: FlattenedSchema = {};
  for (const key in schema) {
    const newKey = prefix ? `${prefix}.${key}` : key;
    const definition = schema[key];
    result[newKey] = { ...definition, key: newKey };
    if (definition.properties) {
      result = { ...result, ...flattenSchema(definition.properties, newKey) };
    }
  }
  return result;
}

let _FLATTENED_SCHEMA: FlattenedSchema | undefined;

/** Returns a flattened schema, the first call is memoized for future requests. */
export function getFlattenedSchema() {
  return (
    _FLATTENED_SCHEMA ??
    (_FLATTENED_SCHEMA = flattenSchema(getSettingsSchema()))
  );
}

function clearFlattenedSchema() {
  _FLATTENED_SCHEMA = undefined;
}

export function getSettingsByCategory(): Record<
  string,
  Array<SettingDefinition & { key: string }>
> {
  const categories: Record<
    string,
    Array<SettingDefinition & { key: string }>
  > = {};

  Object.values(getFlattenedSchema()).forEach((definition) => {
    const category = definition.category;
    if (!categories[category]) {
      categories[category] = [];
    }
    categories[category].push(definition);
  });

  return categories;
}

export function getSettingDefinition(
  key: string,
): (SettingDefinition & { key: string }) | undefined {
  return getFlattenedSchema()[key];
}

export function requiresRestart(key: string): boolean {
  return getFlattenedSchema()[key]?.requiresRestart ?? false;
}

export function getDefaultValue(key: string): SettingsValue {
  return getFlattenedSchema()[key]?.default;
}

/**
 * Get the effective default value for a setting, checking experiment values when available.
 * For settings like Context Compression Threshold, this will return the experiment value if set,
 * otherwise falls back to the schema default.
 */
export function getEffectiveDefaultValue(
  key: string,
  config?: Config,
): SettingsValue {
  if (key === 'model.compressionThreshold' && config) {
    const experiments = config.getExperiments();
    const experimentValue =
      experiments?.flags[ExperimentFlags.CONTEXT_COMPRESSION_THRESHOLD]
        ?.floatValue;
    if (experimentValue !== undefined && experimentValue !== 0) {
      return experimentValue;
    }
  }

  return getDefaultValue(key);
}

export function getRestartRequiredSettings(): string[] {
  return Object.values(getFlattenedSchema())
    .filter((definition) => definition.requiresRestart)
    .map((definition) => definition.key);
}

/**
 * Get restart-required setting keys that are also visible in the dialog.
 * Non-dialog restart keys (e.g. parent container objects like mcpServers, tools)
 * are excluded because users cannot change them through the dialog.
 */
export function getDialogRestartRequiredSettings(): string[] {
  return Object.values(getFlattenedSchema())
    .filter(
      (definition) =>
        definition.requiresRestart && definition.showInDialog !== false,
    )
    .map((definition) => definition.key);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isSettingsValue(value: unknown): value is SettingsValue {
  if (value === undefined) return true;
  if (value === null) return false;
  const type = typeof value;
  return (
    type === 'string' ||
    type === 'number' ||
    type === 'boolean' ||
    type === 'object'
  );
}

/**
 * Gets a value from a nested object using a key path array iteratively.
 */
export function getNestedValue(obj: unknown, path: string[]): unknown {
  let current = obj;
  for (const key of path) {
    if (!isRecord(current) || !(key in current)) {
      return undefined;
    }
    current = current[key];
  }
  return current;
}

/**
 * Get the effective value for a setting falling back to the default value
 */
export function getEffectiveValue(
  key: string,
  settings: Settings,
): SettingsValue {
  const definition = getSettingDefinition(key);
  if (!definition) {
    return undefined;
  }

  const path = key.split('.');

  // Check the current scope's settings first
  const value = getNestedValue(settings, path);
  if (value !== undefined && isSettingsValue(value)) {
    return value;
  }

  // Return default value if no value is set anywhere
  return definition.default;
}

export function getAllSettingKeys(): string[] {
  return Object.keys(getFlattenedSchema());
}

export function getSettingsByType(
  type: SettingsType,
): Array<SettingDefinition & { key: string }> {
  return Object.values(getFlattenedSchema()).filter(
    (definition) => definition.type === type,
  );
}

export function getSettingsRequiringRestart(): Array<
  SettingDefinition & {
    key: string;
  }
> {
  return Object.values(getFlattenedSchema()).filter(
    (definition) => definition.requiresRestart,
  );
}

/**
 * Validate if a setting key exists in the schema
 */
export function isValidSettingKey(key: string): boolean {
  return key in getFlattenedSchema();
}

export function getSettingCategory(key: string): string | undefined {
  return getFlattenedSchema()[key]?.category;
}

export function shouldShowInDialog(key: string): boolean {
  return getFlattenedSchema()[key]?.showInDialog ?? true; // Default to true for backward compatibility
}

export function getDialogSettingKeys(): string[] {
  return Object.values(getFlattenedSchema())
    .filter((definition) => definition.showInDialog !== false)
    .map((definition) => definition.key);
}

/**
 * Get all settings that should be shown in the dialog, grouped by category like "Advanced", "General", etc.
 */
export function getDialogSettingsByCategory(): Record<
  string,
  Array<SettingDefinition & { key: string }>
> {
  const categories: Record<
    string,
    Array<SettingDefinition & { key: string }>
  > = {};

  Object.values(getFlattenedSchema())
    .filter((definition) => definition.showInDialog !== false)
    .forEach((definition) => {
      const category = definition.category;
      if (!categories[category]) {
        categories[category] = [];
      }
      categories[category].push(definition);
    });

  return categories;
}

export const SETTINGS_CATEGORY_ORDER: ReadonlyArray<{
  schemaCategory: string;
  label: string;
}> = [
  { schemaCategory: 'General', label: 'General' },
  { schemaCategory: 'UI', label: 'Appearance' },
  { schemaCategory: 'Model', label: 'Models' },
  { schemaCategory: 'Context', label: 'Context' },
  { schemaCategory: 'Tools', label: 'Tools' },
  { schemaCategory: 'Security', label: 'Security' },
  { schemaCategory: 'Experimental', label: 'Experimental' },
  { schemaCategory: 'Advanced', label: 'Advanced' },
];

export interface DialogCategoryGroup {
  schemaCategory: string;
  label: string;
  settings: Array<SettingDefinition & { key: string }>;
}

const CATEGORY_LABEL_MAP = new Map<string, string>(
  SETTINGS_CATEGORY_ORDER.map((entry) => [entry.schemaCategory, entry.label]),
);

export function getCategoryDisplayLabel(schemaCategory: string): string {
  return CATEGORY_LABEL_MAP.get(schemaCategory) ?? schemaCategory;
}

/**
 * Returns visible dialog categories in presentation order, omitting empty categories.
 */
export function getDialogCategories(): DialogCategoryGroup[] {
  const byCategory = getDialogSettingsByCategory();
  const seen = new Set<string>();
  const groups: DialogCategoryGroup[] = [];

  for (const { schemaCategory, label } of SETTINGS_CATEGORY_ORDER) {
    const entries = byCategory[schemaCategory];
    if (entries && entries.length > 0) {
      groups.push({ schemaCategory, label, settings: entries });
      seen.add(schemaCategory);
    }
  }

  for (const [schemaCategory, entries] of Object.entries(byCategory)) {
    if (!seen.has(schemaCategory) && entries.length > 0) {
      groups.push({
        schemaCategory,
        label: getCategoryDisplayLabel(schemaCategory),
        settings: entries,
      });
    }
  }

  return groups;
}

export function getDialogSettingsByType(
  type: SettingsType,
): Array<SettingDefinition & { key: string }> {
  return Object.values(getFlattenedSchema()).filter(
    (definition) =>
      definition.type === type && definition.showInDialog !== false,
  );
}

export function isInSettingsScope(
  key: string,
  scopeSettings: Settings,
): boolean {
  const path = key.split('.');
  const value = getNestedValue(scopeSettings, path);
  return value !== undefined;
}

/**
 * Formats a setting value for display (with units and human-readable labels).
 */
export function formatSettingValue(
  key: string,
  value: SettingsValue,
  options?: { booleanStyle?: 'onoff' | 'boolean' },
): string {
  const definition = getSettingDefinition(key);
  const booleanStyle = options?.booleanStyle ?? 'boolean';

  if (value === undefined) {
    return 'Unset';
  }

  if (definition?.type === 'boolean' && typeof value === 'boolean') {
    if (booleanStyle === 'onoff') {
      return value ? 'ON' : 'OFF';
    }
    return String(value);
  }

  if (
    definition?.type === 'object' &&
    value !== null &&
    typeof value === 'object'
  ) {
    return JSON.stringify(value);
  }

  if (definition?.type === 'array' && Array.isArray(value)) {
    return value.length === 0 ? '[]' : value.join(', ');
  }

  if (definition?.type === 'enum' && definition.options) {
    const option = definition.options.find((opt) =>
      optionMatches(opt.value, value),
    );
    const label = option?.label ?? `${value}`;
    if (definition.unit) {
      return `${label}${definition.unit}`;
    }
    return label;
  }

  const valueString = String(value);
  if (definition?.unit === '%' && typeof value === 'number') {
    return `${value} (${Math.round(value * 100)}%)`;
  }
  if (definition?.unit) {
    return `${valueString}${definition.unit}`;
  }
  return valueString;
}

function optionMatches(
  optionValue: string | number,
  value: SettingsValue,
): boolean {
  return optionValue === value;
}

export type SettingScopeSource =
  | 'User'
  | 'Workspace'
  | 'System'
  | 'SystemDefaults'
  | 'Default';

export type SettingScopeStatusKind =
  | 'default'
  | 'configured'
  | 'inherited'
  | 'overridden';

export interface SettingScopeStatus {
  existsInSelectedScope: boolean;
  scopeValue: SettingsValue;
  effectiveValue: SettingsValue;
  effectiveSource: SettingScopeSource;
  kind: SettingScopeStatusKind;
  alsoModifiedIn: Array<'User' | 'Workspace' | 'System'>;
  summaryText: string;
}

const SCOPE_SHORT_NAMES: Record<SettingScopeSource, string> = {
  User: 'User',
  Workspace: 'Workspace',
  System: 'System',
  SystemDefaults: 'System Defaults',
  Default: 'Default',
};

export function getScopeShortName(source: SettingScopeSource): string {
  return SCOPE_SHORT_NAMES[source];
}

/**
 * Resolves the selected-scope value, merged effective value, and inheritance/override origin.
 */
export function getSettingScopeStatus(
  key: string,
  selectedScope: LoadableSettingScope,
  settings: {
    user: SettingsFile;
    workspace: SettingsFile;
    system: SettingsFile;
    systemDefaults: SettingsFile;
    merged: Settings;
    isTrusted: boolean;
    forScope: (scope: LoadableSettingScope) => SettingsFile;
  },
): SettingScopeStatus {
  const path = key.split('.');
  const selectedScopeSettings = settings.forScope(selectedScope).settings;
  const existsInSelectedScope = isInSettingsScope(key, selectedScopeSettings);
  const rawScopeVal = existsInSelectedScope
    ? getNestedValue(selectedScopeSettings, path)
    : undefined;
  const scopeValue = isSettingsValue(rawScopeVal) ? rawScopeVal : undefined;

  const rawMergedVal = getNestedValue(settings.merged, path);
  const effectiveValue =
    rawMergedVal !== undefined && isSettingsValue(rawMergedVal)
      ? rawMergedVal
      : getDefaultValue(key);

  let effectiveSource: SettingScopeSource = 'Default';
  if (isInSettingsScope(key, settings.system.settings)) {
    effectiveSource = 'System';
  } else if (
    settings.isTrusted &&
    isInSettingsScope(key, settings.workspace.settings)
  ) {
    effectiveSource = 'Workspace';
  } else if (isInSettingsScope(key, settings.user.settings)) {
    effectiveSource = 'User';
  } else if (isInSettingsScope(key, settings.systemDefaults.settings)) {
    effectiveSource = 'SystemDefaults';
  }

  const scopeFiles: Array<{
    name: 'User' | 'Workspace' | 'System';
    file: SettingsFile;
  }> = [
    { name: 'User', file: settings.user },
    { name: 'Workspace', file: settings.workspace },
    { name: 'System', file: settings.system },
  ];

  const selectedScopeName: SettingScopeSource = selectedScope;
  const alsoModifiedIn = scopeFiles
    .filter(
      ({ name, file }) =>
        name !== selectedScopeName &&
        (name !== 'Workspace' || settings.isTrusted) &&
        isInSettingsScope(key, file.settings),
    )
    .map(({ name }) => name);

  const selectedLabel = getScopeShortName(selectedScopeName);
  const sourceLabel = getScopeShortName(effectiveSource);

  let kind: SettingScopeStatusKind;
  let summaryText: string;

  if (existsInSelectedScope) {
    if (effectiveSource !== selectedScopeName) {
      kind = 'overridden';
      summaryText = `Set in ${selectedLabel} · Overridden by ${sourceLabel} (${formatSettingValue(key, effectiveValue, { booleanStyle: 'onoff' })})`;
    } else {
      kind = 'configured';
      summaryText =
        alsoModifiedIn.length > 0
          ? `Set in ${selectedLabel} · Also in ${alsoModifiedIn.map(getScopeShortName).join(', ')}`
          : `Set in ${selectedLabel}`;
    }
  } else if (effectiveSource !== 'Default') {
    kind = 'inherited';
    summaryText = `Inherited from ${sourceLabel}`;
  } else {
    kind = 'default';
    summaryText = 'Default';
  }

  return {
    existsInSelectedScope,
    scopeValue,
    effectiveValue,
    effectiveSource,
    kind,
    alsoModifiedIn,
    summaryText,
  };
}

/**
 * Appends a star (*) to settings that exist in the scope.
 * When not explicitly set in scopeSettings, resolves the effective merged value before falling back to schema default.
 */
export function getDisplayValue(
  key: string,
  scopeSettings: Settings,
  mergedSettings: Settings,
): string {
  const existsInScope = isInSettingsScope(key, scopeSettings);

  let value: SettingsValue;
  if (existsInScope) {
    value = getEffectiveValue(key, scopeSettings);
  } else {
    const mergedValue = getNestedValue(mergedSettings, key.split('.'));
    value =
      mergedValue !== undefined && isSettingsValue(mergedValue)
        ? mergedValue
        : getDefaultValue(key);
  }

  const valueString = formatSettingValue(key, value);
  if (existsInScope) {
    return `${valueString}*`;
  }

  return valueString;
}

/**Utilities for parsing Settings that can be inline edited by the user typing out values */
function tryParseJsonStringArray(input: string): string[] | null {
  try {
    const parsed: unknown = JSON.parse(input);
    if (
      Array.isArray(parsed) &&
      parsed.every((item): item is string => typeof item === 'string')
    ) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function tryParseJsonObject(input: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(input);
    if (isRecord(parsed) && !Array.isArray(parsed)) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function parseStringArrayValue(input: string): string[] {
  const trimmed = input.trim();
  if (trimmed === '') return [];

  return (
    tryParseJsonStringArray(trimmed) ??
    input
      .split(',')
      .map((p) => p.trim())
      .filter((p) => p.length > 0)
  );
}

function parseObjectValue(input: string): Record<string, unknown> | null {
  const trimmed = input.trim();
  if (trimmed === '') {
    return null;
  }

  return tryParseJsonObject(trimmed);
}

export function parseEditedValue(
  type: SettingsType,
  newValue: string,
): SettingsValue | null {
  if (type === 'number') {
    if (newValue.trim() === '') {
      return null;
    }

    const numParsed = Number(newValue.trim());
    // Reject NaN and ±Infinity (e.g. overflow like '1e309'): JSON cannot
    // represent non-finite numbers and would persist them as null.
    if (!Number.isFinite(numParsed)) {
      return null;
    }

    return numParsed;
  }

  if (type === 'array') {
    return parseStringArrayValue(newValue);
  }

  if (type === 'object') {
    return parseObjectValue(newValue);
  }

  return newValue;
}

export function getEditValue(
  type: SettingsType,
  rawValue: SettingsValue,
): string | undefined {
  if (rawValue === undefined) {
    return undefined;
  }

  if (type === 'array' && Array.isArray(rawValue)) {
    return rawValue.join(', ');
  }

  if (type === 'object' && rawValue !== null && typeof rawValue === 'object') {
    return JSON.stringify(rawValue);
  }

  return undefined;
}

export const TEST_ONLY = { clearFlattenedSchema };
