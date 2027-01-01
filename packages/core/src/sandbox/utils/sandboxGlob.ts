import { createRequire } from 'node:module';
import path from 'node:path';
import picomatch from 'picomatch';
import type {
  FileSystemGlobEntry,
  FileSystemGlobOptions,
} from '../../services/fileSystemService.js';
import { isTrustedSystemPath, resolveToRealPath } from '../../utils/paths.js';
import { resolveExecutable } from '../../utils/shell-utils.js';

export const DEFAULT_MAX_GLOB_RESULTS = 1000;
export const DEFAULT_MAX_SANDBOX_GLOB_ENTRIES = 10_000;
export const DEFAULT_MAX_SANDBOX_GLOB_DEPTH = 64;
export const DEFAULT_MAX_SANDBOX_GLOB_OUTPUT_BYTES = 8 * 1024 * 1024;
export const DEFAULT_MAX_SANDBOX_GLOB_INPUT_BYTES = 1024 * 1024;
export const DEFAULT_SANDBOX_GLOB_TIMEOUT_MS = 30_000;
export const MAX_SANDBOX_GLOB_TIMEOUT_MS = 120_000;

export function resolveSandboxGlobTimeoutMs(timeoutMs?: number): number {
  if (
    typeof timeoutMs !== 'number' ||
    !Number.isFinite(timeoutMs) ||
    timeoutMs <= 0
  ) {
    return DEFAULT_SANDBOX_GLOB_TIMEOUT_MS;
  }
  return Math.min(Math.floor(timeoutMs), MAX_SANDBOX_GLOB_TIMEOUT_MS);
}

export interface CompiledRegex {
  source: string;
  flags: string;
}

export interface SandboxGlobPayload {
  cwd: string;
  rawPatterns: string[];
  patternRegexes: CompiledRegex[];
  ignoreRegexes: CompiledRegex[];
  nodir: boolean;
  dot: boolean;
  nocase: boolean;
  follow: boolean;
  absolute: boolean;
  maxEntries: number;
  maxDepth: number;
  timeoutMs: number;
  allowedRoots: string[];
}

export interface SandboxGlobResult {
  entries: FileSystemGlobEntry[];
  truncated: boolean;
}

const requireFromHere = createRequire(import.meta.url);

/**
 * Returns a Node.js executable path suitable for running self-contained
 * read-only sandbox discovery helpers (`__glob`, `__stat`, `__lstat`,
 * `__readdir`). Inside a Node Single Executable Application (SEA), where
 * `process.execPath` is the bundled CLI binary rather than a standalone Node
 * runtime, falls back to a trusted system `node` binary on PATH.
 */
export function getSandboxNodeExecutable(): string | undefined {
  let isSea = false;
  try {
    const sea: unknown = requireFromHere('node:sea');
    if (
      sea &&
      typeof sea === 'object' &&
      'isSea' in sea &&
      typeof sea.isSea === 'function' &&
      sea.isSea() === true
    ) {
      isSea = true;
    }
  } catch {
    // Older/minimal environments without node:sea are standard Node processes.
  }
  if (!isSea) {
    return process.execPath || undefined;
  }
  const systemNode = resolveExecutable('node');
  if (!systemNode) {
    return undefined;
  }
  try {
    const realPath = resolveToRealPath(systemNode);
    return isTrustedSystemPath(realPath) ? realPath : undefined;
  } catch {
    return undefined;
  }
}

function toPosixPattern(pattern: string): string {
  let normalized = pattern.replace(/\\/g, '/');
  while (normalized.startsWith('./')) {
    normalized = normalized.slice(2);
  }
  return normalized;
}

function compilePatternRegex(
  pattern: string,
  dot: boolean,
  nocase: boolean,
  cwd: string,
): CompiledRegex {
  const normalized = toPosixPattern(pattern);
  const normalizedCwd = cwd.replace(/\\/g, '/').replace(/\/+$/, '');
  const relative =
    normalizedCwd && normalized.startsWith(`${normalizedCwd}/`)
      ? normalized.slice(normalizedCwd.length + 1)
      : normalized;

  const re = picomatch.makeRe(relative, {
    dot,
    nocase,
    noglobstar: false,
  });
  return { source: re.source, flags: re.flags };
}

