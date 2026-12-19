/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import canonicalJson from 'json-stable-stringify';
import { getSafeGitEnv, isGitRepository } from '../utils/gitUtils.js';
import {
  hasBlockedPathSegment,
  isSubpath,
  resolveToRealPath,
} from '../utils/paths.js';
import { redactSecrets, sha256Hex } from './io.js';
import type { EngineeringRuntimeStore } from './runtimeStore.js';
import {
  getTaskExecutorIds,
  isValidationScopedToTask,
  type CanonicalTaskService,
} from './taskLifecycle.js';
import {
  ValidationEvidenceRecordSchema,
  type ValidationEvidenceRecord,
  type ValidationFingerprint,
  type ValidationOutcome,
} from './types.js';

export interface RunValidationCheckInput {
  checkName: string;
  command: string;
  args?: string[];
  method: ValidationEvidenceRecord['method'];
  taskId?: string;
  workPackageId?: string;
  milestoneId?: string;
  requirementIds?: string[];
  verifierId?: string;
  inputPaths?: string[];
  timeoutMs?: number;
  skipReason?: string;
  abortSignal?: AbortSignal;
}

export interface StaleValidationEntry {
  validationId: string;
  checkName: string;
  recordedDigest: string;
  currentDigest: string;
  changedFiles: string[];
}

export interface MilestoneCompletionReport {
  milestoneId: string;
  status: 'completed' | 'partially_completed' | 'blocked';
  readyToComplete: boolean;
  totalWorkPackages: number;
  verifiedWorkPackages: number;
  requirementCoverage: {
    totalRequirements: number;
    coveredRequirements: number;
    uncoveredRequirementIds: string[];
  };
  staleValidationIds: string[];
  failedOrIncompleteChecks: string[];
  blockers: string[];
  humanAcceptancePresent: boolean;
}

const DEFAULT_CONFIG_PATTERNS = [
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'eslint.config.js',
  'eslint.config.mjs',
  'vitest.config.ts',
  'vitest.config.js',
  'pyproject.toml',
  'Cargo.toml',
  'go.mod',
  'Makefile',
];

const MAX_OUTPUT_EXCERPT_CHARS = 8000;
/** Bounded grace between SIGTERM and SIGKILL escalation during termination. */
export const VALIDATION_KILL_GRACE_MS = 1000;

function terminateProcessTree(
  child: ReturnType<typeof spawn>,
  force: boolean,
): void {
  const pid = child.pid;
  if (pid === undefined) return;
  const signal = force ? 'SIGKILL' : 'SIGTERM';
  if (process.platform === 'win32') {
    // Windows has no reliable graceful group signal: taskkill without /F
    // fails for many console children and can orphan descendants. Force-
    // killing the whole tree (/T /F) is the bounded, reliable primitive.
    const args = ['/PID', String(pid), '/T', '/F'];
    try {
      const killer = spawn('taskkill', args, {
        stdio: 'ignore',
        windowsHide: true,
      });
      killer.on('error', () => {});
    } catch {
      // Fall through to direct kill below.
      try {
        child.kill(signal);
      } catch {
        /* already gone */
      }
    }
    return;
  }
  try {
    // Child was spawned detached: it leads its own process group, so a
    // negative pid signals the whole group, including descendants.
    process.kill(-pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      /* already gone */
    }
  }
}

