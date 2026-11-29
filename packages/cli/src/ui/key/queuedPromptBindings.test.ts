import { describe, it, expect } from 'vitest';
import { Command, defaultKeyBindingConfig, KeyBinding } from './keyBindings.js';
import { createKeyMatchers } from './keyMatchers.js';
import type { Key } from '../hooks/useKeypress.js';

function key(name: string, ctrl = false): Key {
  return {
    name,
    sequence: name,
    ctrl,
    alt: false,
    cmd: false,
    shift: false,
  } as Key;
}

describe('queued prompt keybindings', () => {
  it('binds steer to Ctrl+S and queue to Ctrl+Enter', () => {
    const matchers = createKeyMatchers(defaultKeyBindingConfig);
    expect(matchers[Command.STEER](key('s', true))).toBe(true);
    expect(matchers[Command.QUEUE_PROMPT](key('enter', true))).toBe(true);
  });

  it('keeps the pre-existing Ctrl+S mouse and Ctrl+Enter newline bindings', () => {
    const matchers = createKeyMatchers(defaultKeyBindingConfig);
    expect(matchers[Command.TOGGLE_MOUSE_MODE](key('s', true))).toBe(true);
    expect(matchers[Command.NEWLINE](key('enter', true))).toBe(true);
    expect(defaultKeyBindingConfig.get(Command.QUEUE_MESSAGE)?.[0]).toEqual(
      new KeyBinding('tab'),
    );
  });

  it('does not treat plain enter or s as the new commands', () => {
    const matchers = createKeyMatchers(defaultKeyBindingConfig);
    expect(matchers[Command.STEER](key('s'))).toBe(false);
    expect(matchers[Command.QUEUE_PROMPT](key('enter'))).toBe(false);
  });
});
