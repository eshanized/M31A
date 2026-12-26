/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import type { VerificationCategory } from '../services/taskShellPolicy.js';

export const VERIFICATION_RECIPE_SCHEMA_VERSION = 1 as const;
export const VERIFICATION_RECIPE_FILENAME = '.m31a/recipe.json';

export const VALID_VERIFICATION_CATEGORIES: readonly VerificationCategory[] = [
  'test',
  'build',
  'typecheck',
  'lint',
  'check',
] as const;

export type VerificationScope = 'targeted' | 'full';

export type VerificationProvenance =
  'override' | 'settings' | 'recipe-file' | 'manifest' | 'lockfile' | 'm31a-md';

export type VerificationConfidence = 'high' | 'medium' | 'low';

export type VerificationFramework =
  | 'vitest'
  | 'jest'
  | 'pytest'
  | 'go-test'
  | 'cargo-test'
  | 'tsc'
  | 'eslint'
  | 'ruff'
  | 'generic'
  | 'unknown';

export interface VerificationRecipeCommand {
  /** Stable identifier for this command within the recipe (e.g. `test:unit`, `typecheck`). */
  id: string;
  category: VerificationCategory;
  /** Proposed shell command string. Untrusted until evaluated by PolicyEngine. */
  command: string;
  /** Optional workspace-relative working directory (`.` for root). */
  cwd?: string;
  packageManager?: string;
  framework?: VerificationFramework;
  /** Human-readable provenance path/field (e.g. `package.json#scripts.test`). */
  source: string;
  provenance: VerificationProvenance;
  confidence: VerificationConfidence;
  /** Optional note explaining limitations, ambiguity, or why this command was chosen. */
  notes?: string;
}

export interface VerificationRecipe {
  schemaVersion: typeof VERIFICATION_RECIPE_SCHEMA_VERSION;
  workspaceRoot: string;
  packageManager?: string;
  commands: VerificationRecipeCommand[];
  ambiguities: string[];
  truncated: boolean;
  observedAt: string;
}

export interface VerificationCommandOverride {
  category: VerificationCategory;
  command: string;
  cwd?: string;
  framework?: VerificationFramework;
  id?: string;
  source?: string;
}

export interface VerificationDiscoveryOptions {
  /** Explicit overrides from settings or caller (highest precedence). */
  overrides?: readonly VerificationCommandOverride[];
  /** Maximum bytes read from any manifest/config/recipe file. */
  maxFileBytes?: number;
  /** Whether to scan root `M31A.md` for low-confidence command hints. */
  includeM31aMdHints?: boolean;
}

export interface VerificationFailureRecord {
  framework: VerificationFramework;
  file?: string;
  line?: number;
  column?: number;
  testName?: string;
  message: string;
  excerpt?: string;
  /** Stable short hash for deduplicating/escalating repeated failures (#344). */
  fingerprint: string;
}

export interface VerificationParseResult {
  framework: VerificationFramework;
  /** True when the parser extracted structured failure details (or exitCode === 0 with recognized output). */
  parsed: boolean;
  /** Strictly derived from exitCode === 0; never inferred from output text alone. */
  passed: boolean;
  exitCode: number | null;
  failureCount: number;
  failures: VerificationFailureRecord[];
  /** Bounded, redacted human/LLM-friendly summary string. */
  summary: string;
  /** Deterministic fingerprint of the primary failure (or exit code if unparsed). */
  primaryFingerprint?: string;
  rawTruncated: boolean;
}

export type TestSelectionStrategy =
  | 'native-changed'
  | 'native-related'
  | 'impact-static'
  | 'impact-mixed'
  | 'full-fallback';

export interface TestSelectionInput {
  recipe: VerificationRecipeCommand;
  /** Workspace-relative changed/target source file paths. */
  changedFiles?: readonly string[];
  /** Optional test entries from M31A Impact (`affectedTests`). */
  impactTests?: ReadonlyArray<{
    relativePath: string;
    isHeuristic: boolean;
    reason?: string;
  }>;
  /** Whether targeted selection was requested. */
  targeted: boolean;
  /** Optional language/framework coverage note (e.g. LCOV gap hint). */
  coverageHint?: string;
}

export interface TestSelectionResult {
  command: string;
  scope: VerificationScope;
  strategy: TestSelectionStrategy;
  selectedTests: string[];
  heuristicTests: string[];
  fallbackUsed: boolean;
  rationale: string;
  coverageHint?: string;
}

/**
 * Structured outcome attached by the `verify` tool so `TaskExecutionController`
 * can record scope, mutationEpoch, category, and failure fingerprint faithfully.
 */
export interface StructuredVerificationOutcome {
  command: string;
  categories: VerificationCategory[];
  scope: VerificationScope;
  mutationEpoch?: number;
  exitCode: number | null;
  passed: boolean;
  framework: VerificationFramework;
  failureCount: number;
  primaryFingerprint?: string;
  summary: string;
  failures: VerificationFailureRecord[];
  selectionStrategy?: TestSelectionStrategy;
  heuristicTests?: string[];
}