export function buildSandboxGlobPayload(
  patterns: string | string[],
  options: FileSystemGlobOptions,
  allowedRoots: string[],
): SandboxGlobPayload {
  const rawList = (Array.isArray(patterns) ? patterns : [patterns]).map((p) =>
    String(p),
  );
  const dot = options.dot ?? true;
  const nocase = options.nocase ?? false;
  const maxEntries = Math.max(
    1,
    Math.min(
      options.maxEntries ?? DEFAULT_MAX_SANDBOX_GLOB_ENTRIES,
      DEFAULT_MAX_SANDBOX_GLOB_ENTRIES,
    ),
  );
  const maxDepth = Math.max(
    1,
    Math.min(
      options.maxDepth ?? DEFAULT_MAX_SANDBOX_GLOB_DEPTH,
      DEFAULT_MAX_SANDBOX_GLOB_DEPTH,
    ),
  );

  const patternRegexes = rawList.map((p) =>
    compilePatternRegex(p, dot, nocase, options.cwd),
  );
  const ignoreList = options.ignore ?? [];
  const ignoreRegexes = ignoreList.map((p) =>
    compilePatternRegex(p, true, nocase, options.cwd),
  );

  return {
    cwd: path.resolve(options.cwd),
    rawPatterns: rawList.map(toPosixPattern),
    patternRegexes,
    ignoreRegexes,
    nodir: options.nodir ?? true,
    dot,
    nocase,
    follow: options.follow ?? false,
    absolute: options.absolute ?? true,
    maxEntries,
    maxDepth,
    timeoutMs: resolveSandboxGlobTimeoutMs(options.timeoutMs),
    allowedRoots: allowedRoots.map((r) => path.resolve(r)),
  };
}

/**
 * Shared read-only traversal logic executed inside the sandbox or ACP client
 * terminal. Uses only built-in `node:fs` and `node:path` — no external tools
 * (`find`, `rg`, shell), no writes, no network, no dynamic code evaluation.
 */
