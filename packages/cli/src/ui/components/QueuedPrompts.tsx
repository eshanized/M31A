import { Box, Text } from 'ink';
import { theme } from '../semantic-colors.js';
import type { QueuedPromptItem } from '../hooks/useQueuedPrompts.js';
import { useQueuedPromptsContext } from '../contexts/QueuedPromptsContext.js';
import { Icon } from '../icons/index.js';

const MAX_DISPLAYED_PROMPTS = 3;
const PREVIEW_LENGTH = 64;

export interface QueuedPromptsProps {
  /** Explicit items make the component usable in isolation and in tests. */
  readonly items?: readonly QueuedPromptItem[];
  readonly selectedId?: string | null;
  readonly editingId?: string | null;
  readonly onEditConfirm?: (id: string, text: string) => void;
}

function preview(item: QueuedPromptItem, editing: boolean): string {
  const oneLine = item.text.replace(/\s+/g, ' ');
  const shortened =
    oneLine.length > PREVIEW_LENGTH
      ? `${oneLine.slice(0, PREVIEW_LENGTH)}...`
      : oneLine;
  const suffix = editing
    ? ' [editing]'
    : item.source === 'steer'
      ? ' (steer)'
      : '';
  return `${shortened}${suffix}`;
}

/**
 * Compact Ink view of prompts staged while the agent is working. Prompts are
 * promoted (steered), edited and removed from the input keybinding layer; this
 * component only displays them and confirms inline edits.
 */
export function QueuedPrompts(
  props: QueuedPromptsProps,
): React.JSX.Element | null {
  const queue = useQueuedPromptsContext();
  const items = props.items ?? queue?.items ?? [];
  if (items.length === 0) {
    return null;
  }

  const selectedId =
    props.selectedId !== undefined
      ? props.selectedId
      : (queue?.selectedId ?? null);
  const editingId =
    props.editingId !== undefined
      ? props.editingId
      : (queue?.editingId ?? null);
  const onEditConfirm = props.onEditConfirm ?? queue?.commitEdit;

  return (
    <Box flexDirection="column" marginTop={1}>
      <Box paddingLeft={2}>
        <Text color={theme.text.secondary}>
          Queued prompts (<Icon name="up" color={theme.text.secondary} />/
          <Icon name="down" color={theme.text.secondary} /> select · Tab edit ·
          Enter steer · Del remove):
        </Text>
      </Box>
      {items.slice(0, MAX_DISPLAYED_PROMPTS).map((item) => {
        const selected = item.id === selectedId;
        const editing = item.id === editingId;
        return (
          <Box key={item.id} paddingLeft={4} width="100%">
            <Text color={theme.text.secondary}>
              {selected ? (
                <Icon
                  name="expand"
                  color={theme.text.secondary}
                  trailingSpace
                />
              ) : (
                '  '
              )}
            </Text>
            <Text
              color={selected ? theme.text.primary : theme.text.secondary}
              wrap="truncate"
            >
              {preview(item, editing)}
            </Text>
            {editing && onEditConfirm && (
              <Text color={theme.text.secondary}> ↵ confirm</Text>
            )}
          </Box>
        );
      })}
      {items.length > MAX_DISPLAYED_PROMPTS && (
        <Box paddingLeft={4}>
          <Text color={theme.text.secondary}>
            ... (+{items.length - MAX_DISPLAYED_PROMPTS} more)
          </Text>
        </Box>
      )}
    </Box>
  );
}
