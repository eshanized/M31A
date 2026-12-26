/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as crypto from 'node:crypto';
import { redactSensitiveErrorText } from '../utils/retryPolicy.js';
import { stripAnsiFromBuffer } from '../utils/textUtils.js';
import type {
  VerificationFailureRecord,
  VerificationFramework,
  VerificationParseResult,
} from './types.js';

const MAX_FAILURES = 20;
const MAX_MESSAGE_CHARS = 300;
const MAX_EXCERPT_CHARS = 600;
const MAX_SUMMARY_CHARS = 900;

function stripAnsiText(input: string): string {
  return stripAnsiFromBuffer(Buffer.from(input, 'utf8')).toString('utf8');
}

function boundAndRedact(text: string, maxChars: number): string {
  const redacted = redactSensitiveErrorText(text).replace(/\r\n/g, '\n').trim();
  if (redacted.length <= maxChars) return redacted;
  return `${redacted.slice(0, Math.max(0, maxChars - 3))}...`;
}

function parsePositiveInt(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * Deterministic short hash used to correlate repeated failures across retries
 * (consumed by phase-aware model escalation in #344).
 */
export function computeFailureFingerprint(parts: {
  framework: VerificationFramework;
  file?: string;
  line?: number;
  testName?: string;
  message: string;
}): string {
  const normalizedMsg = parts.message
    .toLowerCase()
    .replace(/\b\d+(?:\.\d+)?\s*(?:ms|s|sec|seconds)\b/g, '<dur>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
  const key = [
    parts.framework,
    parts.file ?? '',
    parts.line !== undefined ? String(parts.line) : '',
    parts.testName ?? '',
    normalizedMsg,
  ].join('|');
  return crypto.createHash('sha256').update(key).digest('hex').slice(0, 16);
}

function makeFailure(
  framework: VerificationFramework,
  raw: {
    file?: string;
    line?: number;
    column?: number;
    testName?: string;
    message: string;
    excerpt?: string;
  },
): VerificationFailureRecord {
  const message = boundAndRedact(raw.message, MAX_MESSAGE_CHARS);
  const excerpt = raw.excerpt
    ? boundAndRedact(raw.excerpt, MAX_EXCERPT_CHARS)
    : undefined;
  const testName = raw.testName ? boundAndRedact(raw.testName, 200) : undefined;
  return {
    framework,
    ...(raw.file ? { file: raw.file.replace(/\\/g, '/') } : {}),
    ...(raw.line !== undefined ? { line: raw.line } : {}),
    ...(raw.column !== undefined ? { column: raw.column } : {}),
    ...(testName ? { testName } : {}),
    message,
    ...(excerpt ? { excerpt } : {}),
    fingerprint: computeFailureFingerprint({
      framework,
      file: raw.file?.replace(/\\/g, '/'),
      line: raw.line,
      testName,
      message,
    }),
  };
}

function parseTscOutput(text: string): VerificationFailureRecord[] {
  const failures: VerificationFailureRecord[] = [];
  // Matches: src/foo.ts(12,5): error TS2322: Type 'string' is not assignable...
  // Or:      src/foo.ts:12:5 - error TS2322: Type ...
  const re =
    /^([^\s:(][^\n:(]*?)(?:\((\d+),(\d+)\)|:(\d+):(\d+))(?::\s*|\s+-\s+)error\s+(TS\d+):\s+(.+)$/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null && failures.length < MAX_FAILURES) {
    failures.push(
      makeFailure('tsc', {
        file: m[1],
        line: parsePositiveInt(m[2] ?? m[4]),
        column: parsePositiveInt(m[3] ?? m[5]),
        message: `${m[6]}: ${m[7]}`,
      }),
    );
  }
  return failures;
}

function parseVitestOutput(text: string): VerificationFailureRecord[] {
  const failures: VerificationFailureRecord[] = [];
  // Matches Vitest failure headers like: `FAIL  src/foo.test.ts > suite > case`
  // or `❯ src/foo.test.ts (2 tests | 1 failed)` and location lines `❯ src/foo.test.ts:12:5`.
  const failHeaderRe = /^\s*FAIL\s+([^\s>]+)(?:\s*>\s*(.+))?$/gm;
  const locRe = /^\s*[❯>]\s+([^\s:]+):(\d+):(\d+)\s*$/gm;
  const locations = new Map<string, { line: number; col?: number }>();
  let lm: RegExpExecArray | null;
  while ((lm = locRe.exec(text)) !== null) {
    const file = lm[1].replace(/\\/g, '/');
    if (!locations.has(file)) {
      const line = parsePositiveInt(lm[2]);
      if (line !== undefined) {
        locations.set(file, { line, col: parsePositiveInt(lm[3]) });
      }
    }
  }

  let m: RegExpExecArray | null;
  while (
    (m = failHeaderRe.exec(text)) !== null &&
    failures.length < MAX_FAILURES
  ) {
    const file = m[1].replace(/\\/g, '/');
    const testName = m[2]?.trim();
    const afterHeader = text.slice(
      m.index + m[0].length,
      m.index + m[0].length + 400,
    );
    const errLine =
      afterHeader.match(/^\s*([A-Za-z]*Error:\s*[^\n]+)/m)?.[1] ??
      afterHeader.match(/^\s*AssertionError[^\n]*/m)?.[0] ??
      (testName ? `Test failed: ${testName}` : `Test file failed: ${file}`);
    const loc = locations.get(file);
    failures.push(
      makeFailure('vitest', {
        file,
        line: loc?.line,
        column: loc?.col,
        testName,
        message: errLine,
      }),
    );
  }
  return failures;
}

function parseJestOutput(text: string): VerificationFailureRecord[] {
  const failures: VerificationFailureRecord[] = [];
  const lines = text.split('\n');
  let currentFile: string | undefined;

  for (let i = 0; i < lines.length && failures.length < MAX_FAILURES; i++) {
    const line = lines[i];
    const failFileMatch = line.match(
      /^\s*FAIL\s+(\S+\.(?:test|spec)\.[cm]?[jt]sx?)\s*$/,
    );
    if (failFileMatch) {
      currentFile = failFileMatch[1];
      continue;
    }
    const testMatch = line.match(/^\s*●\s+(.+)$/);
    if (testMatch) {
      const testName = testMatch[1].trim();
      let message = `Test failed: ${testName}`;
      let file = currentFile;
      let lineNum: number | undefined;
      let colNum: number | undefined;
      const excerptLines: string[] = [];
      for (let j = i + 1; j < Math.min(lines.length, i + 18); j++) {
        const sub = lines[j];
        if (
          /^\s*●\s+/.test(sub) ||
          /^\s*(?:FAIL|PASS|Test Suites:)\s/.test(sub)
        ) {
          break;
        }
        const trimmed = sub.trim();
        if (trimmed && excerptLines.length < 6) {
          excerptLines.push(trimmed);
        }
        if (
          message.startsWith('Test failed:') &&
          /^(?:Error|TypeError|ReferenceError|expect\(|Expected|Received)/.test(
            trimmed,
          )
        ) {
          message = trimmed;
        }
        const stackMatch = sub.match(/at\s+.*?\(?([^\s()]+):(\d+):(\d+)\)?/);
        if (stackMatch && !lineNum && !stackMatch[1].includes('node_modules')) {
          file = stackMatch[1];
          lineNum = parsePositiveInt(stackMatch[2]);
          colNum = parsePositiveInt(stackMatch[3]);
        }
      }
      failures.push(
        makeFailure('jest', {
          file,
          line: lineNum,
          column: colNum,
          testName,
          message,
          excerpt: excerptLines.join('\n'),
        }),
      );
    }
  }
  return failures;
}

function parsePytestOutput(text: string): VerificationFailureRecord[] {
  const failures: VerificationFailureRecord[] = [];
  // Short summary lines: FAILED tests/test_foo.py::test_bar - AssertionError: ...
  const failedRe = /^FAILED\s+([^\s:]+)(?:::(\S+))?(?:\s+-\s+(.+))?$/gm;
  let m: RegExpExecArray | null;
  while ((m = failedRe.exec(text)) !== null && failures.length < MAX_FAILURES) {
    const file = m[1];
    const testName = m[2];
    const message = m[3]?.trim() ?? `Test failed: ${testName ?? file}`;
    // Try finding matching traceback line `file:line:` for this file only (never fabricate).
    const escapedFile = file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const locMatch = text.match(new RegExp(`^${escapedFile}:(\\d+):`, 'm'));
    failures.push(
      makeFailure('pytest', {
        file,
        line: parsePositiveInt(locMatch?.[1]),
        testName,
        message,
      }),
    );
  }
  return failures;
}

function parseGoTestOutput(text: string): VerificationFailureRecord[] {
  const failures: VerificationFailureRecord[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length && failures.length < MAX_FAILURES; i++) {
    const m = lines[i].match(/^---\s+FAIL:\s+(\S+)\s+\([^)]+\)/);
    if (!m) continue;
    const testName = m[1];
    let file: string | undefined;
    let lineNum: number | undefined;
    let message = `Test failed: ${testName}`;
    // Look backwards/forwards up to 8 lines for `foo_test.go:42: msg`.
    for (let j = Math.max(0, i - 6); j < Math.min(lines.length, i + 4); j++) {
      const loc = lines[j].match(/^\s*([^\s:]+\.go):(\d+):\s*(.*)$/);
      if (loc) {
        file = loc[1];
        lineNum = parsePositiveInt(loc[2]);
        if (loc[3]?.trim()) message = loc[3].trim();
        break;
      }
    }
    failures.push(
      makeFailure('go-test', {
        file,
        line: lineNum,
        testName,
        message,
      }),
    );
  }
  return failures;
}

function parseCargoTestOutput(text: string): VerificationFailureRecord[] {
  const failures: VerificationFailureRecord[] = [];
  const summaryMatch = text.match(
    /failures:\s*\n([\s\S]*?)(?:\n\s*test result:|\n*$)/,
  );
  if (summaryMatch) {
    const names = summaryMatch[1]
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('----'));
    for (const testName of names) {
      if (failures.length >= MAX_FAILURES) break;
      const escaped = testName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const panicMatch = text.match(
        new RegExp(
          `---- ${escaped} stdout ----[\\s\\S]{0,600}?panicked at (?:'[^']*'[, ]+)?([^:\\s]+):(\\d+):(\\d+)[:\\s]*([^\\n]*)`,
        ),
      );
      failures.push(
        makeFailure('cargo-test', {
          file: panicMatch?.[1],
          line: parsePositiveInt(panicMatch?.[2]),
          column: parsePositiveInt(panicMatch?.[3]),
          testName,
          message: panicMatch?.[4]?.trim() || `Test failed: ${testName}`,
        }),
      );
    }
  }
  return failures;
}

function parseEslintOutput(text: string): VerificationFailureRecord[] {
  const failures: VerificationFailureRecord[] = [];
  const lines = text.split('\n');
  let currentFile: string | undefined;
  for (const line of lines) {
    if (failures.length >= MAX_FAILURES) break;
    const fileMatch = line.match(/^([^\s].*\.[cm]?[jt]sx?)\s*$/);
    if (fileMatch && !line.includes('  error  ')) {
      currentFile = fileMatch[1].trim();
      continue;
    }
    const diagMatch = line.match(
      /^\s+(\d+):(\d+)\s+error\s+(.+?)(?:\s{2,}(\S+))?\s*$/,
    );
    if (diagMatch && currentFile) {
      failures.push(
        makeFailure('eslint', {
          file: currentFile,
          line: parsePositiveInt(diagMatch[1]),
          column: parsePositiveInt(diagMatch[2]),
          message: diagMatch[4]
            ? `${diagMatch[3].trim()} (${diagMatch[4]})`
            : diagMatch[3].trim(),
        }),
      );
    }
  }
  return failures;
}

function parseRuffOutput(text: string): VerificationFailureRecord[] {
  const failures: VerificationFailureRecord[] = [];
  const re = /^([^\s:]+\.py):(\d+):(\d+):\s+([A-Z]\d+)\s+(.+)$/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null && failures.length < MAX_FAILURES) {
    failures.push(
      makeFailure('ruff', {
        file: m[1],
        line: parsePositiveInt(m[2]),
        column: parsePositiveInt(m[3]),
        message: `${m[4]}: ${m[5].trim()}`,
      }),
    );
  }
  return failures;
}

function parseGenericCompilerOutput(text: string): VerificationFailureRecord[] {
  const failures: VerificationFailureRecord[] = [];
  const re =
    /^([^\s:(][^\n:(]*\.[a-zA-Z0-9]+):(\d+)(?::(\d+))?:\s*(?:error|fatal error|warning(?=\s+\[))[:\s]+(.+)$/gim;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null && failures.length < MAX_FAILURES) {
    failures.push(
      makeFailure('generic', {
        file: m[1],
        line: parsePositiveInt(m[2]),
        column: parsePositiveInt(m[3]),
        message: m[4].trim(),
      }),
    );
  }
  return failures;
}

function detectFramework(
  text: string,
  hint: VerificationFramework | undefined,
): VerificationFramework {
  if (hint && hint !== 'unknown') return hint;
  if (/error TS\d+:/.test(text)) return 'tsc';
  if (/\bRUN\s+v?\d/.test(text) && /\bTest Files\b/.test(text)) return 'vitest';
  if (/\bTest Suites:\b/.test(text) || /^\s*●\s+/m.test(text)) return 'jest';
  if (/={3,}.*pytest|short test summary info|^FAILED\s+\S+::/m.test(text)) {
    return 'pytest';
  }
  if (/^---\s+FAIL:\s+\S+\s+\(/m.test(text)) return 'go-test';
  if (/test result:\s+(?:ok|FAILED)\./.test(text)) return 'cargo-test';
  if (/^\s+\d+:\d+\s+error\s+/m.test(text)) return 'eslint';
  if (/^[^\s:]+\.py:\d+:\d+:\s+[A-Z]\d+\s+/m.test(text)) return 'ruff';
  return 'generic';
}

function buildParserSummary(params: {
  framework: VerificationFramework;
  passed: boolean;
  exitCode: number | null;
  failures: VerificationFailureRecord[];
  cleanText: string;
}): string {
  const { framework, passed, exitCode, failures, cleanText } = params;
  if (passed) {
    const tail = cleanText
      .split('\n')
      .filter((l) => l.trim())
      .slice(-3)
      .join(' | ');
    return boundAndRedact(
      tail
        ? `[${framework}] PASS (exit=0): ${tail}`
        : `[${framework}] PASS (exit=0)`,
      MAX_SUMMARY_CHARS,
    );
  }
  if (failures.length > 0) {
    const lines = failures.slice(0, 8).map((f) => {
      const loc = f.file
        ? `${f.file}${f.line !== undefined ? `:${f.line}` : ''}`
        : '';
      const name = f.testName ? ` [${f.testName}]` : '';
      return `- ${loc ? `${loc} ` : ''}${name} ${f.message}`
        .replace(/\s+/g, ' ')
        .trim();
    });
    const extra =
      failures.length > 8 ? `\n(+${failures.length - 8} more failures)` : '';
    return boundAndRedact(
      `[${framework}] FAIL (exit=${exitCode ?? 'null'}, ${failures.length} parsed):\n${lines.join('\n')}${extra}`,
      MAX_SUMMARY_CHARS,
    );
  }
  const tail = cleanText
    .split('\n')
    .filter((l) => l.trim())
    .slice(-10)
    .join('\n');
  return boundAndRedact(
    `[${framework}] FAIL (exit=${exitCode ?? 'null'}, unparsed output):\n${tail || '(no output)'}`,
    MAX_SUMMARY_CHARS,
  );
}

/**
 * Parses verification command output into bounded, redacted failure records.
 * Never infers success from unparsed text (`passed` requires `exitCode === 0`)
 * and never fabricates file or line locations.
 */
export function parseVerificationOutput(
  rawOutput: string,
  exitCode: number | null,
  frameworkHint?: VerificationFramework,
): VerificationParseResult {
  const cleanText = stripAnsiText(rawOutput);
  const rawTruncated = cleanText.length > 64 * 1024;
  const boundedText = rawTruncated ? cleanText.slice(-64 * 1024) : cleanText;
  const framework = detectFramework(boundedText, frameworkHint);
  const passed = exitCode === 0;

  let failures: VerificationFailureRecord[] = [];
  if (!passed) {
    switch (framework) {
      case 'tsc':
        failures = parseTscOutput(boundedText);
        break;
      case 'vitest':
        failures = parseVitestOutput(boundedText);
        break;
      case 'jest':
        failures = parseJestOutput(boundedText);
        break;
      case 'pytest':
        failures = parsePytestOutput(boundedText);
        break;
      case 'go-test':
        failures = parseGoTestOutput(boundedText);
        break;
      case 'cargo-test':
        failures = parseCargoTestOutput(boundedText);
        break;
      case 'eslint':
        failures = parseEslintOutput(boundedText);
        break;
      case 'ruff':
        failures = parseRuffOutput(boundedText);
        break;
      default:
        failures = parseGenericCompilerOutput(boundedText);
        break;
    }
    if (failures.length === 0 && framework !== 'generic') {
      failures = parseGenericCompilerOutput(boundedText);
    }
  }

  const parsed = passed ? framework !== 'generic' : failures.length > 0;
  const primaryFingerprint = !passed
    ? (failures[0]?.fingerprint ??
      computeFailureFingerprint({
        framework,
        message: `exit:${exitCode ?? 'null'}`,
      }))
    : undefined;

  return {
    framework,
    parsed,
    passed,
    exitCode,
    failureCount: failures.length,
    failures,
    summary: buildParserSummary({
      framework,
      passed,
      exitCode,
      failures,
      cleanText: boundedText,
    }),
    primaryFingerprint,
    rawTruncated,
  };
}
