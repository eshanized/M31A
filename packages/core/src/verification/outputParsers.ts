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
  const lines = text.split('\n');
  const parenRe = /^([^\s:(][^:(]*)\((\d+),(\d+)\): error (TS\d+): (.+)$/;
  const colonRe = /^([^\s:][^:]*):(\d+):(\d+) - error (TS\d+): (.+)$/;
  for (const rawLine of lines) {
    if (failures.length >= MAX_FAILURES) break;
    const line = rawLine.trimEnd();
    const m = parenRe.exec(line) ?? colonRe.exec(line);
    if (!m) continue;
    failures.push(
      makeFailure('tsc', {
        file: m[1],
        line: parsePositiveInt(m[2]),
        column: parsePositiveInt(m[3]),
        message: `${m[4]}: ${m[5]}`,
      }),
    );
  }
  return failures;
}

function parseVitestOutput(text: string): VerificationFailureRecord[] {
  const failures: VerificationFailureRecord[] = [];
  // Matches Vitest failure headers like: `FAIL  src/foo.test.ts > suite > case`
  // and location lines `\u276F src/foo.test.ts:12:5`.
  const lines = text.split('\n');
  const locations = new Map<string, { line: number; col?: number }>();
  const locRe = /^[\u276F>]\s+([^\s:]+):(\d+):(\d+)$/;
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    const lm = locRe.exec(trimmed);
    if (!lm) continue;
    const file = lm[1].replace(/\\/g, '/');
    if (!locations.has(file)) {
      const line = parsePositiveInt(lm[2]);
      if (line !== undefined) {
        locations.set(file, { line, col: parsePositiveInt(lm[3]) });
      }
    }
  }

  for (let i = 0; i < lines.length && failures.length < MAX_FAILURES; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed.startsWith('FAIL ')) continue;
    const rest = trimmed.slice(5).trimStart();
    if (!rest) continue;
    const sepIdx = rest.indexOf(' > ');
    const file = (sepIdx === -1 ? rest.split(/\s+/)[0] : rest.slice(0, sepIdx))
      .trim()
      .replace(/\\/g, '/');
    if (!file) continue;
    const testName = sepIdx === -1 ? undefined : rest.slice(sepIdx + 3).trim();

    let errLine: string | undefined;
    for (let j = i + 1; j < Math.min(lines.length, i + 12); j++) {
      const sub = lines[j].trim();
      if (!sub) continue;
      if (sub.startsWith('FAIL ')) break;
      if (sub.startsWith('AssertionError') || /^[A-Za-z]*Error:/.test(sub)) {
        errLine = sub;
        break;
      }
    }
    const loc = locations.get(file);
    failures.push(
      makeFailure('vitest', {
        file,
        line: loc?.line,
        column: loc?.col,
        testName,
        message:
          errLine ??
          (testName ? `Test failed: ${testName}` : `Test file failed: ${file}`),
      }),
    );
  }
  return failures;
}

function parseJestStackLocation(line: string): {
  file: string;
  line: number;
  column?: number;
} | null {
  const atIdx = line.indexOf('at ');
  if (atIdx === -1) return null;
  const openIdx = line.indexOf('(', atIdx + 3);
  const closeIdx = openIdx === -1 ? -1 : line.indexOf(')', openIdx + 1);
  const candidate =
    openIdx !== -1 && closeIdx > openIdx
      ? line.slice(openIdx + 1, closeIdx)
      : line
          .slice(atIdx + 3)
          .trim()
          .split(/\s+/)[0];
  if (!candidate || candidate.includes('node_modules')) return null;
  const lastColon = candidate.lastIndexOf(':');
  if (lastColon <= 0) return null;
  const prevColon = candidate.lastIndexOf(':', lastColon - 1);
  if (prevColon <= 0) return null;
  const file = candidate.slice(0, prevColon);
  const lineNum = parsePositiveInt(candidate.slice(prevColon + 1, lastColon));
  const colNum = parsePositiveInt(candidate.slice(lastColon + 1));
  if (!file || lineNum === undefined) return null;
  return { file, line: lineNum, column: colNum };
}

