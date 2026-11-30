import { spawn } from 'node:child_process';
import type { FunctionCall } from '@m31a/genai';
import type {
  SafetyCheckerConfig,
  InProcessCheckerConfig,
  ExternalCheckerConfig,
} from '../policy/types.js';
import {
  SafetyCheckDecision,
  type SafetyCheckInput,
  type SafetyCheckResult,
} from './protocol.js';
import type { CheckerRegistry } from './registry.js';
import type { ContextBuilder } from './context-builder.js';

/**
 * Configuration for the checker runner.
 */
export interface CheckerRunnerConfig {
  /**
   * Maximum time (in milliseconds) to wait for a checker to complete.
   * Default: 5000 (5 seconds)
   */
  timeout?: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Service for executing safety checkers.
 */
export class CheckerRunner {
  private static readonly DEFAULT_TIMEOUT = 5000; // 5 seconds

  private readonly registry: CheckerRegistry;
  private readonly contextBuilder: ContextBuilder;
  private readonly timeout: number;

  constructor(
    contextBuilder: ContextBuilder,
    registry: CheckerRegistry,
    config: CheckerRunnerConfig = {},
  ) {
    this.contextBuilder = contextBuilder;
    this.registry = registry;
    this.timeout = config.timeout ?? CheckerRunner.DEFAULT_TIMEOUT;
  }

  /**
   * Runs a safety checker and returns the result.
   */
  async runChecker(
    toolCall: FunctionCall,
    checkerConfig: SafetyCheckerConfig,
  ): Promise<SafetyCheckResult> {
    if (checkerConfig.type === 'in-process') {
      return this.runInProcessChecker(toolCall, checkerConfig);
    }
    return this.runExternalChecker(toolCall, checkerConfig);
  }

  private async runExternalChecker(
    toolCall: FunctionCall,
    checkerConfig: ExternalCheckerConfig,
  ): Promise<SafetyCheckResult> {
    const configEntries: Record<string, unknown> =
      checkerConfig.config && typeof checkerConfig.config === 'object'
        ? Object.fromEntries(Object.entries(checkerConfig.config))
        : {};
    const command = configEntries['command'];
    if (typeof command !== 'string' || !command.trim()) {
      return {
        decision: SafetyCheckDecision.DENY,
        reason: `External safety checkers are not supported ("${checkerConfig.name}").`,
      };
    }

    const rawArgs = configEntries['args'];
    const args = Array.isArray(rawArgs)
      ? rawArgs.filter((a): a is string => typeof a === 'string')
      : [];

    const context = checkerConfig.required_context
      ? this.contextBuilder.buildMinimalContext(checkerConfig.required_context)
      : this.contextBuilder.buildFullContext();

    const input: SafetyCheckInput = {
      protocolVersion: '1.0.0',
      toolCall,
      context,
      config: checkerConfig.config,
    };

    return new Promise<SafetyCheckResult>((resolve) => {
      const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      let settled = false;

      const finish = (res: SafetyCheckResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(res);
      };

      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        finish({
          decision: SafetyCheckDecision.DENY,
          reason: `External safety checker "${checkerConfig.name}" timed out after ${this.timeout}ms`,
        });
      }, this.timeout);

      child.stdout?.on('data', (chunk) => {
        stdout += String(chunk);
      });
      child.stderr?.on('data', (chunk) => {
        stderr += String(chunk);
      });
      child.once('error', (err) => {
        finish({
          decision: SafetyCheckDecision.DENY,
          reason: `External safety checker "${checkerConfig.name}" failed: ${err.message}`,
        });
      });
      child.once('close', (code) => {
        if (code !== 0) {
          finish({
            decision: SafetyCheckDecision.DENY,
            reason: `External safety checker "${checkerConfig.name}" exited with code ${code}: ${stderr.trim()}`,
          });
          return;
        }
        try {
          const parsed: unknown = JSON.parse(stdout.trim());
          if (isPlainObject(parsed)) {
            const decisionVal = parsed['decision'];
            const decision =
              typeof decisionVal === 'string'
                ? Object.values(SafetyCheckDecision).find(
                    (d) => d === decisionVal,
                  )
                : undefined;
            if (decision !== undefined) {
              const reasonVal = parsed['reason'];
              const errorVal = parsed['error'];
              if (decision === SafetyCheckDecision.ALLOW) {
                finish({
                  decision: SafetyCheckDecision.ALLOW,
                  ...(typeof reasonVal === 'string'
                    ? { reason: reasonVal }
                    : {}),
                  ...(typeof errorVal === 'string' ? { error: errorVal } : {}),
                });
                return;
              }
              finish({
                decision,
                reason:
                  typeof reasonVal === 'string'
                    ? reasonVal
                    : `External safety checker "${checkerConfig.name}" returned ${decision}.`,
              });
              return;
            }
          }
          finish({
            decision: SafetyCheckDecision.DENY,
            reason: `External safety checker "${checkerConfig.name}" returned invalid verdict payload.`,
          });
        } catch {
          finish({
            decision: SafetyCheckDecision.DENY,
            reason: `External safety checker "${checkerConfig.name}" returned non-JSON output.`,
          });
        }
      });

      child.stdin?.end(JSON.stringify(input));
    });
  }

  private async runInProcessChecker(
    toolCall: FunctionCall,
    checkerConfig: InProcessCheckerConfig,
  ): Promise<SafetyCheckResult> {
    try {
      const checker = this.registry.resolveInProcess(checkerConfig.name);
      const context = checkerConfig.required_context
        ? this.contextBuilder.buildMinimalContext(
            checkerConfig.required_context,
          )
        : this.contextBuilder.buildFullContext();

      const input: SafetyCheckInput = {
        protocolVersion: '1.0.0',
        toolCall,
        context,
        config: checkerConfig.config,
      };

      // In-process checkers can be async, but we'll also apply a timeout
      // for safety, in case of infinite loops or unexpected delays.
      return await this.executeWithTimeout(checker.check(input));
    } catch (error) {
      return {
        decision: SafetyCheckDecision.DENY,
        reason: `Failed to run in-process checker "${checkerConfig.name}": ${
          error instanceof Error ? error.message : String(error)
        }`,
      };
    }
  }

  /**
   * Executes a promise with a timeout.
   */
  private executeWithTimeout<T>(promise: Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      const timeoutHandle = setTimeout(() => {
        reject(new Error(`Checker timed out after ${this.timeout}ms`));
      }, this.timeout);

      promise
        .then(resolve)
        .catch(reject)
        .finally(() => {
          clearTimeout(timeoutHandle);
        });
    });
  }
}
