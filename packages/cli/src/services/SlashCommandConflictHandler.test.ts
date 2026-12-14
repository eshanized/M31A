import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SlashCommandConflictHandler } from './SlashCommandConflictHandler.js';
import {
  coreEvents,
  CoreEvent,
  type SlashCommandConflictsPayload,
  type SlashCommandConflict,
} from '@m31a/core';
import { CommandKind } from '../ui/commands/types.js';

vi.mock('@m31a/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@m31a/core')>();
  return {
    ...actual,
    coreEvents: {
      on: vi.fn(),
      off: vi.fn(),
      emitFeedback: vi.fn(),
    },
  };
});

describe('SlashCommandConflictHandler', () => {
  let handler: SlashCommandConflictHandler;

  /**
   * Helper to find and invoke the registered conflict event listener.
   */
  const simulateEvent = (conflicts: SlashCommandConflict[]) => {
    const callback = vi
      .mocked(coreEvents.on)
      .mock.calls.find(
        (call) => call[0] === CoreEvent.SlashCommandConflicts,
      )![1] as (payload: SlashCommandConflictsPayload) => void;
    callback({ conflicts });
  };

  beforeEach(() => {
    vi.useFakeTimers();
    handler = new SlashCommandConflictHandler();
    handler.start();
  });

  afterEach(() => {
    handler.stop();
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it('should listen for conflict events on start', () => {
    expect(coreEvents.on).toHaveBeenCalledWith(
      CoreEvent.SlashCommandConflicts,
      expect.any(Function),
    );
  });

  it('should display a descriptive message for a single skill conflict', () => {
    simulateEvent([
      {
        name: 'deploy',
        renamedTo: 'skill.deploy',
        loserKind: CommandKind.SKILL,
        winnerKind: CommandKind.BUILT_IN,
      },
    ]);

    vi.advanceTimersByTime(600);

    expect(coreEvents.emitFeedback).toHaveBeenCalledWith(
      'info',
      "Skill command '/deploy' was renamed to '/skill.deploy' because it conflicts with built-in command.",
    );
  });

  it('should display a descriptive message for a single MCP conflict', () => {
    simulateEvent([
      {
        name: 'pickle',
        renamedTo: 'test-server.pickle',
        loserMcpServerName: 'test-server',
        loserKind: CommandKind.MCP_PROMPT,
        winnerKind: CommandKind.USER_FILE,
      },
    ]);

    vi.advanceTimersByTime(600);

    expect(coreEvents.emitFeedback).toHaveBeenCalledWith(
      'info',
      "MCP server 'test-server' command '/pickle' was renamed to '/test-server.pickle' because it conflicts with user command.",
    );
  });

  it('should group multiple conflicts for the same command name', () => {
    simulateEvent([
      {
        name: 'launch',
        renamedTo: 'user.launch',
        loserKind: CommandKind.USER_FILE,
        winnerKind: CommandKind.WORKSPACE_FILE,
      },
      {
        name: 'launch',
        renamedTo: 'workspace.launch',
        loserKind: CommandKind.WORKSPACE_FILE,
        winnerKind: CommandKind.USER_FILE,
      },
    ]);

    vi.advanceTimersByTime(600);

    expect(coreEvents.emitFeedback).toHaveBeenCalledWith(
      'info',
      `Conflicts detected for command '/launch':
- User command '/launch' was renamed to '/user.launch'
- Workspace command '/launch' was renamed to '/workspace.launch'`,
    );
  });

  it('should debounce multiple events within the flush window', () => {
    const conflictA = {
      name: 'a',
      renamedTo: 'user.a',
      loserKind: CommandKind.USER_FILE,
      winnerKind: CommandKind.BUILT_IN,
    };

    simulateEvent([conflictA]);

    vi.advanceTimersByTime(200);

    simulateEvent([
      conflictA,
      {
        name: 'b',
        renamedTo: 'user.b',
        loserKind: CommandKind.USER_FILE,
        winnerKind: CommandKind.BUILT_IN,
      },
    ]);

    vi.advanceTimersByTime(600);

    // Should emit two feedbacks (one for each unique command name)
    expect(coreEvents.emitFeedback).toHaveBeenCalledTimes(2);
  });

  it('should deduplicate already notified conflicts', () => {
    const conflict = {
      name: 'deploy',
      renamedTo: 'user.deploy',
      loserKind: CommandKind.USER_FILE,
      winnerKind: CommandKind.BUILT_IN,
    };

    simulateEvent([conflict]);
    vi.advanceTimersByTime(600);
    expect(coreEvents.emitFeedback).toHaveBeenCalledTimes(1);

    vi.mocked(coreEvents.emitFeedback).mockClear();

    simulateEvent([conflict]);
    vi.advanceTimersByTime(600);
    expect(coreEvents.emitFeedback).not.toHaveBeenCalled();
  });

  it('should re-notify when a resolved conflict reappears', () => {
    const conflict = {
      name: 'deploy',
      renamedTo: 'user.deploy',
      loserKind: CommandKind.USER_FILE,
      winnerKind: CommandKind.BUILT_IN,
    };

    simulateEvent([conflict]);
    vi.advanceTimersByTime(600);
    expect(coreEvents.emitFeedback).toHaveBeenCalledTimes(1);

    vi.mocked(coreEvents.emitFeedback).mockClear();

    simulateEvent([]);
    vi.advanceTimersByTime(600);
    expect(coreEvents.emitFeedback).not.toHaveBeenCalled();

    simulateEvent([conflict]);
    vi.advanceTimersByTime(600);
    expect(coreEvents.emitFeedback).toHaveBeenCalledTimes(1);
  });

  it('should only re-notify for conflicts that were resolved and reappeared while keeping active ones deduplicated', () => {
    const conflictA = {
      name: 'deploy',
      renamedTo: 'user.deploy',
      loserKind: CommandKind.USER_FILE,
      winnerKind: CommandKind.BUILT_IN,
    };
    const conflictB = {
      name: 'test',
      renamedTo: 'user.test',
      loserKind: CommandKind.USER_FILE,
      winnerKind: CommandKind.BUILT_IN,
    };

    simulateEvent([conflictA, conflictB]);
    vi.advanceTimersByTime(600);
    expect(coreEvents.emitFeedback).toHaveBeenCalledTimes(2);

    vi.mocked(coreEvents.emitFeedback).mockClear();

    simulateEvent([conflictB]);
    vi.advanceTimersByTime(600);
    expect(coreEvents.emitFeedback).not.toHaveBeenCalled();

    simulateEvent([conflictA, conflictB]);
    vi.advanceTimersByTime(600);
    expect(coreEvents.emitFeedback).toHaveBeenCalledTimes(1);
    expect(coreEvents.emitFeedback).toHaveBeenCalledWith(
      'info',
      "User command '/deploy' was renamed to '/user.deploy' because it conflicts with built-in command.",
    );
  });

  it('should not duplicate pending notifications if a conflict is resolved and reappears within the same debounce window', () => {
    const conflict = {
      name: 'deploy',
      renamedTo: 'user.deploy',
      loserKind: CommandKind.USER_FILE,
      winnerKind: CommandKind.BUILT_IN,
    };

    simulateEvent([conflict]);
    vi.advanceTimersByTime(100);

    simulateEvent([]);
    vi.advanceTimersByTime(100);

    simulateEvent([conflict]);
    vi.advanceTimersByTime(600);

    expect(coreEvents.emitFeedback).toHaveBeenCalledTimes(1);
    expect(coreEvents.emitFeedback).toHaveBeenCalledWith(
      'info',
      "User command '/deploy' was renamed to '/user.deploy' because it conflicts with built-in command.",
    );
  });

  it('should not notify if a conflict is resolved within the debounce window', () => {
    const conflict = {
      name: 'deploy',
      renamedTo: 'user.deploy',
      loserKind: CommandKind.USER_FILE,
      winnerKind: CommandKind.BUILT_IN,
    };

    simulateEvent([conflict]);
    vi.advanceTimersByTime(200);

    simulateEvent([]);
    vi.advanceTimersByTime(600);

    expect(coreEvents.emitFeedback).not.toHaveBeenCalled();
  });

  it('should display a descriptive message for a skill conflict', () => {
    simulateEvent([
      {
        name: 'chat',
        renamedTo: 'skill.chat',
        loserKind: CommandKind.SKILL,
        winnerKind: CommandKind.BUILT_IN,
      },
    ]);

    vi.advanceTimersByTime(600);

    expect(coreEvents.emitFeedback).toHaveBeenCalledWith(
      'info',
      "Skill command '/chat' was renamed to '/skill.chat' because it conflicts with built-in command.",
    );
  });
});
