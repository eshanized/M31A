import { createReadStream } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as util from 'node:util';
import { Worker, type WorkerOptions } from 'node:worker_threads';
import { globIterate } from 'glob';
import type { MessageBus } from '../confirmation-bus/message-bus.js';
import { type Config } from '../config/config.js';
import { getErrorMessage } from '../utils/errors.js';
import { resolveToRealPath } from '../utils/paths.js';
import { CODEMODE_WORKER_SOURCE } from './codemode-worker-source.js';
import { EXECUTE_DEFINITION } from './definitions/coreTools.js';
import { resolveToolDeclaration } from './definitions/resolver.js';
import { EXECUTE_DISPLAY_NAME, EXECUTE_TOOL_NAME } from './tool-names.js';
import { ToolErrorType } from './tool-error.js';
import {
  BaseDeclarativeTool,
  BaseToolInvocation,
  Kind,
  type ExecuteOptions,
  type ToolInvocation,
  type ToolResult,
} from './tools.js';

export interface ExecuteToolParams {
  code: string;
}

const DEFAULT_TIMEOUT_MS = 5000;
const MAX_OUTPUT_CHARS = 32_000;
const MAX_FILE_READ_BYTES = 256 * 1024;
const MAX_GLOB_RESULTS = 200;
const MAX_HOST_GLOB_ENTRIES = 10_000;
const MAX_GREP_MATCHES = 100;
const MAX_RESULT_CHARS = 1_000_000;

type ResultPayload =
  { kind: 'undefined' } | { kind: 'json' | 'text'; text: string };

type WorkerToHostMessage =
  | { type: 'validate-request'; id: number; path: string }
  | { type: 'glob-request'; id: number; pattern: string; cwd: string }
  | {
      type: 'read-request';
      id: number;
      path: string;
      startLine?: number;
      endLine?: number;
      skipIfTooLarge?: boolean;
    }
  | { type: 'readdir-request'; id: number; path: string }
  | { type: 'stat-request'; id: number; path: string }
  | { type: 'done'; logs: string[]; payload: ResultPayload }
  | { type: 'error'; message: string; logs: string[] };

export function getWorkerPermissionExecArgv(
  allowedFlags: ReadonlySet<string> = process.allowedNodeEnvironmentFlags,
): string[] {
  if (allowedFlags.has('--permission')) {
    return ['--permission'];
  }
  if (allowedFlags.has('--experimental-permission')) {
    return ['--experimental-permission'];
  }
  throw new Error(
    'CodeMode execution is disabled because this Node.js runtime does not support --permission or --experimental-permission.',
  );
}

async function readLineSliceHost(
  absPath: string,
  startLine: number | undefined,
  endLine: number | undefined,
  signal: AbortSignal,
): Promise<string> {
  const start =
    startLine !== undefined && Number.isFinite(startLine)
      ? Math.max(1, Math.floor(startLine)) - 1
      : 0;
  const end =
    endLine !== undefined && Number.isFinite(endLine)
      ? Math.floor(endLine)
      : Number.POSITIVE_INFINITY;
  const lines: string[] = [];
  let collectedChars = 0;
  let partial = '';
  let lineIndex = 0;
  const stream = createReadStream(absPath, {
    encoding: 'utf-8',
    highWaterMark: 64 * 1024,
  });
  const onAbort = () => {
    stream.destroy();
  };
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    for await (const chunk of stream) {
      if (signal.aborted) break;
      let data = partial + String(chunk);
      let nl = data.indexOf('\n');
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
              `... [readFile slice truncated at ${MAX_FILE_READ_BYTES} bytes]`,
            )
            .join('\n');
        }
        if (lineIndex >= end) {
          stream.destroy();
          return lines.join('\n');
        }
        nl = data.indexOf('\n');
      }
      partial = data;
      if (partial.length > MAX_FILE_READ_BYTES) {
        stream.destroy();
        return lines
          .concat(
            `... [readFile slice truncated at ${MAX_FILE_READ_BYTES} bytes]`,
          )
          .join('\n');
      }
    }
    if (lineIndex >= start && lineIndex < end) {
      lines.push(partial);
    }
    return lines.join('\n');
  } finally {
    signal.removeEventListener('abort', onAbort);
    stream.destroy();
  }
}

