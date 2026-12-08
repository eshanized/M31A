/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { spawn, type ChildProcess } from 'node:child_process';
import {
  isDangerousExecutionEnvironmentVariable,
  NEVER_ALLOWED_NAME_PATTERNS,
  NEVER_ALLOWED_VALUE_PATTERNS,
  sanitizeEnvironment,
  type EnvironmentSanitizationConfig,
} from '../services/environmentSanitization.js';
import { LspError } from './errors.js';

export const MAX_LSP_STDERR_BYTES = 16 * 1024;
export const DEFAULT_GRACEFUL_KILL_WAIT_MS = 1_500;

const SENSITIVE_M31A_ENV_PATTERNS = [
  /^NVIDIA_/i,
  /^GROQ_/i,
  /^OPENROUTER_/i,
  /^OPENAI_/i,
  /^ANTHROPIC_/i,
  /^GEMINI_/i,
  /^GOOGLE_API_KEY$/i,
  /^M31A_.*(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/i,
];

/**
 * Builds a sanitized child environment for language servers that removes
 * M31A API credentials, secret tokens, and dangerous loader variables.
 */
export function buildSanitizedLspEnv(
  baseEnv: NodeJS.ProcessEnv,
  serverEnvOverrides: Readonly<Record<string, string>>,
  sanitizationConfig?: EnvironmentSanitizationConfig,
): NodeJS.ProcessEnv {
  const sanitized = sanitizeEnvironment(baseEnv, {
    allowedEnvironmentVariables:
      sanitizationConfig?.allowedEnvironmentVariables ?? [],
    blockedEnvironmentVariables:
      sanitizationConfig?.blockedEnvironmentVariables ?? [],
    // Always enforce redaction for LSP child processes so model/API keys are not leaked.
    enableEnvironmentVariableRedaction: true,
  });

  for (const key of Object.keys(sanitized)) {
    if (
      isDangerousExecutionEnvironmentVariable(key) ||
      SENSITIVE_M31A_ENV_PATTERNS.some((pattern) => pattern.test(key))
    ) {
      delete sanitized[key];
    }
  }

  for (const [key, value] of Object.entries(serverEnvOverrides)) {
    if (isDangerousExecutionEnvironmentVariable(key)) {
      continue;
    }
    if (NEVER_ALLOWED_NAME_PATTERNS.some((p) => p.test(key))) {
      continue;
    }
    if (NEVER_ALLOWED_VALUE_PATTERNS.some((p) => p.test(value))) {
      continue;
    }
    sanitized[key] = value;
  }

  return sanitized;
}

export interface SpawnLspProcessOptions {
  serverId: string;
  executablePath: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  onExit: (code: number | null, signal: NodeJS.Signals | null) => void;
  onError: (error: Error) => void;
}

/**
 * Wraps a language server child process spawned without a shell, keeping stdout
 * exclusively for JSON-RPC and capturing stderr in a bounded ring buffer.
 */
export class LspServerProcess {
  readonly child: ChildProcess;
  readonly pid: number | undefined;
  private stderrBuffer = '';
  private exited = false;
  private readonly onExitHandler: (
    code: number | null,
    signal: NodeJS.Signals | null,
  ) => void;
  private readonly onErrorHandler: (error: Error) => void;

  constructor(options: SpawnLspProcessOptions) {
    this.onExitHandler = options.onExit;
    this.onErrorHandler = options.onError;

    try {
      this.child = spawn(options.executablePath, options.args, {
        cwd: options.cwd,
        env: options.env,
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: false,
        windowsHide: true,
      });
    } catch (error) {
      throw new LspError(
        `Failed to spawn language server "${options.serverId}" (${options.executablePath}): ${error instanceof Error ? error.message : String(error)}`,
        'EXECUTION_FAILED',
        { serverId: options.serverId, cause: error },
      );
    }

    this.pid = this.child.pid;

    this.child.stderr?.on('data', this.handleStderrData);
    this.child.on('error', this.handleError);
    this.child.on('exit', this.handleExit);
  }

  private handleStderrData = (chunk: Buffer | string): void => {
    const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    const combined = this.stderrBuffer + text;
    if (combined.length > MAX_LSP_STDERR_BYTES) {
      this.stderrBuffer = combined.slice(
        combined.length - MAX_LSP_STDERR_BYTES,
      );
    } else {
      this.stderrBuffer = combined;
    }
  };

  private handleError = (error: Error): void => {
    this.onErrorHandler(error);
  };

  private handleExit = (
    code: number | null,
    signal: NodeJS.Signals | null,
  ): void => {
    this.exited = true;
    this.onExitHandler(code, signal);
  };

  getStderrOutput(): string {
    return this.stderrBuffer.trim();
  }

  hasExited(): boolean {
    return (
      this.exited ||
      this.child.exitCode !== null ||
      this.child.signalCode !== null
    );
  }

  async terminate(
    waitMs: number = DEFAULT_GRACEFUL_KILL_WAIT_MS,
  ): Promise<void> {
    if (this.hasExited()) {
      this.cleanupListeners();
      return;
    }

    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        this.child.removeListener('exit', onExit);
        this.cleanupListeners();
        resolve();
      };

      const onExit = () => finish();
      this.child.once('exit', onExit);

      try {
        this.child.kill('SIGTERM');
      } catch {
        finish();
        return;
      }

      const killTimer = setTimeout(() => {
        if (!this.hasExited()) {
          try {
            this.child.kill('SIGKILL');
          } catch {
            // Process already gone
          }
        }
        // Give SIGKILL a brief tick to settle, then resolve regardless
        setTimeout(finish, 100);
      }, waitMs);
      killTimer.unref?.();
    });
  }

  cleanupListeners(): void {
    this.child.stderr?.removeListener('data', this.handleStderrData);
    this.child.removeListener('error', this.handleError);
    this.child.removeListener('exit', this.handleExit);
    try {
      this.child.stdin?.destroy();
    } catch {
      // Ignore stream destroy errors
    }
    try {
      this.child.stdout?.destroy();
    } catch {
      // Ignore stream destroy errors
    }
    try {
      this.child.stderr?.destroy();
    } catch {
      // Ignore stream destroy errors
    }
  }
}
