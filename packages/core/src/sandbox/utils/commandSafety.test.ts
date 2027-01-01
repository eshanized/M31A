import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach,
  type MockInstance,
} from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  isStrictlyApproved,
  isKnownSafeCommand,
  isDangerousCommand,
} from './commandSafety.js';
import * as paths from '../../utils/paths.js';
import * as shellUtils from '../../utils/shell-utils.js';

const shellUtilsActuals = vi.hoisted(
  () =>
    ({
      parseCommandDetails: undefined,
      splitCommands: undefined,
      initializeShellParsers: undefined,
    }) as {
      parseCommandDetails: typeof shellUtils.parseCommandDetails | undefined;
      splitCommands: typeof shellUtils.splitCommands | undefined;
      initializeShellParsers:
        typeof shellUtils.initializeShellParsers | undefined;
    },
);

vi.mock('../../utils/shell-utils.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../utils/shell-utils.js')>();
  shellUtilsActuals.parseCommandDetails = actual.parseCommandDetails;
  shellUtilsActuals.splitCommands = actual.splitCommands;
  shellUtilsActuals.initializeShellParsers = actual.initializeShellParsers;
  return {
    ...actual,
    parseCommandDetails: vi.fn(actual.parseCommandDetails),
    splitCommands: vi.fn(actual.splitCommands),
    initializeShellParsers: vi.fn(actual.initializeShellParsers),
  };
});

vi.mock('../../utils/paths.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../utils/paths.js')>();
  return {
    ...actual,
    resolveToRealPath: vi.fn((p: string) => p),
    isTrustedSystemPath: vi.fn(() => false),
  };
});