function formatOutputValue(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  return util.inspect(value, { depth: 4, maxArrayLength: 100 });
}

function capOutput(text: string): string {
  if (text.length <= MAX_OUTPUT_CHARS) {
    return text;
  }
  return (
    text.slice(0, MAX_OUTPUT_CHARS) +
    `\n... [output truncated at ${MAX_OUTPUT_CHARS} chars]`
  );
}

function toAbortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (reason instanceof Error) {
    return reason;
  }
  const message = getErrorMessage(reason);
  const error = new Error(
    message.length > 0 ? message : 'Execution aborted by caller.',
  );
  error.name = 'AbortError';
  return error;
}

function deserializeResult(payload: ResultPayload): unknown {
  if (payload.kind === 'undefined') {
    return undefined;
  }
  if (payload.kind === 'json') {
    try {
      return JSON.parse(payload.text) as unknown;
    } catch {
      return payload.text;
    }
  }
  return payload.text;
}

/**
 * Runs a read-only JavaScript inspection script in a dedicated worker
 * thread (see codemode-worker-source.ts) so the execution deadline and
 * caller cancellation can forcibly terminate the script — including async
 * continuations and helper operations — instead of merely racing it.
 * Path validation stays on the host (over RPC) because
 * `Config.validatePathAccess` is stateful host logic; glob enumeration
 * also stays host-side but runs on a cancellable async iterator.
 *
 * The returned promise settles only after the worker has exited, so a
 * timeout or abort can never return while orphaned work keeps running.
 */