function runProcess(
  command: string,
  args: string[] | undefined,
  cwd: string,
  timeoutMs: number,
  abortSignal?: AbortSignal,
): Promise<{
  exitCode: number | null;
  output: string;
  timedOut: boolean;
  aborted: boolean;
  spawnErrorCode?: string;
}> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let aborted = false;

    if (abortSignal?.aborted) {
      resolve({ exitCode: null, output: '', timedOut: false, aborted: true });
      return;
    }

    const useDirectArgs = Array.isArray(args);
    const child = useDirectArgs
      ? spawn(command, args, {
          cwd,
          shell: false,
          detached: process.platform !== 'win32',
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      : spawn(command, {
          cwd,
          shell: true,
          detached: process.platform !== 'win32',
          stdio: ['ignore', 'pipe', 'pipe'],
        });

    let settled = false;
    let terminating = false;
    let escalationTimer: NodeJS.Timeout | undefined;
    let hardTimer: NodeJS.Timeout | undefined;

    const finish = (result: {
      exitCode: number | null;
      output: string;
      timedOut: boolean;
      aborted: boolean;
      spawnErrorCode?: string;
    }) => {
      if (settled) return;
      settled = true;
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (escalationTimer) clearTimeout(escalationTimer);
      if (hardTimer) clearTimeout(hardTimer);
      abortSignal?.removeEventListener('abort', onAbort);
      resolve(result);
    };

    const beginTerminate = () => {
      if (terminating || settled) return;
      terminating = true;
      terminateProcessTree(child, false);
      escalationTimer = setTimeout(() => {
        terminateProcessTree(child, true);
        // Guaranteed bound: even if 'close' never fires (e.g. a descendant
        // holds stdio open), resolve after SIGKILL + one grace period.
        hardTimer = setTimeout(() => {
          child.stdout?.destroy();
          child.stderr?.destroy();
          finish({
            exitCode: null,
            output: `${stdout}\n${stderr}`.trim(),
            timedOut,
            aborted,
          });
        }, VALIDATION_KILL_GRACE_MS);
      }, VALIDATION_KILL_GRACE_MS);
    };

    const onAbort = () => {
      aborted = true;
      beginTerminate();
    };
    abortSignal?.addEventListener('abort', onAbort, { once: true });

    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      beginTerminate();
    }, timeoutMs);

    child.stdout?.on('data', (chunk: Buffer | string) => {
      stdout += chunk.toString();
      if (stdout.length > MAX_OUTPUT_EXCERPT_CHARS * 2) {
        stdout = stdout.slice(-MAX_OUTPUT_EXCERPT_CHARS * 2);
      }
    });

    child.stderr?.on('data', (chunk: Buffer | string) => {
      stderr += chunk.toString();
      if (stderr.length > MAX_OUTPUT_EXCERPT_CHARS * 2) {
        stderr = stderr.slice(-MAX_OUTPUT_EXCERPT_CHARS * 2);
      }
    });

    child.on('error', (error: NodeJS.ErrnoException) => {
      finish({
        exitCode: null,
        output: `${stdout}\n${stderr}\n${error.message}`.trim(),
        timedOut,
        aborted,
        spawnErrorCode: error.code,
      });
    });

    child.on('close', (code) => {
      finish({
        exitCode: code,
        output: `${stdout}\n${stderr}`.trim(),
        timedOut,
        aborted,
      });
    });
  });
}

async function getGitState(
  projectRoot: string,
): Promise<{ gitHead?: string; gitDirty: boolean }> {
  if (!isGitRepository(projectRoot)) {
    return { gitDirty: false };
  }
  const env = getSafeGitEnv();
  const runGit = (gitArgs: string[]) =>
    new Promise<{ code: number | null; stdout: string }>((resolve) => {
      const child = spawn('git', gitArgs, {
        cwd: projectRoot,
        env,
        shell: false,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      let out = '';
      child.stdout?.on('data', (d: Buffer | string) => {
        out += d.toString();
      });
      child.on('error', () => resolve({ code: 1, stdout: '' }));
      child.on('close', (code) => resolve({ code, stdout: out.trim() }));
    });

  const headRes = await runGit(['rev-parse', 'HEAD']);
  const statusRes = await runGit(['status', '--porcelain']);
  return {
    gitHead: headRes.code === 0 ? headRes.stdout : undefined,
    gitDirty: statusRes.stdout.length > 0,
  };
}

function collectFingerprintFiles(
  projectRoot: string,
  extraPaths: readonly string[],
): string[] {
  const realRoot = resolveToRealPath(projectRoot);
  const candidates = new Set<string>();

  for (const cfg of DEFAULT_CONFIG_PATTERNS) {
    const full = path.join(projectRoot, cfg);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      candidates.add(cfg);
    }
  }

  for (const extra of extraPaths) {
    const resolved = path.resolve(projectRoot, extra);
    if (!isSubpath(realRoot, resolveToRealPath(resolved))) {
      continue;
    }
    if (!fs.existsSync(resolved)) {
      candidates.add(path.relative(projectRoot, resolved).replace(/\\/g, '/'));
      continue;
    }
    const stat = fs.statSync(resolved);
    if (stat.isFile()) {
      candidates.add(path.relative(projectRoot, resolved).replace(/\\/g, '/'));
    } else if (stat.isDirectory()) {
      walkDir(resolved, projectRoot, candidates);
    }
  }

  // Also include project tests/ and src/ files when explicit extraPaths wasn't exhaustive
  if (extraPaths.length === 0) {
    for (const defaultDir of ['src', 'tests', 'test', 'packages']) {
      const fullDir = path.join(projectRoot, defaultDir);
      if (fs.existsSync(fullDir) && fs.statSync(fullDir).isDirectory()) {
        walkDir(fullDir, projectRoot, candidates);
      }
    }
  }

  // Never truncate: a partial fingerprint must never be treated as
  // complete evidence. Every discovered relevant file is fingerprinted.
  return [...candidates].sort();
}

function walkDir(dir: string, projectRoot: string, results: Set<string>): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    if (
      entry.name === '.git' ||
      entry.name === 'node_modules' ||
      entry.name === 'dist' ||
      entry.name === 'bundle' ||
      entry.name === 'coverage' ||
      entry.name === '.m31a'
    ) {
      continue;
    }
    const full = path.join(dir, entry.name);
    const rel = path.relative(projectRoot, full).replace(/\\/g, '/');
    if (hasBlockedPathSegment(rel)) continue;
    if (entry.isDirectory()) {
      walkDir(full, projectRoot, results);
    } else if (entry.isFile()) {
      results.add(rel);
    }
  }
}

