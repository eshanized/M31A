import type React from 'react';
import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { Box, Text } from 'ink';
import { theme } from '../semantic-colors.js';
import { TextInput } from './shared/TextInput.js';
import { useTextBuffer } from './shared/text-buffer.js';
import { EnumOptionPicker } from './shared/EnumSelector.js';
import { useKeypress, type Key } from '../hooks/useKeypress.js';
import { KeypressPriority } from '../contexts/KeypressContext.js';
import { useKeyMatchers } from '../hooks/useKeyMatchers.js';
import { Command } from '../key/keyMatchers.js';
import type {
  SettingDefinition,
  SettingsValue,
} from '../../config/settingsSchema.js';
import { parseEditedValue } from '../../utils/settingsUtils.js';
import { validateSettingValue } from '../../config/settings-validation.js';
import { Icon } from '../icons/index.js';

export interface SaveEditorResult {
  ok: boolean;
  error?: string;
}

export interface SettingsValueEditorProps {
  settingKey: string;
  definition: SettingDefinition;
  currentValue: SettingsValue;
  viewportWidth: number;
  maxItemsToShow?: number;
  onSave: (value: SettingsValue) => SaveEditorResult;
  onCancel: () => void;
}

function formatNumberConstraints(definition: SettingDefinition): string | null {
  const parts: string[] = [];
  if (definition.minimum !== undefined && definition.maximum !== undefined) {
    parts.push(`Range: ${definition.minimum}..${definition.maximum}`);
  } else if (definition.minimum !== undefined) {
    parts.push(`Min: ${definition.minimum}`);
  } else if (definition.maximum !== undefined) {
    parts.push(`Max: ${definition.maximum}`);
  }
  if (definition.unit) {
    parts.push(`Unit: ${definition.unit}`);
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

interface TextValueEditorProps {
  settingKey: string;
  definition: SettingDefinition;
  initialText: string;
  viewportWidth: number;
  onSave: (value: SettingsValue) => SaveEditorResult;
  onCancel: () => void;
}

function TextValueEditor({
  settingKey,
  definition,
  initialText,
  viewportWidth,
  onSave,
  onCancel,
}: TextValueEditorProps): React.JSX.Element {
  const [error, setError] = useState<string | null>(null);
  const lastTextRef = useRef(initialText);

  const handleBufferChange = useCallback((nextText: string) => {
    if (nextText !== lastTextRef.current) {
      lastTextRef.current = nextText;
      setError(null);
    }
  }, []);

  const inputWidth = Math.max(16, viewportWidth - 6);
  const buffer = useTextBuffer({
    initialText,
    initialCursorOffset: initialText.length,
    viewport: { width: inputWidth, height: 1 },
    singleLine: true,
    onChange: handleBufferChange,
  });

  const handleSubmit = useCallback(
    (submitted: string) => {
      let nextValue: SettingsValue;

      if (definition.type === 'string') {
        if (submitted === '' && definition.default === undefined) {
          nextValue = undefined;
        } else {
          nextValue = submitted;
        }
      } else if (definition.type === 'number') {
        const parsed = parseEditedValue('number', submitted);
        if (parsed === null || typeof parsed !== 'number') {
          setError('Enter a valid finite number.');
          return;
        }
        nextValue = parsed;
      } else if (definition.type === 'object') {
        const parsed = parseEditedValue('object', submitted);
        if (parsed === null) {
          setError('Enter a valid JSON object.');
          return;
        }
        nextValue = parsed;
      } else {
        nextValue = submitted;
      }

      const validation = validateSettingValue(definition, nextValue);
      if (!validation.valid) {
        setError(validation.error);
        return;
      }

      const result = onSave(nextValue);
      if (!result.ok) {
        setError(result.error ?? 'Unable to save setting.');
      }
    },
    [definition, onSave],
  );

  const constraintText =
    definition.type === 'number' ? formatNumberConstraints(definition) : null;
  const placeholder =
    definition.type === 'number'
      ? 'Enter number'
      : definition.type === 'object'
        ? '{"key": "value"}'
        : definition.default === undefined
          ? 'Enter value (empty to clear)'
          : 'Enter value';

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={error ? theme.status.error : theme.ui.focus}
      paddingX={1}
    >
      <Text bold color={theme.ui.focus} wrap="truncate">
        {definition.label}
      </Text>
      <Text color={theme.text.secondary} wrap="truncate">
        {settingKey}
        {constraintText ? ` · ${constraintText}` : ''}
      </Text>
      {definition.description && (
        <Text color={theme.text.secondary} wrap="truncate">
          {definition.description}
        </Text>
      )}
      <Box
        borderStyle="single"
        borderColor={error ? theme.status.error : theme.border.default}
        paddingX={1}
        marginTop={1}
      >
        <TextInput
          focus={true}
          buffer={buffer}
          placeholder={placeholder}
          onSubmit={handleSubmit}
          onCancel={onCancel}
        />
      </Box>
      {error && (
        <Text color={theme.status.error} wrap="truncate">
          {error}
        </Text>
      )}
      <Box marginTop={1}>
        <Text color={theme.text.secondary} wrap="truncate">
          Enter: Save · Esc: Cancel
        </Text>
      </Box>
    </Box>
  );
}

interface ArrayValueEditorProps {
  settingKey: string;
  definition: SettingDefinition;
  items: string[];
  viewportWidth: number;
  maxItemsToShow: number;
  onSave: (value: string[]) => SaveEditorResult;
  onCancel: () => void;
}

function ArrayValueEditor({
  settingKey,
  definition,
  items,
  viewportWidth,
  maxItemsToShow,
  onSave,
  onCancel,
}: ArrayValueEditorProps): React.JSX.Element {
  const keyMatchers = useKeyMatchers();
  const [entries, setEntries] = useState<string[]>(items);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [mode, setMode] = useState<'list' | 'add' | 'edit'>('list');
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setEntries(items);
  }, [items]);

  const lastEntryTextRef = useRef('');
  const handleEntryBufferChange = useCallback((nextText: string) => {
    if (nextText !== lastEntryTextRef.current) {
      lastEntryTextRef.current = nextText;
      setError(null);
    }
  }, []);

  const inputWidth = Math.max(16, viewportWidth - 6);
  const entryBuffer = useTextBuffer({
    initialText: '',
    viewport: { width: inputWidth, height: 1 },
    singleLine: true,
    onChange: handleEntryBufferChange,
  });

  const totalRows = entries.length + 1; // entries + "+ Add entry"
  const clampedIndex = Math.max(0, Math.min(selectedIndex, totalRows - 1));

  const persistEntries = useCallback(
    (nextEntries: string[]): boolean => {
      const validation = validateSettingValue(definition, nextEntries);
      if (!validation.valid) {
        setError(validation.error);
        return false;
      }
      const res = onSave(nextEntries);
      if (!res.ok) {
        setError(res.error ?? 'Unable to save entries.');
        return false;
      }
      setEntries(nextEntries);
      setError(null);
      return true;
    },
    [definition, onSave],
  );

  const startAdd = useCallback(() => {
    setError(null);
    setEditingIndex(null);
    entryBuffer.setText('');
    setMode('add');
  }, [entryBuffer]);

  const startEdit = useCallback(
    (index: number) => {
      const value = entries[index];
      if (value === undefined) return;
      setError(null);
      setEditingIndex(index);
      entryBuffer.setText(value);
      setMode('edit');
    },
    [entries, entryBuffer],
  );

  const handleEntrySubmit = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) {
        setError('Entry cannot be empty.');
        return;
      }
      let nextEntries: string[];
      if (mode === 'add') {
        nextEntries = [...entries, trimmed];
      } else if (mode === 'edit' && editingIndex !== null) {
        nextEntries = entries.map((entry, idx) =>
          idx === editingIndex ? trimmed : entry,
        );
      } else {
        setMode('list');
        return;
      }

      if (persistEntries(nextEntries)) {
        if (mode === 'add') {
          setSelectedIndex(nextEntries.length - 1);
        }
        setEditingIndex(null);
        setMode('list');
      }
    },
    [mode, entries, editingIndex, persistEntries],
  );

  const handleEntryCancel = useCallback(() => {
    setError(null);
    setEditingIndex(null);
    setMode('list');
  }, []);

  const handleListKey = useCallback(
    (key: Key): boolean => {
      if (keyMatchers[Command.ESCAPE](key)) {
        onCancel();
        return true;
      }
      if (keyMatchers[Command.DIALOG_NAVIGATION_UP](key)) {
        setSelectedIndex((prev) => (prev > 0 ? prev - 1 : totalRows - 1));
        return true;
      }
      if (keyMatchers[Command.DIALOG_NAVIGATION_DOWN](key)) {
        setSelectedIndex((prev) => (prev < totalRows - 1 ? prev + 1 : 0));
        return true;
      }
      if (key.sequence === 'a') {
        startAdd();
        return true;
      }
      if (key.sequence === 'e' && clampedIndex < entries.length) {
        startEdit(clampedIndex);
        return true;
      }
      if (
        (key.sequence === 'd' ||
          keyMatchers[Command.DELETE_CHAR_LEFT](key) ||
          keyMatchers[Command.DELETE_CHAR_RIGHT](key)) &&
        clampedIndex < entries.length
      ) {
        const nextEntries = entries.filter((_, idx) => idx !== clampedIndex);
        if (persistEntries(nextEntries)) {
          setSelectedIndex((prev) =>
            Math.max(0, Math.min(prev, nextEntries.length)),
          );
        }
        return true;
      }
      if (keyMatchers[Command.RETURN](key)) {
        if (clampedIndex === entries.length) {
          startAdd();
        } else {
          startEdit(clampedIndex);
        }
        return true;
      }
      return false;
    },
    [
      keyMatchers,
      onCancel,
      totalRows,
      clampedIndex,
      entries,
      startAdd,
      startEdit,
      persistEntries,
    ],
  );

  useKeypress(handleListKey, {
    isActive: mode === 'list',
    priority: KeypressPriority.Critical,
  });

  const visibleLimit = Math.max(3, maxItemsToShow);
  const windowStart = Math.max(
    0,
    Math.min(
      clampedIndex - Math.floor(visibleLimit / 2),
      Math.max(0, totalRows - visibleLimit),
    ),
  );
  const rowsToRender = useMemo(() => {
    const all: Array<
      | { kind: 'entry'; value: string; index: number }
      | { kind: 'add'; index: number }
    > = [
      ...entries.map((value, index) => ({
        kind: 'entry' as const,
        value,
        index,
      })),
      { kind: 'add' as const, index: entries.length },
    ];
    return all.slice(windowStart, windowStart + visibleLimit);
  }, [entries, windowStart, visibleLimit]);

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={error ? theme.status.error : theme.ui.focus}
      paddingX={1}
    >
      <Text bold color={theme.ui.focus} wrap="truncate">
        {definition.label} ({entries.length})
      </Text>
      <Text color={theme.text.secondary} wrap="truncate">
        {settingKey}
      </Text>

      <Box flexDirection="column" marginTop={1}>
        {entries.length === 0 && mode === 'list' && (
          <Text color={theme.text.secondary}>No entries configured.</Text>
        )}
        {rowsToRender.map((row) => {
          const isSelected = row.index === clampedIndex && mode === 'list';
          if (row.kind === 'add') {
            return (
              <Box
                key="__add__"
                backgroundColor={
                  isSelected ? theme.background.focus : undefined
                }
              >
                <Text
                  color={isSelected ? theme.ui.focus : theme.status.success}
                >
                  {isSelected ? (
                    <Icon name="active" color={theme.ui.focus} trailingSpace />
                  ) : (
                    '  '
                  )}
                  <Icon
                    name="add"
                    color={isSelected ? theme.ui.focus : theme.status.success}
                    trailingSpace
                  />
                  Add entry
                </Text>
              </Box>
            );
          }
          return (
            <Box
              key={`${row.index}-${row.value}`}
              backgroundColor={isSelected ? theme.background.focus : undefined}
            >
              <Text
                color={isSelected ? theme.ui.focus : theme.text.primary}
                wrap="truncate"
              >
                {isSelected ? (
                  <Icon name="active" color={theme.ui.focus} trailingSpace />
                ) : (
                  '  '
                )}
                {row.index + 1}. {row.value}
              </Text>
            </Box>
          );
        })}
      </Box>

      {mode !== 'list' && (
        <Box
          flexDirection="column"
          borderStyle="single"
          borderColor={error ? theme.status.error : theme.ui.focus}
          paddingX={1}
          marginTop={1}
        >
          <Text color={theme.text.secondary}>
            {mode === 'add'
              ? 'New entry:'
              : `Edit entry ${(editingIndex ?? 0) + 1}:`}
          </Text>
          <TextInput
            focus={true}
            buffer={entryBuffer}
            placeholder="Enter value"
            onSubmit={handleEntrySubmit}
            onCancel={handleEntryCancel}
          />
        </Box>
      )}

      {error && (
        <Text color={theme.status.error} wrap="truncate">
          {error}
        </Text>
      )}

      <Box marginTop={1}>
        <Text color={theme.text.secondary} wrap="truncate">
          {mode === 'list'
            ? 'Enter/e: Edit · a: Add · d/Del: Remove · Esc: Done'
            : 'Enter: Save · Esc: Cancel'}
        </Text>
      </Box>
    </Box>
  );
}