export async function runSandboxedInspection(
  code: string,
  config: Config,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
  abortSignal?: AbortSignal,
): Promise<{ logs: string[]; result: unknown }> {
  if (abortSignal?.aborted) {
    throw toAbortError(abortSignal);
  }
  const effectiveTimeoutMs =
    Number.isFinite(timeoutMs) && timeoutMs > 0
      ? Math.min(timeoutMs, 2_147_483_647)
      : DEFAULT_TIMEOUT_MS;

  // `type: 'module'` is supported by the runtime but missing from the
  // installed @types/node WorkerOptions, hence the local intersection.
  // Scrub environment and enable Node's permission model with zero grants
  // as defense-in-depth beneath the VM-realm membrane in codemode-worker-source.
  const workerOptions: WorkerOptions & { type: 'module' } = {
    eval: true,
    type: 'module',
    env: {},
    execArgv: getWorkerPermissionExecArgv(),
    workerData: {
      code,
      targetDir: config.getTargetDir(),
      timeoutMs: effectiveTimeoutMs,
      limits: {
        maxFileReadBytes: MAX_FILE_READ_BYTES,
        maxGlobResults: MAX_GLOB_RESULTS,
        maxGrepMatches: MAX_GREP_MATCHES,
        maxOutputChars: MAX_OUTPUT_CHARS,
        maxResultChars: MAX_RESULT_CHARS,
      },
    },
  };
  const worker = new Worker(CODEMODE_WORKER_SOURCE, workerOptions);

  return new Promise<{ logs: string[]; result: unknown }>((resolve, reject) => {
    let settled = false;
    let failure: Error | null = null;
    const runController = new AbortController();
    const hostTasks = new Set<Promise<unknown>>();

    const finish = async (
      error: Error | null,
      value?: { logs: string[]; result: unknown },
    ): Promise<void> => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      abortSignal?.removeEventListener('abort', onAbort);
      runController.abort();
      worker.off('message', onMessage);
      worker.off('error', onWorkerError);
      worker.off('exit', onExit);
      try {
        await worker.terminate();
      } catch {
        // Worker already gone; termination is best-effort at this point.
      }
      if (hostTasks.size > 0) {
        await Promise.allSettled([...hostTasks]);
      }
      if (error) {
        if (value?.logs && value.logs.length > 0) {
          (error as Error & { logs?: string[] }).logs = value.logs;
        }
        reject(error);
      } else {
        resolve(value ?? { logs: [], result: undefined });
      }
    };

    const shutdown = (): void => {
      if (settled) return;
      runController.abort();
      void finish(
        failure ??
          new Error(`Execution timed out after ${effectiveTimeoutMs}ms.`),
      );
    };

    const timer = setTimeout(() => {
      failure = new Error(`Execution timed out after ${effectiveTimeoutMs}ms.`);
      shutdown();
    }, effectiveTimeoutMs);

    const onAbort = (): void => {
      if (abortSignal) {
        failure = toAbortError(abortSignal);
      }
      shutdown();
    };
    abortSignal?.addEventListener('abort', onAbort, { once: true });

    const resolveValidatedPath = (
      requestedPath: string,
    ): { realPath: string; error: string | null } => {
      const resolved = path.resolve(config.getTargetDir(), requestedPath);
      let realTarget = resolved;
      try {
        realTarget = resolveToRealPath(resolved);
      } catch {
        realTarget = resolved;
      }
      let error: string | null = null;
      try {
        error = config.validatePathAccess(realTarget, 'read');
      } catch (e) {
        error = getErrorMessage(e);
      }
      return { realPath: realTarget, error };
    };

    const handleValidate = (id: number, requestedPath: string): void => {
      const { realPath, error } = resolveValidatedPath(requestedPath);
      if (!settled) {
        worker.postMessage({
          type: 'validate-response',
          id,
          error,
          realPath,
        });
      }
    };

    const trackHostTask = (task: Promise<void>): void => {
      hostTasks.add(task);
      const forget = (): void => {
        hostTasks.delete(task);
      };
      void task.then(forget, forget);
    };

    const handleRead = (
      msg: Extract<WorkerToHostMessage, { type: 'read-request' }>,
    ): void => {
      trackHostTask(
        (async () => {
          try {
            if (runController.signal.aborted) return;
            const { realPath, error } = resolveValidatedPath(msg.path);
            if (error) {
              if (!settled) {
                worker.postMessage({
                  type: 'read-response',
                  id: msg.id,
                  error,
                });
              }
              return;
            }
            const stat = await fs.stat(realPath);
            if (runController.signal.aborted) return;
            const hasSlice =
              msg.startLine !== undefined || msg.endLine !== undefined;
            if (stat.size > MAX_FILE_READ_BYTES && !hasSlice) {
              if (msg.skipIfTooLarge) {
                if (!settled) {
                  worker.postMessage({
                    type: 'read-response',
                    id: msg.id,
                    content: null,
                  });
                }
                return;
              }
              throw new Error(
                `File "${msg.path}" exceeds ${MAX_FILE_READ_BYTES} bytes without startLine/endLine slice.`,
              );
            }
            const content = hasSlice
              ? await readLineSliceHost(
                  realPath,
                  msg.startLine,
                  msg.endLine,
                  runController.signal,
                )
              : await fs.readFile(realPath, 'utf-8');
            if (!settled && !runController.signal.aborted) {
              worker.postMessage({
                type: 'read-response',
                id: msg.id,
                content,
              });
            }
          } catch (e) {
            if (!settled) {
              worker.postMessage({
                type: 'read-response',
                id: msg.id,
                error: getErrorMessage(e),
              });
            }
          }
        })(),
      );
    };

    const handleReaddir = (id: number, requestedPath: string): void => {
      trackHostTask(
        (async () => {
          try {
            if (runController.signal.aborted) return;
            const { realPath, error } = resolveValidatedPath(requestedPath);
            if (error) {
              if (!settled) {
                worker.postMessage({ type: 'readdir-response', id, error });
              }
              return;
            }
            const entries = await fs.readdir(realPath, { withFileTypes: true });
            const names = entries
              .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
              .sort();
            if (!settled && !runController.signal.aborted) {
              worker.postMessage({
                type: 'readdir-response',
                id,
                entries: names,
              });
            }
          } catch (e) {
            if (!settled) {
              worker.postMessage({
                type: 'readdir-response',
                id,
                error: getErrorMessage(e),
              });
            }
          }
        })(),
      );
    };

    const handleStat = (id: number, requestedPath: string): void => {
      trackHostTask(
        (async () => {
          try {
            if (runController.signal.aborted) return;
            const { realPath, error } = resolveValidatedPath(requestedPath);
            if (error) {
              if (!settled) {
                worker.postMessage({ type: 'stat-response', id, error });
              }
              return;
            }
            const stat = await fs.stat(realPath);
            if (!settled && !runController.signal.aborted) {
              worker.postMessage({
                type: 'stat-response',
                id,
                realPath,
                isFile: stat.isFile(),
              });
            }
          } catch (e) {
            if (!settled) {
              worker.postMessage({
                type: 'stat-response',
                id,
                error: getErrorMessage(e),
              });
            }
          }
        })(),
      );
    };

    const runHostGlob = async (
      pattern: string,
      realCwd: string,
    ): Promise<string[]> => {
      const matches: string[] = [];
      const iterator = globIterate(pattern, {
        cwd: realCwd,
        nodir: true,
        ignore: ['**/node_modules/**', '**/.git/**'],
        // Native glob cancellation: stops the walk itself on abort, instead
        // of relying only on the per-entry break below (which leaves the
        // underlying walker paused behind a destroyed stream).
        signal: runController.signal,
      });
      for await (const entry of iterator) {
        if (runController.signal.aborted) {
          break;
        }
        const entryPath = path.resolve(realCwd, entry);
        let realEntry = entryPath;
        try {
          realEntry = await fs.realpath(entryPath);
        } catch {
          continue;
        }
        if (runController.signal.aborted) {
          break;
        }
        let accessError: string | null = null;
        try {
          accessError = config.validatePathAccess(realEntry, 'read');
        } catch (e) {
          accessError = getErrorMessage(e);
        }
        if (accessError) {
          continue;
        }
        matches.push(entry);
        if (matches.length >= MAX_HOST_GLOB_ENTRIES) {
          break;
        }
      }
      return matches;
    };

    const handleGlob = (id: number, pattern: string, cwd: string): void => {
      const task: Promise<void> = (async () => {
        try {
          const { realPath: realCwd, error: cwdError } =
            resolveValidatedPath(cwd);
          if (cwdError) {
            if (!settled) {
              worker.postMessage({
                type: 'glob-response',
                id,
                error: cwdError,
                matches: [],
              });
            }
            return;
          }
          const matches = await runHostGlob(pattern, realCwd);
          if (!settled) {
            worker.postMessage({ type: 'glob-response', id, matches });
          }
        } catch (e) {
          if (!settled) {
            worker.postMessage({
              type: 'glob-response',
              id,
              error: getErrorMessage(e),
              matches: [],
            });
          }
        }
      })();
      hostTasks.add(task);
      const forget = (): void => {
        hostTasks.delete(task);
      };
      void task.then(forget, forget);
    };

    const onMessage = (msg: WorkerToHostMessage): void => {
      switch (msg.type) {
        case 'validate-request':
          handleValidate(msg.id, msg.path);
          break;
        case 'glob-request':
          handleGlob(msg.id, msg.pattern, msg.cwd);
          break;
        case 'read-request':
          handleRead(msg);
          break;
        case 'readdir-request':
          handleReaddir(msg.id, msg.path);
          break;
        case 'stat-request':
          handleStat(msg.id, msg.path);
          break;
        case 'done':
          void finish(null, {
            logs: msg.logs,
            result: deserializeResult(msg.payload),
          });
          break;
        case 'error':
          void finish(new Error(msg.message), {
            logs: msg.logs,
            result: undefined,
          });
          break;
        default:
          break;
      }
    };

    const onWorkerError = (err: Error): void => {
      void finish(err);
    };

    const onExit = (exitCode: number): void => {
      if (settled) return;
      void finish(
        failure ??
          new Error(
            `CodeMode worker exited unexpectedly (exit code ${exitCode}).`,
          ),
      );
    };

    worker.on('message', onMessage);
    worker.on('error', onWorkerError);
    worker.on('exit', onExit);
  });
}