export class ValidationService {
  constructor(
    private readonly projectRoot: string,
    private readonly runtimeStore: EngineeringRuntimeStore,
    private readonly taskService: CanonicalTaskService,
    /**
     * Trusted source of the executing principal identity (e.g. the M31A
     * session id from Config). When configured, runCheck binds evidence to
     * it instead of any caller/model-supplied verifier string.
     */
    private readonly verifierIdProvider?: () => string,
  ) {
    // Authoritative freshness gate for direct verified transitions.
    this.taskService.setEvidenceFreshnessChecker(
      async (record) => !(await this.checkValidationStaleness(record)).stale,
    );
  }

  async computeFingerprint(
    inputPaths: readonly string[] = [],
  ): Promise<ValidationFingerprint> {
    const gitState = await getGitState(this.projectRoot);
    const files = collectFingerprintFiles(this.projectRoot, inputPaths);

    const inputFiles: Array<{ path: string; sha256: string }> = [];
    for (const relPath of files) {
      const abs = path.join(this.projectRoot, relPath);
      if (!fs.existsSync(abs)) {
        inputFiles.push({ path: relPath, sha256: 'MISSING' });
        continue;
      }
      const content = await fs.promises.readFile(abs);
      inputFiles.push({ path: relPath, sha256: sha256Hex(content) });
    }

    const digestPayload = canonicalJson({
      gitHead: gitState.gitHead ?? null,
      gitDirty: gitState.gitDirty,
      inputFiles,
    });

    return {
      algorithm: 'sha256',
      digest: sha256Hex(digestPayload!),
      ...(gitState.gitHead ? { gitHead: gitState.gitHead } : {}),
      gitDirty: gitState.gitDirty,
      inputFiles,
      truncated: false,
      totalFileCount: inputFiles.length,
      computedAt: new Date().toISOString(),
    };
  }