function parseJestOutput(text: string): VerificationFailureRecord[] {
  const failures: VerificationFailureRecord[] = [];
  const lines = text.split('\n');
  let currentFile: string | undefined;

  for (let i = 0; i < lines.length && failures.length < MAX_FAILURES; i++) {
    const trimmed = lines[i].trim();
    if (trimmed.startsWith('FAIL ')) {
      const candidate = trimmed.slice(5).trim();
      if (/^\S+\.(?:test|spec)\.[cm]?[jt]sx?$/.test(candidate)) {
        currentFile = candidate;
      }
      continue;
    }
    if (trimmed.startsWith('\u25CF ')) {
      const testName = trimmed.slice(2).trim();
      if (!testName) continue;
      let message = `Test failed: ${testName}`;
      let file = currentFile;
      let lineNum: number | undefined;
      let colNum: number | undefined;
      const excerptLines: string[] = [];
      for (let j = i + 1; j < Math.min(lines.length, i + 18); j++) {
        const sub = lines[j].trim();
        if (
          sub.startsWith('\u25CF ') ||
          sub.startsWith('FAIL ') ||
          sub.startsWith('PASS ') ||
          sub.startsWith('Test Suites: ')
        ) {
          break;
        }
        if (sub && excerptLines.length < 6) {
          excerptLines.push(sub);
        }
        if (
          message.startsWith('Test failed:') &&
          /^(?:Error|TypeError|ReferenceError|expect\(|Expected|Received)/.test(
            sub,
          )
        ) {
          message = sub;
        }
        if (!lineNum) {
          const loc = parseJestStackLocation(sub);
          if (loc) {
            file = loc.file;
            lineNum = loc.line;
            colNum = loc.column;
          }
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
  const lines = text.split('\n');
  for (const rawLine of lines) {
    if (failures.length >= MAX_FAILURES) break;
    const line = rawLine.trimEnd();
    if (!line.startsWith('FAILED ')) continue;
    const rest = line.slice(7).trimStart();
    if (!rest) continue;
    const dashIdx = rest.indexOf(' - ');
    const target = (dashIdx === -1 ? rest : rest.slice(0, dashIdx)).trim();
    const messagePart =
      dashIdx === -1 ? undefined : rest.slice(dashIdx + 3).trim();
    const sepIdx = target.indexOf('::');
    const file = sepIdx === -1 ? target : target.slice(0, sepIdx);
    const testName = sepIdx === -1 ? undefined : target.slice(sepIdx + 2);
    if (!file) continue;

    // Try finding matching traceback line `file:line:` for this file only (never fabricate).
    const prefix = `${file}:`;
    let lineNum: number | undefined;
    for (const candidate of lines) {
      if (candidate.startsWith(prefix)) {
        const afterPrefix = candidate.slice(prefix.length);
        const nextColon = afterPrefix.indexOf(':');
        if (nextColon > 0) {
          const maybeLine = parsePositiveInt(afterPrefix.slice(0, nextColon));
          if (maybeLine !== undefined) {
            lineNum = maybeLine;
            break;
          }
        }
      }
    }

    failures.push(
      makeFailure('pytest', {
        file,
        line: lineNum,
        testName,
        message: messagePart || `Test failed: ${testName ?? file}`,
      }),
    );
  }
  return failures;
}

function parseGoTestOutput(text: string): VerificationFailureRecord[] {
  const failures: VerificationFailureRecord[] = [];
  const lines = text.split('\n');
  const failRe = /^---\s+FAIL:\s+(\S+)\s+\([^)]+\)/;
  for (let i = 0; i < lines.length && failures.length < MAX_FAILURES; i++) {
    const m = failRe.exec(lines[i]);
    if (!m) continue;
    const testName = m[1];
    let file: string | undefined;
    let lineNum: number | undefined;
    let message = `Test failed: ${testName}`;
    // Look backwards/forwards up to 8 lines for `foo_test.go:42: msg`.
    for (let j = Math.max(0, i - 6); j < Math.min(lines.length, i + 4); j++) {
      const sub = lines[j].trim();
      const colon1 = sub.indexOf(':');
      if (colon1 <= 0) continue;
      const candFile = sub.slice(0, colon1);
      if (!candFile.endsWith('.go') || /\s/.test(candFile)) continue;
      const colon2 = sub.indexOf(':', colon1 + 1);
      if (colon2 <= colon1 + 1) continue;
      const candLine = parsePositiveInt(sub.slice(colon1 + 1, colon2));
      if (candLine === undefined) continue;
      file = candFile;
      lineNum = candLine;
      const msg = sub.slice(colon2 + 1).trim();
      if (msg) message = msg;
      break;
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
  const lines = text.split('\n');
  // Find the final `failures:` summary list before `test result:` (linear scan).
  let summaryStart = -1;
  let summaryEnd = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed === 'failures:') {
      summaryStart = i + 1;
      summaryEnd = lines.length;
    } else if (summaryStart !== -1 && trimmed.startsWith('test result:')) {
      summaryEnd = i;
      break;
    }
  }
  if (summaryStart === -1) return failures;

  for (
    let i = summaryStart;
    i < summaryEnd && failures.length < MAX_FAILURES;
    i++
  ) {
    const testName = lines[i].trim();
    if (!testName || testName.startsWith('----')) continue;

    let file: string | undefined;
    let lineNum: number | undefined;
    let colNum: number | undefined;
    let message = `Test failed: ${testName}`;
    const stdoutMarker = `---- ${testName} stdout ----`;
    const markerIdx = text.indexOf(stdoutMarker);
    if (markerIdx !== -1) {
      const window = text.slice(
        markerIdx + stdoutMarker.length,
        markerIdx + stdoutMarker.length + 600,
      );
      const panicIdx = window.indexOf('panicked at ');
      if (panicIdx !== -1) {
        const panicLines = window.slice(panicIdx + 12).split('\n');
        const locLine = panicLines[0]?.trim() ?? '';
        const trimmedLoc =
          locLine.startsWith("'") && locLine.indexOf("'", 1) !== -1
            ? locLine.slice(locLine.indexOf("'", 1) + 1).replace(/^[, ]+/, '')
            : locLine;
        const locMatch = /^([^\s:]+):(\d+):(\d+)/.exec(trimmedLoc);
        if (locMatch) {
          file = locMatch[1];
          lineNum = parsePositiveInt(locMatch[2]);
          colNum = parsePositiveInt(locMatch[3]);
          const inlineMsg = trimmedLoc
            .slice(locMatch[0].length)
            .replace(/^:\s*/, '')
            .trim();
          const nextMsg = panicLines[1]?.trim() ?? '';
          message = inlineMsg || nextMsg || message;
        }
      }
    }

    failures.push(
      makeFailure('cargo-test', {
        file,
        line: lineNum,
        column: colNum,
        testName,
        message,
      }),
    );
  }
  return failures;
}

function parseEslintOutput(text: string): VerificationFailureRecord[] {
  const failures: VerificationFailureRecord[] = [];
  const lines = text.split('\n');
  let currentFile: string | undefined;
  const diagRe = /^(\d+):(\d+)\s+error\s+(\S.*)$/;
  for (const rawLine of lines) {
    if (failures.length >= MAX_FAILURES) break;
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const diagMatch = diagRe.exec(trimmed);
    if (diagMatch && currentFile) {
      const rest = diagMatch[3].trim();
      const ruleSepIdx = rest.lastIndexOf('  ');
      const message =
        ruleSepIdx !== -1 && !/\s/.test(rest.slice(ruleSepIdx + 2).trim())
          ? `${rest.slice(0, ruleSepIdx).trim()} (${rest.slice(ruleSepIdx + 2).trim()})`
          : rest;
      failures.push(
        makeFailure('eslint', {
          file: currentFile,
          line: parsePositiveInt(diagMatch[1]),
          column: parsePositiveInt(diagMatch[2]),
          message,
        }),
      );
      continue;
    }
    if (
      !rawLine.startsWith(' ') &&
      !rawLine.startsWith('\t') &&
      /\.[cm]?[jt]sx?$/.test(trimmed) &&
      !trimmed.includes('  error  ')
    ) {
      currentFile = trimmed;
    }
  }
  return failures;
}

function parseRuffOutput(text: string): VerificationFailureRecord[] {
  const failures: VerificationFailureRecord[] = [];
  const lines = text.split('\n');
  const re = /^([^\s:]+\.py):(\d+):(\d+): ([A-Z]\d+) (.+)$/;
  for (const rawLine of lines) {
    if (failures.length >= MAX_FAILURES) break;
    const m = re.exec(rawLine.trimEnd());
    if (!m) continue;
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
  const lines = text.split('\n');
  for (const rawLine of lines) {
    if (failures.length >= MAX_FAILURES) break;
    const line = rawLine.trimEnd();
    const errIdx = line.search(/: (?:error|fatal error)(?::| )/i);
    if (errIdx <= 0) continue;
    const head = line.slice(0, errIdx);
    const msg = line
      .slice(errIdx + 2)
      .replace(/^(?:error|fatal error):?\s*/i, '')
      .trim();
    if (!msg) continue;
    const locMatch = /^([^\s:][^:]*):(\d+)(?::(\d+))?$/.exec(head);
    if (!locMatch) continue;
    const file = locMatch[1];
    if (!/\.[a-zA-Z0-9]+$/.test(file)) continue;
    failures.push(
      makeFailure('generic', {
        file,
        line: parsePositiveInt(locMatch[2]),
        column: parsePositiveInt(locMatch[3]),
        message: msg,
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
  if (text.includes('Test Suites:') || /^\s*\u25CF /m.test(text)) {
    return 'jest';
  }
  if (
    text.includes('short test summary info') ||
    (text.includes('===') && text.includes('pytest')) ||
    /^FAILED \S+::/m.test(text)
  ) {
    return 'pytest';
  }
  if (/^--- FAIL: \S+ \(/m.test(text)) return 'go-test';
  if (/test result: (?:ok|FAILED)\./.test(text)) return 'cargo-test';
  if (/^\s+\d+:\d+\s+error /m.test(text)) return 'eslint';
  if (/^[^\s:]+\.py:\d+:\d+: [A-Z]\d+ /m.test(text)) return 'ruff';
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
