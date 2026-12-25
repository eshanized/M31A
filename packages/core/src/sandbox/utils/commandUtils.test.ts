import { describe, it, expect, vi } from 'vitest';
import { isStrictlyApproved } from './commandUtils.js';
import type { SandboxRequest } from '../../services/sandboxManager.js';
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

// These cases describe bash semantics. Report a POSIX platform on every host
// (including Windows CI) so that the shell configuration resolves to bash.
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return {
    ...actual,
    default: {
      ...actual,
      platform: () => 'linux',
    },
    platform: () => 'linux',
  };
});

const createRequest = (command: string, args: string[]): SandboxRequest => ({
  command,
  args,
  cwd: process.cwd(),
  env: {},
});

describe('isStrictlyApproved', () => {
  it('returns false when no tools are approved', async () => {
    expect(await isStrictlyApproved(createRequest('ls', ['-la']), [])).toBe(
      false,
    );
    expect(await isStrictlyApproved(createRequest('ls', ['-la']))).toBe(false);
  });

  it('approves known read-only commands with literal arguments', async () => {
    expect(
      await isStrictlyApproved(createRequest('ls', ['-la']), ['cat']),
    ).toBe(true);
  });

  it('approves commands whose root tools are all explicitly approved', async () => {
    expect(
      await isStrictlyApproved(
        createRequest('bash', ['-c', 'find . {-delete,}']),
        ['find'],
      ),
    ).toBe(true);
  });

  it('does not approve unlisted tools whose arguments change after shell expansion', async () => {
    expect(
      await isStrictlyApproved(
        createRequest('bash', ['-c', 'find . {-delete,}']),
        ['cat'],
      ),
    ).toBe(false);
  });

  // Issue #224: strict approval must fail closed on parse failure; a
  // parser failure must not become a strict-approval flag that sandbox
  // managers turn into workspace write access.
  it('rejects malformed input even when the tool is explicitly approved', async () => {
    expect(
      await isStrictlyApproved(createRequest('ls', ['-la', '"unterminated']), [
        'ls',
      ]),
    ).toBe(false);
    expect(
      await isStrictlyApproved(
        createRequest('bash', ['-c', 'ls -la && rm -rf / "unterminated']),
        ['bash', 'ls', 'rm'],
      ),
    ).toBe(false);
  });

  it('rejects empty input', async () => {
    expect(await isStrictlyApproved(createRequest('', []), ['ls'])).toBe(false);
  });

  it('rejects a parser result with hasError: true', async () => {
    vi.mocked(shellUtils.parseCommandDetailsAsync).mockResolvedValueOnce({
      details: [{ name: 'ls', text: 'ls -la', startIndex: 0 }],
      hasError: true,
    });
    expect(await isStrictlyApproved(createRequest('ls', ['-la']), ['ls'])).toBe(
      false,
    );
  });

  it('rejects a null asynchronous parser result', async () => {
    vi.mocked(shellUtils.parseCommandDetailsAsync).mockResolvedValueOnce(null);
    expect(await isStrictlyApproved(createRequest('ls', ['-la']), ['ls'])).toBe(
      false,
    );
  });

  it('rejects an aborted asynchronous parse', async () => {
    const abortError = new Error('The operation was aborted');
    abortError.name = 'AbortError';
    vi.mocked(shellUtils.parseCommandDetailsAsync).mockRejectedValueOnce(
      abortError,
    );
    expect(await isStrictlyApproved(createRequest('ls', ['-la']), ['ls'])).toBe(
      false,
    );
  });

  it('rejects a parser initialization exception', async () => {
    vi.mocked(shellUtils.initializeShellParsers).mockRejectedValueOnce(
      new Error('init failure'),
    );
    expect(await isStrictlyApproved(createRequest('ls', ['-la']), ['ls'])).toBe(
      false,
    );
  });

  it('rejects an asynchronous split that returns no commands', async () => {
    vi.mocked(shellUtils.splitCommandsAsync).mockResolvedValueOnce([]);
    expect(
      await isStrictlyApproved(createRequest('ls', ['-la']), ['cat']),
    ).toBe(false);
  });

  it('rejects a partial split that omits a trailing command', async () => {
    vi.mocked(shellUtils.splitCommandsAsync).mockResolvedValueOnce(['ls -la']);
    expect(
      await isStrictlyApproved(createRequest('bash', ['-c', 'ls -la && pwd']), [
        'cat',
      ]),
    ).toBe(false);
  });

  it('rejects an empty hasError:false parser result for non-empty input', async () => {
    vi.mocked(shellUtils.parseCommandDetailsAsync).mockResolvedValueOnce({
      details: [],
      hasError: false,
    });
    expect(await isStrictlyApproved(createRequest('ls', ['-la']), ['ls'])).toBe(
      false,
    );
  });

  it('rejects a hasError:false parse whose details omit a root', async () => {
    // Real getCommandRootsAsync still derives both roots for this input, so
    // the roots/details length check detects the divergence. Parser-internal
    // truncation that affects every derivation equally is covered by the
    // parser-level isComplete evidence (#326).
    vi.mocked(shellUtils.parseCommandDetailsAsync).mockResolvedValueOnce({
      details: [{ name: 'ls', text: 'ls -la', startIndex: 0 }],
      hasError: false,
      isComplete: true,
    });
    expect(
      await isStrictlyApproved(createRequest('bash', ['-c', 'ls -la && pwd']), [
        'cat',
      ]),
    ).toBe(false);
  });

  it('rejects a hasError:false parse that reports itself incomplete (#326)', async () => {
    // Details and the real roots derivation agree on this single command,
    // so only the parser-level completeness evidence can reject it.
    vi.mocked(shellUtils.parseCommandDetailsAsync).mockResolvedValueOnce({
      details: [{ name: 'ls', text: 'ls -la', startIndex: 0 }],
      hasError: false,
      isComplete: false,
    });
    expect(await isStrictlyApproved(createRequest('ls', ['-la']), ['ls'])).toBe(
      false,
    );
  });
});