  async runCheck(
    input: RunValidationCheckInput,
  ): Promise<ValidationEvidenceRecord> {
    const state = await this.runtimeStore.load();
    const task = input.taskId ? state.tasks[input.taskId] : undefined;
    const wp = input.workPackageId
      ? state.workPackages[input.workPackageId]
      : task
        ? state.workPackages[task.workPackageId]
        : undefined;

    const effectiveInputPaths = [
      ...(input.inputPaths ?? []),
      ...(task?.ownedPaths ?? []),
      ...(wp?.ownedPaths ?? []),
    ];

    const fingerprint = await this.computeFingerprint(effectiveInputPaths);
    // Provenance: an explicit identity is only honored from trusted
    // service-internal callers; the model-facing tool never forwards one,
    // so evidence is bound to the configured trusted principal instead.
    const verifierId =
      input.verifierId ??
      this.verifierIdProvider?.() ??
      'm31a-independent-verifier';

    let exitCode: number | null = null;
    let outcome: ValidationOutcome;
    let rawOutput = '';

    if (input.skipReason) {
      outcome = 'skipped';
      rawOutput = `Skipped: ${input.skipReason}`;
    } else {
      const execRes = await runProcess(
        input.command,
        input.args,
        this.projectRoot,
        input.timeoutMs ?? 60_000,
        input.abortSignal,
      );
      exitCode = execRes.exitCode;
      rawOutput = execRes.output;
      if (execRes.aborted) {
        outcome = 'cancelled';
      } else if (execRes.spawnErrorCode === 'ENOENT') {
        outcome = 'unavailable';
      } else if (execRes.timedOut) {
        outcome = 'inconclusive';
      } else if (execRes.exitCode === 0) {
        outcome = 'passed';
      } else if (execRes.exitCode === null) {
        outcome = 'inconclusive';
      } else {
        outcome = 'failed';
      }
    }

    const sanitizedOutput = redactSecrets(rawOutput).slice(
      -MAX_OUTPUT_EXCERPT_CHARS,
    );
    const now = new Date().toISOString();
    let record!: ValidationEvidenceRecord;

    await this.runtimeStore.update((draft) => {
      draft.counters.validation += 1;
      const id = `VAL-${String(draft.counters.validation).padStart(4, '0')}`;
      const requirementIds =
        input.requirementIds ??
        task?.requirementIds ??
        (wp
          ? [...wp.productRequirementIds, ...wp.technicalRequirementIds]
          : []);

      record = ValidationEvidenceRecordSchema.parse({
        id,
        taskId: input.taskId,
        workPackageId: input.workPackageId ?? task?.workPackageId,
        milestoneId: input.milestoneId ?? wp?.milestoneId,
        requirementIds,
        checkName: input.checkName,
        command: input.args
          ? `${input.command} ${input.args.join(' ')}`
          : input.command,
        method: input.method,
        exitCode,
        outcome,
        outputExcerpt: sanitizedOutput,
        environment: {
          nodeVersion: process.version,
          platform: process.platform,
          cwd: this.projectRoot,
          verifierId,
        },
        fingerprint,
        timestamp: now,
      });

      draft.validations[id] = record;

      if (input.taskId && draft.tasks[input.taskId]) {
        const targetTask = draft.tasks[input.taskId];
        if (!targetTask.validationIds.includes(id)) {
          targetTask.validationIds.push(id);
          targetTask.updatedAt = now;
        }
      }
    });

    return record;
  }

