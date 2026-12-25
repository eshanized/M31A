/**
 * Source of the CodeMode worker thread, spawned with `{ eval: true }`.
 *
 * The worker is kept as an inline source string (plain JavaScript, no
 * TypeScript) rather than a separate entry file so it works unchanged in
 * every runtime shape this package ships in: tsx/vitest from source, the
 * tsc-built `dist/`, the single-file esbuild bundle, and the SEA binary —
 * none of which can resolve a sibling worker file by path reliably.
 *
 * The worker hosts the VM and the helper implementations so that all
 * CPU-bound work (script loops, async continuations, grep regex matching,
 * file reads) lives on a thread the host can forcibly terminate when the
 * deadline expires or the caller aborts. Two things deliberately stay on
 * the host, reached over RPC:
 * - path validation (`Config.validatePathAccess` is stateful host logic
 *   that cannot be replicated worker-side without risking divergence), and
 * - `glob` enumeration (the `glob` package is not imported here; the host
 *   enumerates with a cancellable async iterator).
 *
 * The string must not contain backticks or `${` sequences, and newline
 * escapes intended for the worker source are written `\\n` below.
 */
export const CODEMODE_WORKER_SOURCE = `
import { parentPort, workerData } from 'node:worker_threads';
import * as fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import * as path from 'node:path';
import * as util from 'node:util';
import * as vm from 'node:vm';

const code = workerData.code;
const targetDir = workerData.targetDir;
const timeoutMs = workerData.timeoutMs;
const limits = workerData.limits;
const MAX_FILE_READ_BYTES = limits.maxFileReadBytes;
const MAX_GLOB_RESULTS = limits.maxGlobResults;
const MAX_GREP_MATCHES = limits.maxGrepMatches;
const MAX_OUTPUT_CHARS = limits.maxOutputChars;
const MAX_RESULT_CHARS = limits.maxResultChars;

const logs = [];
let logChars = 0;
let logTruncated = false;

function pushLog(text) {
  if (logTruncated) return;
  if (logChars + text.length > MAX_OUTPUT_CHARS) {
    logs.push('... [log output truncated]');
    logTruncated = true;
    return;
  }
  logs.push(text);
  logChars += text.length;
}

function formatValue(value) {
  return typeof value === 'string'
    ? value
    : util.inspect(value, {
        depth: 4,
        maxArrayLength: 100,
        maxStringLength: MAX_OUTPUT_CHARS,
      });
}

let nextRpcId = 1;
const pendingRpc = new Map();

parentPort.on('message', (msg) => {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'validate-response' || msg.type === 'glob-response') {
    const resolve = pendingRpc.get(msg.id);
    if (resolve) {
      pendingRpc.delete(msg.id);
      resolve(msg);
    }
  }
});

function rpc(type, payload) {
  return new Promise((resolve) => {
    const id = nextRpcId++;
    pendingRpc.set(id, resolve);
    parentPort.postMessage(Object.assign({ type: type, id: id }, payload));
  });
}

async function assertReadPath(relOrAbsPath) {
  const resolved = path.resolve(targetDir, relOrAbsPath);
  const res = await rpc('validate-request', { path: resolved });
  if (res.error) {
    throw new Error(res.error);
  }
  return res.realPath;
}

async function readLineSlice(absPath, startLine, endLine) {
  const start = Math.max(1, startLine ?? 1) - 1;
  const end = endLine ?? Number.POSITIVE_INFINITY;
  const lines = [];
  let collectedChars = 0;
  let partial = '';
  let lineIndex = 0;
  const stream = createReadStream(absPath, {
    encoding: 'utf-8',
    highWaterMark: 64 * 1024,
  });
  for await (const chunk of stream) {
    let data = partial + chunk;
    let nl = data.indexOf('\\n');
    while (nl >= 0) {
      const line = data.slice(0, nl);
      data = data.slice(nl + 1);
      if (lineIndex >= start && lineIndex < end) {
        lines.push(line);
        collectedChars += line.length;
      }
      lineIndex++;
      if (collectedChars > MAX_FILE_READ_BYTES) {
        stream.destroy();
        return lines
          .concat(
            '... [readFile slice truncated at ' +
              MAX_FILE_READ_BYTES +
              ' bytes]',
          )
          .join('\\n');
      }
      if (lineIndex >= end) {
        stream.destroy();
        return lines.join('\\n');
      }
      nl = data.indexOf('\\n');
    }
    partial = data;
    if (partial.length > MAX_FILE_READ_BYTES) {
      stream.destroy();
      return lines
        .concat(
          '... [readFile slice truncated at ' +
            MAX_FILE_READ_BYTES +
            ' bytes]',
        )
        .join('\\n');
    }
  }
  if (lineIndex >= start && lineIndex < end) {
    lines.push(partial);
  }
  return lines.join('\\n');
}

const sandboxApi = {
  console: {
    log: (...args) => {
      pushLog(args.map(formatValue).join(' '));
    },
    warn: (...args) => {
      pushLog('[warn] ' + args.map(formatValue).join(' '));
    },
    error: (...args) => {
      pushLog('[error] ' + args.map(formatValue).join(' '));
    },
  },
  readFile: async (filePath, opts) => {
    const safePath = await assertReadPath(filePath);
    const stat = await fs.stat(safePath);
    if (
      stat.size > MAX_FILE_READ_BYTES &&
      !opts?.startLine &&
      !opts?.endLine
    ) {
      throw new Error(
        'File "' + filePath + '" exceeds ' + MAX_FILE_READ_BYTES +
          ' bytes without startLine/endLine slice.',
      );
    }
    if (opts?.startLine !== undefined || opts?.endLine !== undefined) {
      return readLineSlice(safePath, opts.startLine, opts.endLine);
    }
    return fs.readFile(safePath, 'utf-8');
  },
  listDir: async (dirPath = '.') => {
    const safePath = await assertReadPath(dirPath);
    const entries = await fs.readdir(safePath, { withFileTypes: true });
    return entries
      .map((e) => (e.isDirectory() ? e.name + '/' : e.name))
      .sort();
  },
  glob: async (pattern) => {
    const safeBase = await assertReadPath('.');
    const res = await rpc('glob-request', { pattern: pattern, cwd: safeBase });
    if (res.error) {
      throw new Error(res.error);
    }
    const matches = res.matches || [];
    return matches.slice(0, MAX_GLOB_RESULTS).sort();
  },
  grep: async (pattern, subPath = '.') => {
    const safeTarget = await assertReadPath(subPath);
    const regex = new RegExp(pattern, 'i');
    const results = [];

    const searchSingleFile = async (absFile) => {
      if (results.length >= MAX_GREP_MATCHES) return;
      const stat = await fs.stat(absFile);
      if (stat.size > MAX_FILE_READ_BYTES) return;
      const raw = await fs.readFile(absFile, 'utf-8');
      const fileLines = raw.split('\\n');
      for (let idx = 0; idx < fileLines.length; idx++) {
        const line = fileLines[idx] ?? '';
        if (regex.test(line)) {
          results.push({
            file: path.relative(targetDir, absFile) || absFile,
            line: idx + 1,
            text: line.slice(0, 240),
          });
          if (results.length >= MAX_GREP_MATCHES) {
            break;
          }
        }
      }
    };

    const targetStat = await fs.stat(safeTarget);
    if (targetStat.isFile()) {
      await searchSingleFile(safeTarget);
      return results;
    }

    const res = await rpc('glob-request', {
      pattern: '**/*',
      cwd: safeTarget,
    });
    if (res.error) {
      throw new Error(res.error);
    }
    for (const rel of res.matches || []) {
      if (results.length >= MAX_GREP_MATCHES) break;
      const candidate = path.join(safeTarget, rel);
      const validated = await rpc('validate-request', { path: candidate });
      if (!validated.error) {
        await searchSingleFile(validated.realPath);
      }
    }
    return results;
  },
};

function truncateText(text, maxChars) {
  if (text.length <= maxChars) return text;
  return text.slice(0, maxChars) + '\\n... [output truncated at ' + maxChars + ' chars]';
}

function serializeResult(result) {
  if (result === undefined) {
    return { kind: 'undefined' };
  }
  let json;
  try {
    json = JSON.stringify(result);
  } catch {
    json = undefined;
  }
  if (typeof json === 'string' && json.length <= MAX_RESULT_CHARS) {
    return { kind: 'json', text: json };
  }
  return {
    kind: 'text',
    text: truncateText(
      util.inspect(result, {
        depth: 4,
        maxArrayLength: 100,
        maxStringLength: MAX_OUTPUT_CHARS,
      }),
      MAX_OUTPUT_CHARS,
    ),
  };
}

(async () => {
  try {
    const context = vm.createContext(sandboxApi, {
      codeGeneration: { strings: false, wasm: false },
    });
    const wrapped = '(async () => {\\n' + code + '\\n})()';
    const script = new vm.Script(wrapped, { filename: 'm31a-codemode.js' });
    const result = await script.runInContext(context, { timeout: timeoutMs });
    parentPort.postMessage({
      type: 'done',
      logs: logs,
      payload: serializeResult(result),
    });
  } catch (e) {
    parentPort.postMessage({
      type: 'error',
      message: e instanceof Error ? e.message : String(e),
      logs: logs,
    });
  }
})();
`;