const DISCOVERY_CORE_JS = `
const fs = require('node:fs');
const path = require('node:path');

function isWithin(root, candidate) {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function runDiscovery(req) {
  const realCwd = fs.realpathSync(req.cwd);
  const realRoots = [];
  for (const r of (req.allowedRoots || [req.cwd])) {
    try {
      realRoots.push(fs.realpathSync(r));
    } catch {
      // Ignore unreachable roots
    }
  }
  const effectiveRoots = realRoots.length > 0 ? realRoots : [realCwd];
  const isPermitted = (candidateReal) =>
    isWithin(realCwd, candidateReal) &&
    effectiveRoots.some((root) => isWithin(root, candidateReal));

  if (!effectiveRoots.some((root) => isWithin(root, realCwd))) {
    throw new Error('Search directory resolves outside permitted roots.');
  }

  const patternMatchers = (req.patternRegexes || []).map(
    (spec) => new RegExp(spec.source, spec.flags),
  );
  const ignoreMatchers = (req.ignoreRegexes || []).map(
    (spec) => new RegExp(spec.source, spec.flags),
  );
  const maxEntries = Math.max(1, Number(req.maxEntries) || 10000);
  const maxDepth = Math.max(1, Number(req.maxDepth) || 64);
  const timeoutMs =
    typeof req.timeoutMs === 'number' &&
    Number.isFinite(req.timeoutMs) &&
    req.timeoutMs > 0
      ? Math.min(Math.floor(req.timeoutMs), 120000)
      : 30000;
  const deadlineMs = Date.now() + timeoutMs;
  const checkDeadline = () => {
    if (Date.now() > deadlineMs) {
      throw new Error('Glob search timed out after ' + timeoutMs + 'ms.');
    }
  };

  const isIgnored = (relPosix, isDir) => {
    for (const re of ignoreMatchers) {
      if (re.test(relPosix) || (isDir && re.test(relPosix + '/'))) {
        return true;
      }
    }
    return false;
  };

  const matchesPattern = (relPosix, isDir) => {
    for (const re of patternMatchers) {
      if (re.test(relPosix) || (isDir && re.test(relPosix + '/'))) {
        return true;
      }
    }
    return false;
  };

  const entries = [];
  const seenCanonical = new Set();
  const visitedDirs = new Set();
  let truncated = false;

  const pushEntry = (canonicalPath, isDir, mtimeMs) => {
    if (req.nodir && isDir) return;
    if (seenCanonical.has(canonicalPath)) return;
    if (entries.length >= maxEntries) {
      truncated = true;
      return;
    }
    seenCanonical.add(canonicalPath);
    entries.push({
      fullPath: canonicalPath,
      mtimeMs: typeof mtimeMs === 'number' ? mtimeMs : undefined,
    });
  };

  // Check literal patterns directly so filenames with glob metacharacters
  // like file[1].txt or src/app/[test]/(group)/page.tsx match reliably.
  for (const rawPattern of (req.rawPatterns || [])) {
    if (!rawPattern || path.isAbsolute(rawPattern)) continue;
    const candidatePath = path.resolve(realCwd, rawPattern);
    if (!isWithin(realCwd, candidatePath)) continue;
    try {
      const lstat = fs.lstatSync(candidatePath);
      const realTarget = fs.realpathSync(candidatePath);
      if (!isPermitted(realTarget)) continue;
      const targetStat = lstat.isSymbolicLink()
        ? fs.statSync(realTarget)
        : lstat;
      const relPosix = toPosix(path.relative(realCwd, candidatePath));
      if (!isIgnored(relPosix, targetStat.isDirectory())) {
        pushEntry(realTarget, targetStat.isDirectory(), targetStat.mtimeMs);
      }
    } catch {
      // Not a literal existing path; rely on glob matching.
    }
    if (truncated) break;
  }

  const walk = (dirPath, depth) => {
    if (truncated || depth > maxDepth) return;
    checkDeadline();
    let realDir;
    try {
      realDir = fs.realpathSync(dirPath);
    } catch {
      return;
    }
    if (!isPermitted(realDir)) return;
    if (visitedDirs.has(realDir)) return;
    visitedDirs.add(realDir);

    let dirents;
    try {
      dirents = fs.readdirSync(dirPath, { withFileTypes: true });
    } catch {
      return;
    }

    for (const dirent of dirents) {
      if (truncated) return;
      checkDeadline();
      const name = dirent.name;
      if (!req.dot && name.startsWith('.')) continue;

      const fullPath = path.join(dirPath, name);
      const relPosix = toPosix(path.relative(realCwd, fullPath));

      if (dirent.isSymbolicLink()) {
        let realTarget;
        let targetStat;
        try {
          realTarget = fs.realpathSync(fullPath);
          if (!isPermitted(realTarget)) continue;
          targetStat = fs.statSync(realTarget);
        } catch {
          continue;
        }
        const isDir = targetStat.isDirectory();
        if (isIgnored(relPosix, isDir)) continue;
        if (isDir) {
          if (req.follow) {
            if (matchesPattern(relPosix, true)) {
              pushEntry(realTarget, true, targetStat.mtimeMs);
            }
            if (depth < maxDepth) {
              walk(realTarget, depth + 1);
            }
          }
        } else if (matchesPattern(relPosix, false)) {
          pushEntry(realTarget, false, targetStat.mtimeMs);
        }
        continue;
      }

      if (dirent.isDirectory()) {
        if (isIgnored(relPosix, true)) continue;
        if (!req.nodir && matchesPattern(relPosix, true)) {
          try {
            const st = fs.statSync(fullPath);
            pushEntry(path.join(realDir, name), true, st.mtimeMs);
          } catch {
            // Skip inaccessible entry
          }
        }
        if (depth < maxDepth) {
          walk(fullPath, depth + 1);
        }
        continue;
      }

      if (dirent.isFile()) {
        if (isIgnored(relPosix, false)) continue;
        if (matchesPattern(relPosix, false)) {
          try {
            const st = fs.statSync(fullPath);
            const canonical = path.join(realDir, name);
            if (isPermitted(canonical)) {
              pushEntry(canonical, false, st.mtimeMs);
            }
          } catch {
            // Skip inaccessible entry
          }
        }
      }
    }
  };

  if (!truncated) {
    walk(realCwd, 0);
  }

  return { entries, truncated };
}
`;