  async verifyTaskWithEvidence(
    taskId: string,
    verifierId: string,
  ): Promise<{
    verified: boolean;
    taskStatus: string;
    staleValidationIds: string[];
    reason: string;
  }> {
    const state = await this.runtimeStore.load();
    const task = state.tasks[taskId];
    if (!task) {
      throw new Error(`Canonical task '${taskId}' not found.`);
    }
    const executorIds = getTaskExecutorIds(task);
    if (executorIds.has(verifierId)) {
      throw new Error(
        `Independent verification violated: verifier '${verifierId}' cannot be the same as task executor '${task.assignee}'.`,
      );
    }

    // Task-scoped evidence for a different task never counts here;
    // Work-Package-scoped records (no taskId) intentionally do.
    const candidates = Object.values(state.validations).filter((v) =>
      isValidationScopedToTask(v, task),
    );
    const staleValidationIds: string[] = [];
    const freshPassingIds: string[] = [];
    const failedChecks: string[] = [];
    const executorProducedIds: string[] = [];

    for (const val of candidates) {
      // Provenance: evidence produced by the task executor cannot satisfy
      // independent verification, regardless of the identity claimed now.
      if (executorIds.has(val.environment.verifierId)) {
        executorProducedIds.push(val.id);
        continue;
      }
      const staleInfo = await this.checkValidationStaleness(val);
      if (staleInfo.stale) {
        staleValidationIds.push(val.id);
        continue;
      }
      if (val.outcome === 'passed') {
        freshPassingIds.push(val.id);
      } else if (
        val.outcome === 'failed' ||
        val.outcome === 'unavailable' ||
        val.outcome === 'inconclusive' ||
        val.outcome === 'cancelled'
      ) {
        failedChecks.push(`${val.id}:${val.outcome}`);
      }
    }

    if (failedChecks.length > 0) {
      return {
        verified: false,
        taskStatus: task.status,
        staleValidationIds,
        reason: `Verification blocked by non-passing check(s): ${failedChecks.join(', ')}.`,
      };
    }

    if (freshPassingIds.length === 0) {
      return {
        verified: false,
        taskStatus: task.status,
        staleValidationIds,
        reason:
          staleValidationIds.length > 0
            ? `All prior validation evidence is stale (${staleValidationIds.join(', ')}); re-run validation.`
            : executorProducedIds.length > 0
              ? `All passing validation evidence was produced by the task executor (${executorProducedIds.join(', ')}); independent verification evidence is required.`
              : 'No passing validation evidence recorded for this task.',
      };
    }

    const updated = await this.taskService.transitionTask(taskId, 'verified', {
      validationIds: freshPassingIds,
      verifierId,
      completionEvidence: freshPassingIds.map(
        (id) => `Verified by ${verifierId} via ${id}`,
      ),
    });

    // Recompute Work Package verification from ALL of its tasks: the WP
    // (and its acceptance criteria) is verified only when every task is
    // verified/completed with its own fresh, independent evidence.
    const refreshed = await this.runtimeStore.load();
    const wpTasks = Object.values(refreshed.tasks).filter(
      (t) => t.workPackageId === updated.workPackageId,
    );
    let allTasksVerified = wpTasks.length > 0;
    for (const t of wpTasks) {
      if (t.status !== 'verified' && t.status !== 'completed') {
        allTasksVerified = false;
        break;
      }
      const tExecutorIds = getTaskExecutorIds(t);
      const tCandidates = Object.values(refreshed.validations).filter(
        (v) =>
          isValidationScopedToTask(v, t) &&
          v.outcome === 'passed' &&
          !tExecutorIds.has(v.environment.verifierId),
      );
      let hasFresh = false;
      for (const v of tCandidates) {
        if (!(await this.checkValidationStaleness(v)).stale) {
          hasFresh = true;
          break;
        }
      }
      if (!hasFresh) {
        allTasksVerified = false;
        break;
      }
    }

    await this.runtimeStore.update((draft) => {
      const wp = draft.workPackages[updated.workPackageId];
      if (wp) {
        if (allTasksVerified) {
          for (const ac of wp.acceptanceCriteria) {
            ac.status = 'verified';
          }
          wp.status = 'verified';
        } else if (wp.status === 'verified') {
          wp.status = 'needs_review';
          for (const ac of wp.acceptanceCriteria) {
            if (ac.status === 'verified') {
              ac.status = 'unverified';
            }
          }
        }
        wp.updatedAt = new Date().toISOString();
      }
    });

    return {
      verified: true,
      taskStatus: updated.status,
      staleValidationIds,
      reason: `Verified using fresh validation evidence: ${freshPassingIds.join(', ')}.`,
    };
  }

  async checkValidationStaleness(record: ValidationEvidenceRecord): Promise<{
    stale: boolean;
    currentDigest: string;
    changedFiles: string[];
  }> {
    const trackedPaths = record.fingerprint.inputFiles.map((f) => f.path);
    const currentFp = await this.computeFingerprint(trackedPaths);

    const oldMap = new Map(
      record.fingerprint.inputFiles.map((f) => [f.path, f.sha256]),
    );
    const newMap = new Map(currentFp.inputFiles.map((f) => [f.path, f.sha256]));
    const allPaths = new Set([...oldMap.keys(), ...newMap.keys()]);
    const changedFiles = [...allPaths]
      .filter((p) => oldMap.get(p) !== newMap.get(p))
      .sort();

    // Incomplete fingerprints (including legacy records that predate the
    // completeness flag) can never be treated as fresh evidence.
    if (record.fingerprint.truncated) {
      return {
        stale: true,
        currentDigest: currentFp.digest,
        changedFiles,
      };
    }

    if (currentFp.digest === record.fingerprint.digest) {
      return {
        stale: false,
        currentDigest: currentFp.digest,
        changedFiles: [],
      };
    }

    return {
      stale: true,
      currentDigest: currentFp.digest,
      changedFiles,
    };
  }

  async listStaleValidations(): Promise<StaleValidationEntry[]> {
    const state = await this.runtimeStore.load();
    const stale: StaleValidationEntry[] = [];
    for (const val of Object.values(state.validations)) {
      const res = await this.checkValidationStaleness(val);
      if (res.stale) {
        stale.push({
          validationId: val.id,
          checkName: val.checkName,
          recordedDigest: val.fingerprint.digest,
          currentDigest: res.currentDigest,
          changedFiles: res.changedFiles,
        });
      }
    }
    return stale;
  }