class ExecuteToolInvocation extends BaseToolInvocation<
  ExecuteToolParams,
  ToolResult
> {
  constructor(
    private readonly config: Config,
    params: ExecuteToolParams,
    messageBus: MessageBus,
    toolName?: string,
    toolDisplayName?: string,
  ) {
    super(params, messageBus, toolName, toolDisplayName);
  }

  getDescription(): string {
    const preview = this.params.code.trim().split('\n')[0] ?? '';
    return `Execute read-only JS inspection (${preview.slice(0, 60)})`;
  }

  async execute({ abortSignal }: ExecuteOptions): Promise<ToolResult> {
    try {
      const { logs, result } = await runSandboxedInspection(
        this.params.code,
        this.config,
        DEFAULT_TIMEOUT_MS,
        abortSignal,
      );
      const parts: string[] = [];
      if (logs.length > 0) {
        parts.push(`Console:\n${logs.join('\n')}`);
      }
      if (result !== undefined) {
        const serialized =
          typeof result === 'string'
            ? result
            : (JSON.stringify(result, null, 2) ?? formatOutputValue(result));
        parts.push(`Result:\n${serialized}`);
      }
      const output = capOutput(
        parts.length > 0
          ? parts.join('\n\n')
          : '(completed with undefined result)',
      );
      return {
        llmContent: output,
        returnDisplay: output,
      };
    } catch (error) {
      const msg = getErrorMessage(error);
      const rawLogs =
        typeof error === 'object' && error !== null && 'logs' in error
          ? error.logs
          : undefined;
      const errorLogs = Array.isArray(rawLogs)
        ? rawLogs.filter((l): l is string => typeof l === 'string')
        : [];
      const logText =
        errorLogs.length > 0 ? `\nConsole:\n${errorLogs.join('\n')}` : '';
      return {
        llmContent: `Sandboxed execute error: ${msg}${logText}`,
        returnDisplay: `Error: ${msg}`,
        error: {
          message: msg,
          type: ToolErrorType.EXECUTION_FAILED,
        },
      };
    }
  }
}

