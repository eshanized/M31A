import { describe, expect, it, vi } from 'vitest';
import {
  isKnownSafeCommand,
  isDangerousCommand,
  isStrictlyApproved,
} from './commandSafety.js';
import * as shellUtils from '../../utils/shell-utils.js';

vi.mock('../../utils/shell-utils.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../utils/shell-utils.js')>();
  return {
    ...actual,
    initializeShellParsers: vi.fn(actual.initializeShellParsers),
    parseCommandDetailsAsync: vi.fn(actual.parseCommandDetailsAsync),
    splitCommandsAsync: vi.fn(actual.splitCommandsAsync),
  };
});

describe('Windows commandSafety', () => {
  describe('isKnownSafeCommand', () => {
    it('should identify known safe commands', () => {
      expect(isKnownSafeCommand(['dir'])).toBe(true);
      expect(isKnownSafeCommand(['echo', 'hello'])).toBe(true);
      expect(isKnownSafeCommand(['whoami'])).toBe(true);
    });

    it('should strip .exe extension for safe commands', () => {
      expect(isKnownSafeCommand(['dir.exe'])).toBe(true);
      expect(isKnownSafeCommand(['ECHO.EXE', 'hello'])).toBe(true);
      expect(isKnownSafeCommand(['WHOAMI.exe'])).toBe(true);
    });

    it('should reject unknown commands', () => {
      expect(isKnownSafeCommand(['unknown'])).toBe(false);
      expect(isKnownSafeCommand(['npm', 'install'])).toBe(false);
    });

    it('should reject safe commands when effectiveCwd is outside workspace', () => {
      expect(isKnownSafeCommand(['dir'], 'C:\\Windows', 'C:\\workspace')).toBe(
        false,
      );
    });

    it('should reject file-reading commands with options pointing outside workspace', () => {
      expect(
        isKnownSafeCommand(
          ['findstr', '/F:C:\\Windows\\win.ini', 'foo'],
          'C:\\workspace',
          'C:\\workspace',
        ),
      ).toBe(false);
      expect(
        isKnownSafeCommand(
          ['findstr', '/F:subdir\\..\\..\\outside\\win.ini', 'foo'],
          'C:\\workspace',
          'C:\\workspace',
        ),
      ).toBe(false);
      expect(
        isKnownSafeCommand(
          ['dir', '/Windows/win.ini'],
          'C:\\workspace',
          'C:\\workspace',
        ),
      ).toBe(false);
      expect(
        isKnownSafeCommand(
          ['dir', '/windows'],
          'C:\\workspace',
          'C:\\workspace',
        ),
      ).toBe(false);
      expect(
        isKnownSafeCommand(
          ['sort', 'C:\\Windows\\win.ini'],
          'C:\\workspace',
          'C:\\workspace',
        ),
      ).toBe(false);
    });

    it('should reject cd with switches escaping workspace and bare cd escaping', () => {
      expect(
        isKnownSafeCommand(
          ['cd', '-Path', '..\\outside'],
          'C:\\workspace',
          'C:\\workspace',
        ),
      ).toBe(false);
      expect(
        isKnownSafeCommand(
          ['cd', '/windows'],
          'C:\\workspace',
          'C:\\workspace',
        ),
      ).toBe(false);
      expect(isKnownSafeCommand(['cd'], 'C:\\workspace', 'C:\\workspace')).toBe(
        false,
      );
    });

    it('should allow file-reading commands with valid switches', () => {
      expect(
        isKnownSafeCommand(['dir', '/B'], 'C:\\workspace', 'C:\\workspace'),
      ).toBe(true);
      expect(
        isKnownSafeCommand(['findstr', '/s'], 'C:\\workspace', 'C:\\workspace'),
      ).toBe(true);
      expect(
        isKnownSafeCommand(
          ['sort', '-nonExistentFlag'],
          'C:\\workspace',
          'C:\\workspace',
        ),
      ).toBe(true);
    });

    it('should reject virtual __write for empty or escaping paths', () => {
      const workspace = 'C:\\workspace';

      expect(isKnownSafeCommand(['__write'], workspace, workspace)).toBe(false);
      expect(isKnownSafeCommand(['__write', ''], workspace, workspace)).toBe(
        false,
      );
      expect(
        isKnownSafeCommand(
          ['__write', 'C:\\Windows\\System32\\evil'],
          workspace,
          workspace,
        ),
      ).toBe(false);
      expect(
        isKnownSafeCommand(['__write', '..\\escape.txt'], workspace, workspace),
      ).toBe(false);
      expect(
        isKnownSafeCommand(['__write', '../escape.txt'], workspace, workspace),
      ).toBe(false);
      expect(
        isKnownSafeCommand(
          ['__write', 'C:\\workspace\\write-virtual.txt', '..\\escape.txt'],
          workspace,
          workspace,
        ),
      ).toBe(false);
    });

    it.runIf(process.platform === 'win32')(
      'should allow virtual __write for paths inside workspace on Windows',
      () => {
        const workspace = 'C:\\workspace';
        expect(
          isKnownSafeCommand(
            ['__write', 'C:\\workspace\\write-virtual.txt'],
            workspace,
            workspace,
          ),
        ).toBe(true);
        expect(
          isKnownSafeCommand(
            ['__write', 'write-virtual.txt'],
            workspace,
            workspace,
          ),
        ).toBe(true);
      },
    );
  });

  describe('isStrictlyApproved virtual __write', () => {
    it('rejects empty or escaping args', async () => {
      const workspace = 'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\ws';

      expect(
        await isStrictlyApproved('__write', [], [], workspace, workspace),
      ).toBe(false);
      expect(
        await isStrictlyApproved(
          '__write',
          ['C:\\Windows\\System32\\evil'],
          [],
          workspace,
          workspace,
        ),
      ).toBe(false);
      expect(
        await isStrictlyApproved(
          '__write',
          ['../escape.txt'],
          [],
          workspace,
          workspace,
        ),
      ).toBe(false);
    });

    it.runIf(process.platform === 'win32')(
      'approves literal in-workspace paths on Windows',
      async () => {
        const workspace = 'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\ws';
        const insideFile =
          'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\ws\\write virtual & file.txt';

        expect(
          await isStrictlyApproved(
            '__write',
            [insideFile],
            [],
            workspace,
            workspace,
          ),
        ).toBe(true);
      },
    );
  });

  describe('isDangerousCommand', () => {
    it('should identify dangerous commands', () => {
      expect(isDangerousCommand(['del', 'file.txt'])).toBe(true);
      expect(isDangerousCommand(['powershell', '-Command', 'echo'])).toBe(true);
      expect(isDangerousCommand(['cmd', '/c', 'dir'])).toBe(true);
    });

    it('should strip .exe extension for dangerous commands', () => {
      expect(isDangerousCommand(['del.exe', 'file.txt'])).toBe(true);
      expect(isDangerousCommand(['POWERSHELL.EXE', '-Command', 'echo'])).toBe(
        true,
      );
      expect(isDangerousCommand(['cmd.exe', '/c', 'dir'])).toBe(true);
    });

    it('should not flag safe commands as dangerous', () => {
      expect(isDangerousCommand(['dir'])).toBe(false);
      expect(isDangerousCommand(['echo', 'hello'])).toBe(false);
    });
  });

  // Issue #224: strict approval must fail closed on parse failure.
  describe('isStrictlyApproved fail-closed parsing', () => {
    it('still approves valid read-only commands', async () => {
      expect(await isStrictlyApproved('echo', ['hello'])).toBe(true);
      expect(await isStrictlyApproved('dir', [])).toBe(true);
    });

    it('rejects malformed input containing a known-safe executable', async () => {
      expect(await isStrictlyApproved('echo', ['hello', '"unterminated'])).toBe(
        false,
      );
      expect(await isStrictlyApproved('dir', ['"unterminated'])).toBe(false);
    });

    it('rejects malformed input even when the tool is explicitly approved', async () => {
      expect(
        await isStrictlyApproved('eviltool', ['"unterminated'], ['eviltool']),
      ).toBe(false);
    });

    it('rejects malformed input that could hide a trailing dangerous command', async () => {
      // Unterminated quote exercises the hasError path, not a partial parse.
      expect(
        await isStrictlyApproved(
          'echo',
          ['hi && del everything "unterminated'],
          ['echo', 'del'],
        ),
      ).toBe(false);
    });

    it('rejects empty input', async () => {
      expect(await isStrictlyApproved('', [], ['echo'])).toBe(false);
      expect(await isStrictlyApproved(' ', [], ['echo'])).toBe(false);
    });

    it('rejects a parser result with hasError: true', async () => {
      vi.mocked(shellUtils.parseCommandDetailsAsync).mockResolvedValueOnce({
        details: [{ name: 'echo', text: 'echo hello', startIndex: 0 }],
        hasError: true,
      });
      expect(await isStrictlyApproved('echo', ['hello'], ['echo'])).toBe(false);
    });

    it('rejects a null asynchronous parser result', async () => {
      vi.mocked(shellUtils.parseCommandDetailsAsync).mockResolvedValueOnce(
        null,
      );
      expect(await isStrictlyApproved('echo', ['hello'], ['echo'])).toBe(false);
    });

    it('rejects non-empty input that produces no parsed commands', async () => {
      vi.mocked(shellUtils.parseCommandDetailsAsync).mockResolvedValueOnce({
        details: [],
        hasError: false,
      });
      expect(await isStrictlyApproved('echo', ['hello'], ['echo'])).toBe(false);
    });

    it('rejects an asynchronous parser rejection', async () => {
      vi.mocked(shellUtils.parseCommandDetailsAsync).mockRejectedValueOnce(
        new Error('async parse failure'),
      );
      expect(await isStrictlyApproved('echo', ['hello'], ['echo'])).toBe(false);
    });

    it('rejects an aborted asynchronous parse', async () => {
      const abortError = new Error('The operation was aborted');
      abortError.name = 'AbortError';
      vi.mocked(shellUtils.parseCommandDetailsAsync).mockRejectedValueOnce(
        abortError,
      );
      expect(await isStrictlyApproved('echo', ['hello'], ['echo'])).toBe(false);
    });

    it('rejects a parser initialization exception', async () => {
      vi.mocked(shellUtils.initializeShellParsers).mockRejectedValueOnce(
        new Error('init failure'),
      );
      expect(await isStrictlyApproved('echo', ['hello'], ['echo'])).toBe(false);
    });

    it('rejects an asynchronous split that returns no commands', async () => {
      vi.mocked(shellUtils.splitCommandsAsync).mockResolvedValueOnce([]);
      expect(await isStrictlyApproved('echo', ['hello'])).toBe(false);
    });

    it('rejects a partial asynchronous split that omits a trailing command', async () => {
      vi.mocked(shellUtils.splitCommandsAsync).mockResolvedValueOnce([
        'echo hi',
      ]);
      expect(await isStrictlyApproved('echo', ['hi && dir'])).toBe(false);
    });

    it('rejects a hasError:false parse whose details omit a split segment', async () => {
      // Divergence between parse details and pipeline segments is still
      // rejected; parser-internal truncation is covered separately by
      // the isComplete evidence tests (#326).
      vi.mocked(shellUtils.parseCommandDetailsAsync).mockResolvedValueOnce({
        details: [{ name: 'echo', text: 'echo hi', startIndex: 0 }],
        hasError: false,
        isComplete: true,
      });
      expect(await isStrictlyApproved('echo', ['hi && dir'])).toBe(false);
    });

    it('rejects a hasError:false parse that reports itself incomplete (#326)', async () => {
      // Details and the real split agree on this single command, so only
      // the parser-level completeness evidence can reject it.
      vi.mocked(shellUtils.parseCommandDetailsAsync).mockResolvedValueOnce({
        details: [{ name: 'echo', text: 'echo hello', startIndex: 0 }],
        hasError: false,
        isComplete: false,
      });
      expect(await isStrictlyApproved('echo', ['hello'], ['echo'])).toBe(false);
    });

    it('rejects a trailing variable invocation the PowerShell parser cannot name (#326)', async () => {
      // `& $evil` has no static command name; the PowerShell AST parse
      // reports the input incomplete instead of silently dropping it, so
      // the preceding known-safe Get-ChildItem cannot carry approval.
      expect(
        await isStrictlyApproved('powershell', [
          '-Command',
          'Get-ChildItem; & $evil',
        ]),
      ).toBe(false);
    });

    it('uses the sync parse/split seam when splitCommands is stubbed', async () => {
      const parseSpy = vi
        .spyOn(shellUtils, 'parseCommandDetails')
        .mockImplementationOnce(() => ({
          details: [
            { name: 'echo', text: 'echo hi', startIndex: 0 },
            { name: 'dir', text: 'dir', startIndex: 9 },
          ],
          hasError: false,
          isComplete: true,
        }));
      const splitSpy = vi
        .spyOn(shellUtils, 'splitCommands')
        .mockImplementationOnce(() => ['echo hi']);
      try {
        expect(await isStrictlyApproved('echo', ['hi && dir'])).toBe(false);
        expect(parseSpy).toHaveBeenCalledWith('echo hi && dir', undefined, {
          allowBashFallback: false,
        });
        expect(splitSpy).toHaveBeenCalledWith('echo hi && dir', undefined, {
          allowBashFallback: false,
        });
      } finally {
        parseSpy.mockRestore();
        splitSpy.mockRestore();
      }
    });
  });
});
