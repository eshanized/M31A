/**
 * Source of the CodeMode worker thread, spawned with `{ eval: true }`.
 *
 * The worker is kept as an inline source string (plain JavaScript, no
 * TypeScript) rather than a separate entry file so it works unchanged in
 * every runtime shape this package ships in: tsx/vitest from source, the
 * tsc-built `dist/`, the single-file esbuild bundle, and the SEA binary —
 * none of which can resolve a sibling worker file by path reliably.
 *
 * Security architecture (defense-in-depth; `node:vm` is NOT relied on alone):
 * 1. The worker runs with `env: {}` and Node's `--permission` (or
 *    `--experimental-permission`) flag with zero filesystem, child_process,
 *    worker, native addon, or network grants. CodeMode fails closed rather
 *    than running if the runtime supports neither flag.
 * 2. The worker performs zero direct filesystem I/O — all file reads,
 *    directory listings, path validations, and glob enumerations happen on
 *    the host over RPC, gated by `Config.validatePathAccess`.
 * 3. Inside `node:vm`, NO host-realm functions, Promises, Errors, Arrays,
 *    or Objects are exposed to user code — including Promise settlement,
 *    which runs inside `BOOTSTRAP_SOURCE` via captured VM-realm intrinsics
 *    (`Reflect.apply`, `Promise.prototype.then`). A single null-prototype,
 *    primitive-only bridge function is captured in a private closure and
 *    deleted from `globalThis` before user code runs, so prototype or
 *    constructor traversal (`readFile.constructor.constructor`,
 *    `Promise.prototype.then`, etc.) cannot reach the worker host realm.
 * 4. `node:vm` is treated strictly as an inner realm-isolation membrane
 *    beneath the permission-restricted worker process boundary, not as a
 *    standalone security sandbox.
 *
 * The string must not contain backticks or `${` sequences, and newline
 * escapes intended for the worker source are written `\\n` below.
 */
