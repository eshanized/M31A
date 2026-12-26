import { CommandHandler } from './acpCommandHandler.js';
import { describe, it, expect } from 'vitest';

describe('CommandHandler', () => {
  it('parses commands correctly', () => {
    const handler = new CommandHandler();
    // @ts-expect-error - testing private method
    const parse = (query: string) => handler.parseSlashCommand(query);

    const memShow = parse('/memory show');
    expect(memShow.commandToExecute?.name).toBe('memory show');
    expect(memShow.args).toBe('');

    const memList = parse('/memory list');
    expect(memList.commandToExecute?.name).toBe('memory list');

    const extList = parse('/extensions list');
    expect(extList.commandToExecute).toBeUndefined();

    const init = parse('/init');
    expect(init.commandToExecute?.name).toBe('init');

    const about = parse('/about');
    expect(about.commandToExecute?.name).toBe('about');

    const check = parse('/check');
    expect(check.commandToExecute?.name).toBe('check');

    const help = parse('/help');
    expect(help.commandToExecute?.name).toBe('help');
  });
});