/**
 * Type-aware setting value editor for enum, string, number, string-array, and object settings.
 */
export function SettingsValueEditor({
  settingKey,
  definition,
  currentValue,
  viewportWidth,
  maxItemsToShow = 6,
  onSave,
  onCancel,
}: SettingsValueEditorProps): React.JSX.Element {
  if (definition.type === 'enum' && definition.options) {
    const enumCurrent =
      typeof currentValue === 'string' || typeof currentValue === 'number'
        ? currentValue
        : undefined;
    return (
      <EnumOptionPicker
        label={definition.label}
        description={definition.description}
        options={definition.options}
        currentValue={enumCurrent}
        isFocused={true}
        maxItemsToShow={maxItemsToShow}
        onSelect={(val) => {
          const result = onSave(val);
          if (!result.ok) {
            // Enum options are always schema-valid; parent status bar reports persistence errors.
            onCancel();
          }
        }}
        onCancel={onCancel}
      />
    );
  }

  if (definition.type === 'array' && definition.items?.type === 'string') {
    const arrayItems = Array.isArray(currentValue)
      ? currentValue.filter((v): v is string => typeof v === 'string')
      : [];
    return (
      <ArrayValueEditor
        settingKey={settingKey}
        definition={definition}
        items={arrayItems}
        viewportWidth={viewportWidth}
        maxItemsToShow={maxItemsToShow}
        onSave={(next) => onSave(next)}
        onCancel={onCancel}
      />
    );
  }

  let initialText = '';
  if (definition.type === 'object') {
    initialText =
      currentValue !== undefined && currentValue !== null
        ? JSON.stringify(currentValue)
        : '{}';
  } else if (currentValue !== undefined && currentValue !== null) {
    initialText = String(currentValue);
  }

  return (
    <TextValueEditor
      settingKey={settingKey}
      definition={definition}
      initialText={initialText}
      viewportWidth={viewportWidth}
      onSave={onSave}
      onCancel={onCancel}
    />
  );
}
