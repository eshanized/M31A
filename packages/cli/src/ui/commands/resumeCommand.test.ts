import { describe, expect, it } from 'vitest';
import { resumeCommand } from './resumeCommand.js';
import type { CommandContext } from './types.js';

describe('resumeCommand', () => {
  it('should open the session browser for bare /resume', async () => {
    const result = await resumeCommand.action?.({} as CommandContext, '');
    expect(result).toEqual({
      type: 'dialog',
      dialog: 'sessionBrowser',
    });
  });

  it('should expose unified chat subcommands directly under /resume', () => {
    const visibleSubCommandNames = (resumeCommand.subCommands ?? [])
      .filter((subCommand) => !subCommand.hidden)
      .map((subCommand) => subCommand.name);

    expect(visibleSubCommandNames).toEqual(
      expect.arrayContaining(['list', 'save', 'resume', 'delete', 'share']),
    );
  });

  it('should keep a hidden /resume checkpoints compatibility alias', () => {
    const checkpoints = resumeCommand.subCommands?.find(
      (subCommand) => subCommand.name === 'checkpoints',
    );
    expect(checkpoints?.hidden).toBe(true);
    expect(
      checkpoints?.subCommands?.map((subCommand) => subCommand.name),
    ).toEqual(
      expect.arrayContaining(['list', 'save', 'resume', 'delete', 'share']),
    );
  });

  it('returns an error for unknown /resume subcommands', async () => {
    const result = await resumeCommand.action?.({} as CommandContext, 'bogus');
    expect(result).toEqual({
      type: 'message',
      messageType: 'error',
      content: expect.stringContaining('Unknown /resume subcommand "bogus"'),
    });
  });
});
