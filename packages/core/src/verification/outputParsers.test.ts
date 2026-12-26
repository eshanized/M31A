/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { describe, expect, it } from 'vitest';
import {
  computeFailureFingerprint,
  parseVerificationOutput,
} from './outputParsers.js';

describe('parseVerificationOutput', () => {
  it('parses Vitest failures with file, line, test name, and fingerprint', () => {
    const raw = `
\x1b[31mFAIL\x1b[39m  src/math.test.ts > math > adds numbers
AssertionError: expected 5 to be 4
 ❯ src/math.test.ts:12:5
 Test Files  1 failed (1)
`;
    const result = parseVerificationOutput(raw, 1, 'vitest');
    expect(result.passed).toBe(false);
    expect(result.parsed).toBe(true);
    expect(result.failureCount).toBe(1);
    expect(result.failures[0]).toMatchObject({
      framework: 'vitest',
      file: 'src/math.test.ts',
      line: 12,
      column: 5,
      testName: 'math > adds numbers',
    });
    expect(result.failures[0].fingerprint).toMatch(/^[a-f0-9]{16}$/);
    expect(result.primaryFingerprint).toBe(result.failures[0].fingerprint);
  });

  it('parses Jest failures with stack location', () => {
    const raw = `
FAIL src/app.test.ts
  ● App renders header
    expect(received).toBe(expected)
      at Object.<anonymous> (src/app.test.ts:44:12)
Test Suites: 1 failed, 1 total
`;
    const result = parseVerificationOutput(raw, 1, 'jest');
    expect(result.passed).toBe(false);
    expect(result.parsed).toBe(true);
    expect(result.failures[0]).toMatchObject({
      framework: 'jest',
      file: 'src/app.test.ts',
      line: 44,
      column: 12,
      testName: 'App renders header',
    });
  });

  it('parses pytest failures without fabricating missing lines', () => {
    const raw = `
=== short test summary info ===
FAILED tests/test_calc.py::test_div - ZeroDivisionError: division by zero
`;
    const result = parseVerificationOutput(raw, 1, 'pytest');
    expect(result.passed).toBe(false);
    expect(result.parsed).toBe(true);
    expect(result.failures[0]).toMatchObject({
      framework: 'pytest',
      file: 'tests/test_calc.py',
      testName: 'test_div',
      message: 'ZeroDivisionError: division by zero',
    });
    expect(result.failures[0].line).toBeUndefined();
  });

  it('parses Go test failures', () => {
    const raw = `
    calc_test.go:19: got 3, want 4
--- FAIL: TestAdd (0.00s)
FAIL
`;
    const result = parseVerificationOutput(raw, 1, 'go-test');
    expect(result.passed).toBe(false);
    expect(result.parsed).toBe(true);
    expect(result.failures[0]).toMatchObject({
      framework: 'go-test',
      file: 'calc_test.go',
      line: 19,
      testName: 'TestAdd',
      message: 'got 3, want 4',
    });
  });

  it('parses Cargo test failures', () => {
    const raw = `
---- math::tests::adds stdout ----
thread 'math::tests::adds' panicked at src/lib.rs:14:9:
assertion failed: 2 + 2 == 5

failures:
    math::tests::adds

test result: FAILED. 0 passed; 1 failed; 0 ignored
`;
    const result = parseVerificationOutput(raw, 101, 'cargo-test');
    expect(result.passed).toBe(false);
    expect(result.parsed).toBe(true);
    expect(result.failures[0]).toMatchObject({
      framework: 'cargo-test',
      file: 'src/lib.rs',
      line: 14,
      column: 9,
      testName: 'math::tests::adds',
    });
  });

  it('parses tsc, ESLint, Ruff, and generic compiler diagnostics', () => {
    const tsc = parseVerificationOutput(
      `src/index.ts(10,3): error TS2322: Type 'number' is not assignable to type 'string'.`,
      2,
    );
    expect(tsc.framework).toBe('tsc');
    expect(tsc.failures[0]).toMatchObject({
      file: 'src/index.ts',
      line: 10,
      column: 3,
    });

    const eslint = parseVerificationOutput(
      `src/foo.ts\n  7:11  error  'x' is assigned a value but never used  @typescript-eslint/no-unused-vars\n`,
      1,
      'eslint',
    );
    expect(eslint.failures[0]).toMatchObject({
      framework: 'eslint',
      file: 'src/foo.ts',
      line: 7,
      column: 11,
    });

    const ruff = parseVerificationOutput(
      `app/main.py:5:1: F401 'os' imported but unused`,
      1,
      'ruff',
    );
    expect(ruff.failures[0]).toMatchObject({
      framework: 'ruff',
      file: 'app/main.py',
      line: 5,
      column: 1,
    });

    const generic = parseVerificationOutput(
      `src/native.c:42:8: error: expected ';' before 'return'`,
      1,
    );
    expect(generic.framework).toBe('generic');
    expect(generic.failures[0]).toMatchObject({
      file: 'src/native.c',
      line: 42,
      column: 8,
    });
  });

  it('never treats unparsed output or null exitCode as success', () => {
    const unknownExit = parseVerificationOutput('All tests passed!', null);
    expect(unknownExit.passed).toBe(false);
    expect(unknownExit.parsed).toBe(false);

    const nonZeroUnparsed = parseVerificationOutput('Segmentation fault', 139);
    expect(nonZeroUnparsed.passed).toBe(false);
    expect(nonZeroUnparsed.parsed).toBe(false);
    expect(nonZeroUnparsed.summary).toContain('unparsed output');
    expect(nonZeroUnparsed.primaryFingerprint).toMatch(/^[a-f0-9]{16}$/);
  });

  it('redacts secrets and bounds summaries', () => {
    const secret = 'sk-proj-superSecretToken1234567890abcdef';
    const raw = `FAILED tests/test_auth.py::test_login - Error: Bearer ${secret}\n${'x'.repeat(2000)}`;
    const result = parseVerificationOutput(raw, 1, 'pytest');
    expect(result.summary.length).toBeLessThanOrEqual(900);
    expect(result.summary).not.toContain(secret);
  });

  it('produces stable fingerprints ignoring duration jitter', () => {
    const a = computeFailureFingerprint({
      framework: 'vitest',
      file: 'a.test.ts',
      line: 10,
      message: 'Timed out after 123ms',
    });
    const b = computeFailureFingerprint({
      framework: 'vitest',
      file: 'a.test.ts',
      line: 10,
      message: 'Timed out after 456ms',
    });
    expect(a).toBe(b);
  });
});