  async evaluateMilestoneCompletion(
    milestoneId: string,
  ): Promise<MilestoneCompletionReport> {
    const state = await this.runtimeStore.load();
    const milestone = state.milestones[milestoneId];
    if (!milestone) {
      throw new Error(`Milestone '${milestoneId}' not found.`);
    }

    const blockers: string[] = [];
    const staleValidationIds: string[] = [];
    const failedOrIncompleteChecks: string[] = [];

    for (const depMsId of milestone.dependsOnMilestoneIds) {
      const depMs = state.milestones[depMsId];
      if (!depMs || depMs.status !== 'completed') {
        blockers.push(
          `Prerequisite milestone '${depMsId}' is '${depMs?.status ?? 'missing'}'.`,
        );
      }
    }

    const wps = milestone.workPackageIds
      .map((id) => state.workPackages[id])
      .filter((w): w is NonNullable<typeof w> => w !== undefined);

    if (wps.length === 0) {
      blockers.push(`Milestone '${milestoneId}' has no Work Packages.`);
    }

    let verifiedWorkPackages = 0;
    const coveredRequirements = new Set<string>();

    for (const wp of wps) {
      for (const r of [
        ...wp.productRequirementIds,
        ...wp.technicalRequirementIds,
      ]) {
        coveredRequirements.add(r);
      }

      const wpTasks = Object.values(state.tasks).filter(
        (t) => t.workPackageId === wp.id,
      );
      const wpValidations = Object.values(state.validations).filter(
        (v) => v.workPackageId === wp.id || v.milestoneId === milestoneId,
      );

      let hasFreshPassing = false;
      for (const val of wpValidations) {
        const staleCheck = await this.checkValidationStaleness(val);
        if (staleCheck.stale) {
          staleValidationIds.push(val.id);
          continue;
        }
        if (val.outcome === 'passed') {
          hasFreshPassing = true;
        } else {
          failedOrIncompleteChecks.push(`${val.id}:${val.outcome}`);
        }
      }

      const allTasksDone =
        wpTasks.length > 0 &&
        wpTasks.every(
          (t) => t.status === 'verified' || t.status === 'completed',
        );

      if (!allTasksDone) {
        blockers.push(
          `Work Package '${wp.id}' has incomplete tasks (${
            wpTasks
              .filter(
                (t) => t.status !== 'verified' && t.status !== 'completed',
              )
              .map((t) => `${t.id}:${t.status}`)
              .join(', ') || 'none created'
          }).`,
        );
      } else if (!hasFreshPassing) {
        blockers.push(
          `Work Package '${wp.id}' lacks fresh passing validation evidence.`,
        );
      } else if (wp.status === 'rejected') {
        blockers.push(`Work Package '${wp.id}' was rejected in acceptance.`);
      } else {
        verifiedWorkPackages += 1;
      }
    }

    const uncoveredRequirementIds = milestone.requirementIds.filter(
      (id) => !coveredRequirements.has(id),
    );
    if (uncoveredRequirementIds.length > 0) {
      blockers.push(
        `Milestone requirements not covered by any Work Package: ${uncoveredRequirementIds.join(', ')}.`,
      );
    }

    if (milestone.risks.length > 0 && failedOrIncompleteChecks.length > 0) {
      blockers.push(
        `Non-passing checks remain (${failedOrIncompleteChecks.join(', ')}).`,
      );
    }

    const humanAcceptancePresent = state.acceptances.some(
      (a) =>
        a.targetKind === 'milestone' &&
        a.targetId === milestoneId &&
        a.decision === 'accepted',
    );
    if (milestone.requiresHumanAcceptance && !humanAcceptancePresent) {
      blockers.push(
        `Milestone '${milestoneId}' requires explicit human acceptance.`,
      );
    }

    const readyToComplete = blockers.length === 0;
    const status: MilestoneCompletionReport['status'] = readyToComplete
      ? 'completed'
      : verifiedWorkPackages > 0
        ? 'partially_completed'
        : 'blocked';

    return {
      milestoneId,
      status,
      readyToComplete,
      totalWorkPackages: wps.length,
      verifiedWorkPackages,
      requirementCoverage: {
        totalRequirements: milestone.requirementIds.length,
        coveredRequirements:
          milestone.requirementIds.length - uncoveredRequirementIds.length,
        uncoveredRequirementIds,
      },
      staleValidationIds: [...new Set(staleValidationIds)],
      failedOrIncompleteChecks: [...new Set(failedOrIncompleteChecks)],
      blockers,
      humanAcceptancePresent,
    };
  }
}