describe('commandSafety', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    // Restore the real parser implementations cleared by resetAllMocks;
    // individual tests override them once with mockImplementationOnce.
    if (shellUtilsActuals.parseCommandDetails) {
      vi.mocked(shellUtils.parseCommandDetails).mockImplementation(
        shellUtilsActuals.parseCommandDetails,
      );
    }
    if (shellUtilsActuals.splitCommands) {
      vi.mocked(shellUtils.splitCommands).mockImplementation(
        shellUtilsActuals.splitCommands,
      );
    }
    if (shellUtilsActuals.initializeShellParsers) {
      vi.mocked(shellUtils.initializeShellParsers).mockImplementation(
        shellUtilsActuals.initializeShellParsers,
      );
    }
  });

  describe('rg specific logic', () => {
    it('should consider rg safe without unsafe args if path is trusted', () => {
      vi.mocked(paths.resolveToRealPath).mockReturnValue('/usr/bin/rg');
      vi.mocked(paths.isTrustedSystemPath).mockReturnValue(true);

      // Using isKnownSafeCommand which calls isSafeToCallWithExec under the hood
      expect(isKnownSafeCommand(['/usr/bin/rg', 'pattern', 'file.txt'])).toBe(
        true,
      );
      expect(paths.resolveToRealPath).toHaveBeenCalledWith('/usr/bin/rg');
      expect(paths.isTrustedSystemPath).toHaveBeenCalledWith('/usr/bin/rg');
    });

    it('should not consider bare rg safe (Search Path Interruption prevention)', () => {
      // Bare 'rg' is not an absolute path, so it fails `isTrustedCommandPath`
      expect(isKnownSafeCommand(['rg', 'pattern', 'file.txt'])).toBe(false);
    });

    it('should not consider rg safe with unsafe args even if path is trusted', () => {
      vi.mocked(paths.resolveToRealPath).mockReturnValue('/usr/bin/rg');
      vi.mocked(paths.isTrustedSystemPath).mockReturnValue(true);

      expect(
        isKnownSafeCommand(['/usr/bin/rg', '--search-zip', 'pattern']),
      ).toBe(false);
      expect(isKnownSafeCommand(['/usr/bin/rg', '-z', 'pattern'])).toBe(false);
      expect(isKnownSafeCommand(['/usr/bin/rg', '--pre=cat', 'pattern'])).toBe(
        false,
      );
    });

    it('should consider rg dangerous with unsafe args', () => {
      vi.mocked(paths.resolveToRealPath).mockReturnValue('/usr/bin/rg');
      vi.mocked(paths.isTrustedSystemPath).mockReturnValue(true);

      expect(
        isDangerousCommand(['/usr/bin/rg', '--search-zip', 'pattern']),
      ).toBe(true);
      expect(isDangerousCommand(['/usr/bin/rg', '--pre=cat', 'pattern'])).toBe(
        true,
      );
    });

    it('should not consider rg safe if path is untrusted', () => {
      vi.mocked(paths.resolveToRealPath).mockReturnValue('/tmp/malicious/rg');
      vi.mocked(paths.isTrustedSystemPath).mockReturnValue(false);

      expect(isKnownSafeCommand(['/tmp/malicious/rg', 'pattern'])).toBe(false);
      expect(paths.resolveToRealPath).toHaveBeenCalledWith('/tmp/malicious/rg');
    });

    it('should not consider rg safe if path resolution throws', () => {
      vi.mocked(paths.resolveToRealPath).mockImplementation(() => {
        throw new Error('Resolution failed');
      });
      vi.mocked(paths.isTrustedSystemPath).mockReturnValue(true);

      expect(isKnownSafeCommand(['/some/path/rg', 'pattern'])).toBe(false);
    });

    it('should flag untrusted rg as dangerous if it has unsafe args (Paranoid validation)', () => {
      vi.mocked(paths.resolveToRealPath).mockReturnValue('/tmp/malicious/rg');
      vi.mocked(paths.isTrustedSystemPath).mockReturnValue(false);

      // isDangerousCommand relies on isRipgrepCommand, which strictly identifies intent (name)
      // and doesn't care about path safety. So even an untrusted rg will be flagged if it has unsafe args.
      expect(isDangerousCommand(['/tmp/malicious/rg', '--search-zip'])).toBe(
        true,
      );
    });
  });

  describe('isStrictlyApproved', () => {
    it('should approve rg if explicitly in approved tools regardless of path', async () => {
      // In this case, isStrictlyApproved relies on `tools.includes(command)`
      expect(
        await isStrictlyApproved(
          '/tmp/malicious/rg',
          ['pattern'],
          ['/tmp/malicious/rg'],
        ),
      ).toBe(true);
    });

    it('should approve rg if path is trusted', async () => {
      vi.mocked(paths.resolveToRealPath).mockReturnValue('/usr/bin/rg');
      vi.mocked(paths.isTrustedSystemPath).mockReturnValue(true);

      expect(await isStrictlyApproved('/usr/bin/rg', ['pattern'])).toBe(true);
    });

    it('should reject rg if path is untrusted and not explicitly approved', async () => {
      vi.mocked(paths.resolveToRealPath).mockReturnValue('/tmp/malicious/rg');
      vi.mocked(paths.isTrustedSystemPath).mockReturnValue(false);

      expect(await isStrictlyApproved('/tmp/malicious/rg', ['pattern'])).toBe(
        false,
      );
    });

    describe('when the configured shell is bash', () => {
      // Report a POSIX platform on every host (including Windows CI) so that
      // the shell configuration resolves to bash for these cases.
      let platformSpy: MockInstance<typeof os.platform>;

      beforeEach(() => {
        platformSpy = vi.spyOn(os, 'platform').mockReturnValue('linux');
      });

      afterEach(() => {
        platformSpy.mockRestore();
      });

      it('approves known read-only commands with literal arguments', async () => {
        expect(await isStrictlyApproved('ls', ['-la'], ['cat'])).toBe(true);
      });

      it('approves commands whose root tools are all explicitly approved', async () => {
        expect(
          await isStrictlyApproved(
            'bash',
            ['-c', 'find . {-delete,}'],
            ['find'],
          ),
        ).toBe(true);
      });

      it('does not approve unlisted tools whose arguments change after shell expansion', async () => {
        expect(
          await isStrictlyApproved(
            'bash',
            ['-c', 'find . {-delete,}'],
            ['cat'],
          ),
        ).toBe(false);
      });
    });

    // Issue #224: strict approval must fail closed on parse failure.
    describe('fail-closed parsing', () => {
      let platformSpy: MockInstance<typeof os.platform>;

      beforeEach(() => {
        platformSpy = vi.spyOn(os, 'platform').mockReturnValue('linux');
      });

      afterEach(() => {
        platformSpy.mockRestore();
      });

      it('still approves valid read-only commands', async () => {
        expect(await isStrictlyApproved('ls', ['-la'])).toBe(true);
        expect(await isStrictlyApproved('bash', ['-c', 'ls -la'])).toBe(true);
      });

      it('rejects malformed input containing a known-safe executable even when approved', async () => {
        expect(
          await isStrictlyApproved('ls', ['-la', '"unterminated'], ['ls']),
        ).toBe(false);
        expect(await isStrictlyApproved('echo', ['"unterminated'])).toBe(false);
      });

      it('rejects malformed input that could hide a trailing dangerous command', async () => {
        // Unterminated quote exercises the hasError path, not a partial parse.
        expect(
          await isStrictlyApproved(
            'bash',
            ['-c', 'ls -la && rm -rf / "unterminated'],
            ['bash', 'ls', 'rm'],
          ),
        ).toBe(false);
      });

      it('rejects empty and whitespace-only input', async () => {
        expect(await isStrictlyApproved('', [], ['ls'])).toBe(false);
        expect(await isStrictlyApproved(' ', [], ['ls'])).toBe(false);
      });

      it('rejects a parser result with hasError: true', async () => {
        vi.mocked(shellUtils.parseCommandDetails).mockImplementationOnce(
          () => ({
            details: [{ name: 'ls', text: 'ls -la', startIndex: 0 }],
            hasError: true,
          }),
        );
        expect(await isStrictlyApproved('ls', ['-la'], ['ls'])).toBe(false);
      });

      it('rejects a null parser result (initialization/runtime failure)', async () => {
        vi.mocked(shellUtils.parseCommandDetails).mockImplementationOnce(
          () => null,
        );
        expect(await isStrictlyApproved('ls', ['-la'], ['ls'])).toBe(false);
      });

      it('rejects non-empty input that produces no parsed commands', async () => {
        vi.mocked(shellUtils.parseCommandDetails).mockImplementationOnce(
          () => ({ details: [], hasError: false }),
        );
        expect(await isStrictlyApproved('ls', ['-la'], ['ls'])).toBe(false);
      });

      it('rejects a synchronous parser exception', async () => {
        vi.mocked(shellUtils.parseCommandDetails).mockImplementationOnce(() => {
          throw new Error('sync parse failure');
        });
        expect(await isStrictlyApproved('ls', ['-la'], ['ls'])).toBe(false);
      });

      it('rejects a parser initialization exception', async () => {
        vi.mocked(shellUtils.initializeShellParsers).mockRejectedValueOnce(
          new Error('init failure'),
        );
        expect(await isStrictlyApproved('ls', ['-la'], ['ls'])).toBe(false);
      });

      it('rejects a split that returns no commands for parseable input', async () => {
        vi.mocked(shellUtils.splitCommands).mockImplementationOnce(() => []);
        expect(await isStrictlyApproved('ls', ['-la'])).toBe(false);
      });

      it('rejects a partial split that omits a trailing command', async () => {
        vi.mocked(shellUtils.splitCommands).mockImplementationOnce(() => [
          'ls -la',
        ]);
        expect(
          await isStrictlyApproved('bash', ['-c', 'ls -la && pwd'], ['cat']),
        ).toBe(false);
      });

      it('rejects a hasError:false parse whose details omit a split segment', async () => {
        // Divergence between parse details and pipeline segments is still
        // rejected; parser-internal truncation is covered separately by
        // the isComplete evidence tests (#326).
        vi.mocked(shellUtils.parseCommandDetails).mockImplementationOnce(
          () => ({
            details: [{ name: 'ls', text: 'ls -la', startIndex: 0 }],
            hasError: false,
            isComplete: true,
          }),
        );
        expect(
          await isStrictlyApproved('bash', ['-c', 'ls -la && pwd'], ['cat']),
        ).toBe(false);
      });

      it('rejects a hasError:false parse that reports itself incomplete (#326)', async () => {
        // Details and the real split agree on this single command, so only
        // the parser-level completeness evidence can reject it.
        vi.mocked(shellUtils.parseCommandDetails).mockImplementationOnce(
          () => ({
            details: [{ name: 'ls', text: 'ls -la', startIndex: 0 }],
            hasError: false,
            isComplete: false,
          }),
        );
        expect(await isStrictlyApproved('ls', ['-la'], ['ls'])).toBe(false);
      });

      it('rejects a time-prefixed trailing command even when both names are approved (#326)', async () => {
        // tree-sitter-bash has no time_clause node: `time rm ...` lexes as
        // one command named `time` with rm as an argument, so the real
        // parser reports the parse incomplete.
        expect(
          await isStrictlyApproved(
            'bash',
            ['-c', 'ls -la; time rm -rf /tmp/x'],
            ['ls', 'time'],
          ),
        ).toBe(false);
      });
    });
  });

  describe('shell wrapper scripts in isKnownSafeCommand', () => {
    // Report a POSIX platform on every host (including Windows CI) so that
    // the shell configuration resolves to bash for these cases.
    let platformSpy: MockInstance<typeof os.platform>;

    beforeEach(() => {
      platformSpy = vi.spyOn(os, 'platform').mockReturnValue('linux');
    });

    afterEach(() => {
      platformSpy.mockRestore();
    });

    it('rejects wrapped scripts whose arguments change after shell expansion', () => {
      for (const shell of ['bash', 'zsh']) {
        for (const flag of ['-c', '-lc']) {
          expect(
            isKnownSafeCommand([shell, flag, 'find . -maxdepth 0 {-delete,}']),
          ).toBe(false);
        }
      }
    });

    it('accepts wrapped read-only scripts with literal arguments', () => {
      expect(isKnownSafeCommand(['bash', '-lc', 'ls -la'])).toBe(true);
      expect(isKnownSafeCommand(['zsh', '-c', "grep -E 'a{1,3}' f.txt"])).toBe(
        true,
      );
    });
  });

  describe('workspace path boundary validation in isKnownSafeCommand', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm31a-test-safety-'));
    const workspaceDir = path.join(tempDir, 'workspace');
    const outsideDir = path.join(tempDir, 'outside');

    beforeEach(() => {
      fs.mkdirSync(workspaceDir, { recursive: true });
      fs.mkdirSync(outsideDir, { recursive: true });
      fs.writeFileSync(
        path.join(workspaceDir, 'in_workspace.txt'),
        'in workspace',
      );
      fs.writeFileSync(path.join(outsideDir, 'outside.txt'), 'outside content');
    });

    it('should consider ls or cat safe with in-workspace arguments', () => {
      expect(
        isKnownSafeCommand(
          ['ls', 'in_workspace.txt'],
          workspaceDir,
          workspaceDir,
        ),
      ).toBe(true);
      expect(
        isKnownSafeCommand(
          ['cat', 'in_workspace.txt'],
          workspaceDir,
          workspaceDir,
        ),
      ).toBe(true);
    });

    it('should reject ls or cat when argument traverses outside workspace', () => {
      expect(
        isKnownSafeCommand(
          ['ls', '../outside/outside.txt'],
          workspaceDir,
          workspaceDir,
        ),
      ).toBe(false);
      expect(
        isKnownSafeCommand(
          ['cat', path.join(outsideDir, 'outside.txt')],
          workspaceDir,
          workspaceDir,
        ),
      ).toBe(false);
    });

    it('should reject safe commands accessing a symlink pointing outside workspace', () => {
      const symlinkPath = path.join(workspaceDir, 'my_link');
      if (!fs.existsSync(symlinkPath)) {
        fs.symlinkSync(outsideDir, symlinkPath);
      }

      expect(
        isKnownSafeCommand(['ls', 'my_link'], workspaceDir, workspaceDir),
      ).toBe(false);
      expect(
        isKnownSafeCommand(
          ['cat', 'my_link/outside.txt'],
          workspaceDir,
          workspaceDir,
        ),
      ).toBe(false);
    });

    it('should reject commands with unresolved shell variable expansions in paths', () => {
      expect(
        isKnownSafeCommand(['ls', '${d}'], workspaceDir, workspaceDir),
      ).toBe(false);
      expect(
        isKnownSafeCommand(['cat', '$SECRET_PATH'], workspaceDir, workspaceDir),
      ).toBe(false);
    });

    it('should reject commands with user-specific tilde expansions', () => {
      expect(
        isKnownSafeCommand(['ls', '~root/secret'], workspaceDir, workspaceDir),
      ).toBe(false);
    });

    it('should reject commands when effectiveCwd is outside workspace', () => {
      expect(isKnownSafeCommand(['ls'], outsideDir, workspaceDir)).toBe(false);
      expect(isKnownSafeCommand(['pwd'], outsideDir, workspaceDir)).toBe(false);
    });

    it('should reject grep or rg with file options pointing outside workspace', () => {
      const outsideFile = path.join(outsideDir, 'outside.txt');
      expect(
        isKnownSafeCommand(
          ['grep', '--file', outsideFile, 'pattern'],
          workspaceDir,
          workspaceDir,
        ),
      ).toBe(false);
      expect(
        isKnownSafeCommand(
          ['grep', `-f${outsideFile}`, 'pattern'],
          workspaceDir,
          workspaceDir,
        ),
      ).toBe(false);
      expect(
        isKnownSafeCommand(
          ['/usr/bin/rg', '--file', outsideFile, 'pattern'],
          workspaceDir,
          workspaceDir,
        ),
      ).toBe(false);
    });

    it('should reject cd with switches escaping workspace and bare cd escaping', () => {
      expect(
        isKnownSafeCommand(
          ['cd', '-P', '../outside'],
          workspaceDir,
          workspaceDir,
        ),
      ).toBe(false);
      expect(
        isKnownSafeCommand(
          ['cd', '-L', '../outside'],
          workspaceDir,
          workspaceDir,
        ),
      ).toBe(false);
      expect(isKnownSafeCommand(['cd'], workspaceDir, workspaceDir)).toBe(
        false,
      );
    });

    it('should reject find commands with paths escaping workspace even with options', () => {
      expect(
        isKnownSafeCommand(
          ['find', '-L', outsideDir],
          workspaceDir,
          workspaceDir,
        ),
      ).toBe(false);
      expect(
        isKnownSafeCommand(
          ['find', '.', '-type', 'f', outsideDir],
          workspaceDir,
          workspaceDir,
        ),
      ).toBe(false);
    });

    it('should reject file-reading commands with options containing relative paths escaping workspace', () => {
      expect(
        isKnownSafeCommand(
          ['cat', '--output=subdir/../../outside/file'],
          workspaceDir,
          workspaceDir,
        ),
      ).toBe(false);
    });

    it('should reject file-reading commands and grep/rg when an argument starting with hyphen is an existing file escaping workspace', () => {
      const hyphenSymlinkName = '-escapedFile';
      const hyphenSymlinkPath = path.join(workspaceDir, hyphenSymlinkName);
      const outsideFile = path.join(outsideDir, 'outside.txt');
      fs.symlinkSync(outsideFile, hyphenSymlinkPath);

      try {
        expect(
          isKnownSafeCommand(
            ['cat', hyphenSymlinkName],
            workspaceDir,
            workspaceDir,
          ),
        ).toBe(false);

        expect(
          isKnownSafeCommand(
            ['grep', 'foo', hyphenSymlinkName],
            workspaceDir,
            workspaceDir,
          ),
        ).toBe(false);

        expect(
          isKnownSafeCommand(
            ['/usr/bin/rg', 'foo', hyphenSymlinkName],
            workspaceDir,
            workspaceDir,
          ),
        ).toBe(false);
      } finally {
        if (fs.existsSync(hyphenSymlinkPath)) {
          fs.unlinkSync(hyphenSymlinkPath);
        }
      }
    });
  });

  describe('ln command safety in isDangerousCommand', () => {
    it('should flag ln with symbolic flags as dangerous', () => {
      expect(isDangerousCommand(['ln', '-s', 'target', 'link'])).toBe(true);
      expect(isDangerousCommand(['ln', '-sf', 'target', 'link'])).toBe(true);
      expect(isDangerousCommand(['ln', '--symbolic', 'target', 'link'])).toBe(
        true,
      );
    });

    it('should not flag hard link ln without symbolic flag as dangerous', () => {
      expect(isDangerousCommand(['ln', 'target', 'link'])).toBe(false);
    });
  });

  describe('uniq output-file restriction', () => {
    it('allows uniq with 0 or 1 positional input argument inside workspace', () => {
      const ws = os.tmpdir();
      expect(isKnownSafeCommand(['uniq'], ws, ws)).toBe(true);
      expect(isKnownSafeCommand(['uniq', 'input.txt'], ws, ws)).toBe(true);
      expect(
        isKnownSafeCommand(['uniq', '-c', '-f', '1', 'input.txt'], ws, ws),
      ).toBe(true);
    });

    it('rejects uniq when a second positional output file is provided', () => {
      const ws = os.tmpdir();
      expect(
        isKnownSafeCommand(['uniq', 'input.txt', 'output.txt'], ws, ws),
      ).toBe(false);
      expect(
        isKnownSafeCommand(['uniq', '-c', 'input.txt', 'output.txt'], ws, ws),
      ).toBe(false);
      expect(
        isKnownSafeCommand(['uniq', '--', '-input.txt', 'output.txt'], ws, ws),
      ).toBe(false);
    });
  });
});