export const SANDBOX_GLOB_SCRIPT = `
'use strict';
${DISCOVERY_CORE_JS}
const chunks = [];
let total = 0;
const MAX_INPUT = ${DEFAULT_MAX_SANDBOX_GLOB_INPUT_BYTES};
process.stdin.on('data', (chunk) => {
  total += chunk.length;
  if (total > MAX_INPUT) {
    process.stderr.write('Glob payload exceeds maximum allowed size.\\n');
    process.exit(1);
  }
  chunks.push(chunk);
});
process.stdin.on('end', () => {
  try {
    const req = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const result = runDiscovery(req);
    process.stdout.write(JSON.stringify(result));
  } catch (err) {
    process.stderr.write((err && err.message ? err.message : String(err)) + '\\n');
    process.exit(1);
  }
});
`;

export const ACP_TERMINAL_GLOB_SCRIPT = `
'use strict';
${DISCOVERY_CORE_JS}
try {
  const b64 = process.argv[1] || '';
  if (!b64 || b64.length > ${DEFAULT_MAX_SANDBOX_GLOB_INPUT_BYTES * 2}) {
    throw new Error('Invalid glob payload argument.');
  }
  const req = JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
  const result = runDiscovery(req);
  process.stdout.write(JSON.stringify(result));
} catch (err) {
  process.stderr.write((err && err.message ? err.message : String(err)) + '\\n');
  process.exit(1);
}
`;

export const SANDBOX_STAT_SCRIPT = `
'use strict';
const fs = require('node:fs');
const target = process.argv[1];
const useLstat = process.argv[2] === 'lstat';
if (!target) {
  process.stderr.write('Missing target path.\\n');
  process.exit(1);
}
try {
  const st = useLstat ? fs.lstatSync(target) : fs.statSync(target);
  process.stdout.write(JSON.stringify({
    exists: true,
    size: st.size,
    isFile: st.isFile(),
    isDirectory: st.isDirectory(),
    isSymbolicLink: st.isSymbolicLink(),
    mtimeMs: st.mtimeMs,
    dev: st.dev,
    ino: st.ino,
  }));
} catch (err) {
  const code = err && typeof err.code === 'string' ? err.code : undefined;
  if (code === 'ENOENT' || code === 'ENOTDIR') {
    process.stdout.write(JSON.stringify({ exists: false, code }));
    process.exit(0);
  }
  process.stderr.write((err && err.message ? err.message : String(err)) + '\\n');
  process.exit(1);
}
`;

export const SANDBOX_READDIR_SCRIPT = `
'use strict';
const fs = require('node:fs');
const target = process.argv[1];
if (!target) {
  process.stderr.write('Missing target path.\\n');
  process.exit(1);
}
try {
  const entries = fs.readdirSync(target);
  process.stdout.write(JSON.stringify({ exists: true, entries }));
} catch (err) {
  const code = err && typeof err.code === 'string' ? err.code : undefined;
  if (code === 'ENOENT' || code === 'ENOTDIR') {
    process.stdout.write(JSON.stringify({ exists: false, code }));
    process.exit(0);
  }
  process.stderr.write((err && err.message ? err.message : String(err)) + '\\n');
  process.exit(1);
}
`;

export function parseSandboxGlobOutput(stdout: string): SandboxGlobResult {
  const trimmed = stdout.trim();
  if (!trimmed) {
    return { entries: [], truncated: false };
  }
  const parsed: unknown = JSON.parse(trimmed);
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !('entries' in parsed) ||
    !Array.isArray(parsed.entries)
  ) {
    throw new Error('Invalid glob discovery output format.');
  }
  const rawEntries: unknown[] = parsed.entries;
  const entries: FileSystemGlobEntry[] = [];
  for (const item of rawEntries) {
    if (
      item &&
      typeof item === 'object' &&
      'fullPath' in item &&
      typeof item.fullPath === 'string'
    ) {
      const mtimeMs = 'mtimeMs' in item ? item.mtimeMs : undefined;
      entries.push({
        fullPath: item.fullPath,
        ...(typeof mtimeMs === 'number' && Number.isFinite(mtimeMs)
          ? { mtimeMs }
          : {}),
      });
    }
  }
  const truncated = 'truncated' in parsed ? Boolean(parsed.truncated) : false;
  return { entries, truncated };
}