export const CODEMODE_WORKER_SOURCE = `
import { parentPort, workerData } from 'node:worker_threads';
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

let nextRpcId = 1;
let resolveVmRpc = null;
let finished = false;

function finishWorker(msg) {
  if (finished) return;
  finished = true;
  parentPort.postMessage(msg);
}

parentPort.on('message', (msg) => {
  if (!msg || typeof msg !== 'object') return;
  if (
    msg.type === 'validate-response' ||
    msg.type === 'glob-response' ||
    msg.type === 'read-response' ||
    msg.type === 'readdir-response' ||
    msg.type === 'stat-response'
  ) {
    if (typeof resolveVmRpc === 'function') {
      try {
        const idStr = String(msg.id);
        const errStr = msg.error ? String(msg.error) : '';
        resolveVmRpc(idStr, errStr, JSON.stringify(msg));
      } catch (e) {
        finishWorker({
          type: 'error',
          message: e instanceof Error ? e.message : String(e),
          logs: logs,
        });
      }
    }
  }
});

// Single null-prototype, primitive-only bridge passed strictly during VM
// bootstrap and immediately deleted from globalThis before user code runs.
// Accepts only primitive strings, never throws, and returns only primitive strings.
const hostBridge = Object.setPrototypeOf((op, arg) => {
  try {
    if (typeof op !== 'string' || typeof arg !== 'string') {
      return '';
    }
    if (op === 'log') {
      pushLog(arg);
      return '';
    }
    if (op === 'rpc') {
      const parsed = JSON.parse(arg);
      if (!parsed || typeof parsed !== 'object' || typeof parsed.type !== 'string') {
        return '';
      }
      const id = nextRpcId++;
      parentPort.postMessage(Object.assign(Object.create(null), parsed, { id: id }));
      return String(id);
    }
    if (op === 'done') {
      const parsed = JSON.parse(arg);
      const kind = parsed && parsed.kind === 'json'
        ? 'json'
        : parsed && parsed.kind === 'text'
          ? 'text'
          : 'undefined';
      const text = parsed && typeof parsed.text === 'string' ? parsed.text : '';
      finishWorker({
        type: 'done',
        logs: logs,
        payload: kind === 'undefined' ? { kind: 'undefined' } : { kind: kind, text: text },
      });
      return '';
    }
    if (op === 'error') {
      finishWorker({
        type: 'error',
        message: arg,
        logs: logs,
      });
      return '';
    }
    return '';
  } catch {
    return '';
  }
}, null);

// Bootstrap executes inside the VM realm so every exposed API function,
// Promise, Error, Array, and Object belongs strictly to the VM realm.
const BOOTSTRAP_SOURCE = [
  '(function () {',
  '  const _bridge = globalThis.__m31aHostBridge;',
  '  const _cfg = JSON.parse(globalThis.__m31aConfigJson);',
  '  delete globalThis.__m31aHostBridge;',
  '  delete globalThis.__m31aConfigJson;',
  '  const _reflectApply = Reflect.apply;',
  '  const _promiseThen = Promise.prototype.then;',
  '  const _mapGet = Map.prototype.get;',
  '  const _mapSet = Map.prototype.set;',
  '  const _mapDelete = Map.prototype.delete;',
  '  const _objectAssign = Object.assign;',
  '  const _objectCreate = Object.create;',
  '  const _jsonParse = JSON.parse;',
  '  const _jsonStringify = JSON.stringify;',
  '  const _string = String;',
  '  const _error = Error;',
  '  const targetDir = _cfg.targetDir;',
  '  const MAX_FILE_READ_BYTES = _cfg.maxFileReadBytes;',
  '  const MAX_GLOB_RESULTS = _cfg.maxGlobResults;',
  '  const MAX_GREP_MATCHES = _cfg.maxGrepMatches;',
  '  const MAX_OUTPUT_CHARS = _cfg.maxOutputChars;',
  '  const MAX_RESULT_CHARS = _cfg.maxResultChars;',
  '  const pending = new Map();',
  '  function resolveRpc(idStr, errStr, jsonStr) {',
  '    const entry = _reflectApply(_mapGet, pending, [idStr]);',
  '    if (!entry) return;',
  '    _reflectApply(_mapDelete, pending, [idStr]);',
  '    if (errStr) {',
  '      entry.reject(new _error(errStr));',
  '      return;',
  '    }',
  '    try {',
  '      entry.resolve(_jsonParse(jsonStr));',
  '    } catch (e) {',
  '      entry.reject(e instanceof _error ? e : new _error(_string(e)));',
  '    }',
  '  }',
  '  function rpc(type, payload) {',
  '    const req = _objectAssign(_objectCreate(null), payload, { type: type });',
  '    const idStr = _bridge("rpc", _jsonStringify(req));',
  '    if (!idStr) return Promise.reject(new _error("RPC bridge failure."));',
  '    return new Promise((resolve, reject) => {',
  '      _reflectApply(_mapSet, pending, [idStr, { resolve: resolve, reject: reject }]);',
  '    });',
  '  }',
  '  function formatValue(v) {',
  '    if (typeof v === "string") return v;',
  '    try {',
  '      const s = _jsonStringify(v);',
  '      if (typeof s === "string") return s;',
  '    } catch {}',
  '    return _string(v);',
  '  }',
  '  function truncateText(text, maxChars) {',
  '    if (text.length <= maxChars) return text;',
  '    return text.slice(0, maxChars) + "\\\\n... [output truncated at " + maxChars + " chars]";',
  '  }',
  '  function serializeResult(result) {',
  '    if (result === undefined) return { kind: "undefined" };',
  '    try {',
  '      const json = _jsonStringify(result);',
  '      if (typeof json === "string" && json.length <= MAX_RESULT_CHARS) {',
  '        return { kind: "json", text: json };',
  '      }',
  '    } catch {}',
  '    return { kind: "text", text: truncateText(formatValue(result), MAX_OUTPUT_CHARS) };',
  '  }',
  '  function reportDone(value) {',
  '    try {',
  '      _bridge("done", _jsonStringify(serializeResult(value)));',
  '    } catch (e) {',
  '      reportError(e);',
  '    }',
  '  }',
  '  function reportError(err) {',
  '    let message = "CodeMode execution error.";',
  '    try {',
  '      message = err instanceof _error ? err.message : _string(err);',
  '    } catch {',
  '      message = "CodeMode execution error (unstringifiable thrown value).";',
  '    }',
  '    _bridge("error", message);',
  '  }',
  '  function joinPath(base, rel) {',
  '    if (typeof rel !== "string") return base;',
  '    if (rel.startsWith("/") || /^[A-Za-z]:[\\\\\\\\/]/.test(rel)) return rel;',
  '    if (base.endsWith("/") || base.endsWith("\\\\\\\\")) return base + rel;',
  '    return base + "/" + rel;',
  '  }',
  '  function relPath(base, abs) {',
  '    if (typeof abs !== "string" || typeof base !== "string") return abs;',
  '    const normBase = base.endsWith("/") ? base : base + "/";',
  '    if (abs.startsWith(normBase)) return abs.slice(normBase.length);',
  '    return abs;',
  '  }',
  '  globalThis.console = {',
  '    log: function () { _bridge("log", Array.prototype.map.call(arguments, formatValue).join(" ")); },',
  '    warn: function () { _bridge("log", "[warn] " + Array.prototype.map.call(arguments, formatValue).join(" ")); },',
  '    error: function () { _bridge("log", "[error] " + Array.prototype.map.call(arguments, formatValue).join(" ")); },',
  '  };',
  '  globalThis.readFile = async function readFile(filePath, opts) {',
  '    const res = await rpc("read-request", {',
  '      path: String(filePath),',
  '      startLine: opts && typeof opts.startLine === "number" ? opts.startLine : undefined,',
  '      endLine: opts && typeof opts.endLine === "number" ? opts.endLine : undefined,',
  '    });',
  '    return res.content;',
  '  };',
  '  globalThis.listDir = async function listDir(dirPath) {',
  '    const target = dirPath === undefined ? "." : String(dirPath);',
  '    const res = await rpc("readdir-request", { path: target });',
  '    return res.entries;',
  '  };',
  '  globalThis.glob = async function glob(pattern) {',
  '    const base = await rpc("validate-request", { path: targetDir });',
  '    const res = await rpc("glob-request", { pattern: String(pattern), cwd: base.realPath });',
  '    return (res.matches || []).sort().slice(0, MAX_GLOB_RESULTS);',
  '  };',
  '  globalThis.grep = async function grep(pattern, subPath) {',
  '    const target = subPath === undefined ? "." : String(subPath);',
  '    const statRes = await rpc("stat-request", { path: target });',
  '    const safeTarget = statRes.realPath;',
  '    const regex = new RegExp(pattern, "i");',
  '    const results = [];',
  '    async function searchSingleFile(absFile) {',
  '      if (results.length >= MAX_GREP_MATCHES) return;',
  '      const readRes = await rpc("read-request", { path: absFile, skipIfTooLarge: true });',
  '      if (typeof readRes.content !== "string") return;',
  '      const fileLines = readRes.content.split("\\\\n");',
  '      for (let idx = 0; idx < fileLines.length; idx++) {',
  '        const line = fileLines[idx] === undefined ? "" : fileLines[idx];',
  '        if (regex.test(line)) {',
  '          results.push({',
  '            file: relPath(targetDir, absFile) || absFile,',
  '            line: idx + 1,',
  '            text: line.slice(0, 240),',
  '          });',
  '          if (results.length >= MAX_GREP_MATCHES) break;',
  '        }',
  '      }',
  '    }',
  '    if (statRes.isFile) {',
  '      await searchSingleFile(safeTarget);',
  '      return results;',
  '    }',
  '    const globRes = await rpc("glob-request", { pattern: "**/*", cwd: safeTarget });',
  '    const matches = globRes.matches || [];',
  '    for (let i = 0; i < matches.length; i++) {',
  '      if (results.length >= MAX_GREP_MATCHES) break;',
  '      const candidate = joinPath(safeTarget, matches[i]);',
  '      try {',
  '        await searchSingleFile(candidate);',
  '      } catch {}',
  '    }',
  '    return results;',
  '  };',
  '  return {',
  '    resolveRpc: resolveRpc,',
  '    settle: function (promise) {',
  '      try {',
  '        _reflectApply(_promiseThen, promise, [reportDone, reportError]);',
  '      } catch (e) {',
  '        reportError(e);',
  '      }',
  '    },',
  '  };',
  '})()',
].join('\\n');

(async () => {
  try {
    const context = vm.createContext(Object.create(null), {
      codeGeneration: { strings: false, wasm: false },
    });
    Object.defineProperty(context, '__m31aHostBridge', {
      value: hostBridge,
      configurable: true,
      writable: false,
      enumerable: false,
    });
    Object.defineProperty(context, '__m31aConfigJson', {
      value: JSON.stringify({
        targetDir: targetDir,
        maxFileReadBytes: MAX_FILE_READ_BYTES,
        maxGlobResults: MAX_GLOB_RESULTS,
        maxGrepMatches: MAX_GREP_MATCHES,
        maxOutputChars: MAX_OUTPUT_CHARS,
        maxResultChars: MAX_RESULT_CHARS,
      }),
      configurable: true,
      writable: false,
      enumerable: false,
    });
    const bootstrapScript = new vm.Script(BOOTSTRAP_SOURCE, {
      filename: 'm31a-codemode-bootstrap.js',
    });
    const vmControl = bootstrapScript.runInContext(context, { timeout: timeoutMs });
    resolveVmRpc = vmControl.resolveRpc;

    const wrapped = '(async () => {\\n' + code + '\\n})()';
    const script = new vm.Script(wrapped, { filename: 'm31a-codemode.js' });
    const promise = script.runInContext(context, { timeout: timeoutMs });
    // Settle strictly inside the VM realm using saved intrinsics so host-realm
    // callbacks never touch a VM-realm Promise or user-overridden prototypes.
    vmControl.settle(promise);
  } catch (e) {
    let message = 'CodeMode execution error.';
    try {
      message = e instanceof Error ? e.message : String(e);
    } catch {
      message = 'CodeMode execution error (unstringifiable thrown value).';
    }
    finishWorker({
      type: 'error',
      message: message,
      logs: logs,
    });
  }
})();
`;