/**
 * Bounded read-only JavaScript batch inspection tool (`execute`) inspired by
 * OpenCode codemode.
 *
 * Security boundary: executes in a dedicated worker thread with `env: {}` and
 * mandatory Node `--permission` / `--experimental-permission` (zero grants;
 * fails closed if unavailable). All filesystem/glob access goes through
 * host-side RPC gated by `Config.validatePathAccess`. `node:vm` is used as an
 * inner realm-isolation membrane, not as a standalone security sandbox.
 */
export class ExecuteTool extends BaseDeclarativeTool<
  ExecuteToolParams,
  ToolResult
> {
  static readonly Name = EXECUTE_TOOL_NAME;

  constructor(
    private readonly config: Config,
    messageBus: MessageBus,
  ) {
    super(
      ExecuteTool.Name,
      EXECUTE_DISPLAY_NAME,
      EXECUTE_DEFINITION.base.description ??
        'Execute bounded read-only JavaScript batch inspections in a permission-restricted worker with host-gated RPC.',
      Kind.Read,
      EXECUTE_DEFINITION.base.parametersJsonSchema,
      messageBus,
      true,
      false,
    );
  }

  protected override validateToolParamValues(
    params: ExecuteToolParams,
  ): string | null {
    if (!params.code || params.code.trim().length === 0) {
      return "The 'code' parameter must be non-empty.";
    }
    return null;
  }

  protected createInvocation(
    params: ExecuteToolParams,
    messageBus: MessageBus,
    toolName?: string,
    toolDisplayName?: string,
  ): ToolInvocation<ExecuteToolParams, ToolResult> {
    return new ExecuteToolInvocation(
      this.config,
      params,
      messageBus,
      toolName,
      toolDisplayName,
    );
  }

  override getSchema(modelId?: string) {
    return resolveToolDeclaration(EXECUTE_DEFINITION, modelId);
  }
}
