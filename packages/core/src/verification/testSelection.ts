/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as path from 'node:path';
import type { TestSelectionInput, TestSelectionResult } from './types.js';

const MAX_TARGET_FILES = 20;

function isSafeRelativeArg(filePath: string): boolean {
  if (!filePath || filePath.length > 260) return false;
  if (filePath.includes('\0') || filePath.startsWith('-')) return false;
  if (/[\n\r;|&`$<>]/.test(filePath)) return false;
  if (path.isAbsolute(filePath)) return false;
  const normalized = path.posix.normalize(filePath.replace(/\\/g, '/'));
  return normalized !== '..' && !normalized.startsWith('../');
}

function quoteShellArg(value: string): string {
  if (/^[a-zA-Z0-9._/:@-]+$/.test(value)) {
    return value;
  }
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/**
 * Selects targeted test commands by preferring native runner flags
 * (`vitest related`, `vitest run --changed`, `jest --findRelatedTests`)
 * and complementing them with M31A Impact test associations.
 *
 * Falls back safely to the full recipe command with explicit disclosure when
 * selection is unsupported (e.g. Go/Rust today) or yields no safe targets.
 */
export function selectTargetedTestCommand(
  input: TestSelectionInput,
): TestSelectionResult {
  const { recipe, targeted, coverageHint } = input;

  if (!targeted) {
    return {
      command: recipe.command,
      scope: 'full',
      strategy: 'full-fallback',
      selectedTests: [],
      heuristicTests: [],
      fallbackUsed: false,
      rationale: 'Full verification suite requested.',
      coverageHint,
    };
  }

  const changedFiles = (input.changedFiles ?? [])
    .map((f) => f.replace(/\\/g, '/'))
    .filter(isSafeRelativeArg)
    .slice(0, MAX_TARGET_FILES);

  const staticTests = (input.impactTests ?? [])
    .filter((t) => !t.isHeuristic && isSafeRelativeArg(t.relativePath))
    .map((t) => t.relativePath.replace(/\\/g, '/'));
  const heuristicTests = (input.impactTests ?? [])
    .filter((t) => t.isHeuristic && isSafeRelativeArg(t.relativePath))
    .map((t) => t.relativePath.replace(/\\/g, '/'));
  const combinedTests = [...new Set([...staticTests, ...heuristicTests])].slice(
    0,
    MAX_TARGET_FILES,
  );

  // Prefer native runner delta flags for Vitest and Jest (fast module graphs).
  if (recipe.framework === 'vitest') {
    const pmPrefix =
      recipe.packageManager === 'pnpm'
        ? 'pnpm exec vitest'
        : recipe.packageManager === 'yarn'
          ? 'yarn vitest'
          : recipe.packageManager === 'bun'
            ? 'bunx vitest'
            : 'npx vitest';
    if (combinedTests.length > 0) {
      return {
        command: `${pmPrefix} run ${combinedTests.map(quoteShellArg).join(' ')}`,
        scope: 'targeted',
        strategy: heuristicTests.length > 0 ? 'impact-mixed' : 'impact-static',
        selectedTests: combinedTests,
        heuristicTests,
        fallbackUsed: false,
        rationale:
          heuristicTests.length > 0
            ? `Selected ${combinedTests.length} Vitest file(s) via Impact (${staticTests.length} static, ${heuristicTests.length} heuristic naming match — may be incomplete).`
            : `Selected ${combinedTests.length} Vitest file(s) via static Impact edges.`,
        coverageHint,
      };
    }
    if (changedFiles.length > 0) {
      return {
        command: `${pmPrefix} related --run ${changedFiles.map(quoteShellArg).join(' ')}`,
        scope: 'targeted',
        strategy: 'native-related',
        selectedTests: changedFiles,
        heuristicTests: [],
        fallbackUsed: false,
        rationale: `Using native \`vitest related --run\` for ${changedFiles.length} file(s). Static module graph may miss dynamic imports.`,
        coverageHint,
      };
    }
    return {
      command: `${pmPrefix} run --changed`,
      scope: 'targeted',
      strategy: 'native-changed',
      selectedTests: [],
      heuristicTests: [],
      fallbackUsed: false,
      rationale:
        'Using native `vitest run --changed` against working-tree changes. Static module graph may miss dynamic imports.',
      coverageHint,
    };
  }

  if (recipe.framework === 'jest') {
    const pmPrefix =
      recipe.packageManager === 'pnpm'
        ? 'pnpm exec jest'
        : recipe.packageManager === 'yarn'
          ? 'yarn jest'
          : recipe.packageManager === 'bun'
            ? 'bunx jest'
            : 'npx jest';
    if (combinedTests.length > 0) {
      return {
        command: `${pmPrefix} ${combinedTests.map(quoteShellArg).join(' ')}`,
        scope: 'targeted',
        strategy: heuristicTests.length > 0 ? 'impact-mixed' : 'impact-static',
        selectedTests: combinedTests,
        heuristicTests,
        fallbackUsed: false,
        rationale:
          heuristicTests.length > 0
            ? `Selected ${combinedTests.length} Jest file(s) via Impact (${staticTests.length} static, ${heuristicTests.length} heuristic naming match — may be incomplete).`
            : `Selected ${combinedTests.length} Jest file(s) via static Impact edges.`,
        coverageHint,
      };
    }
    if (changedFiles.length > 0) {
      return {
        command: `${pmPrefix} --findRelatedTests ${changedFiles.map(quoteShellArg).join(' ')}`,
        scope: 'targeted',
        strategy: 'native-related',
        selectedTests: changedFiles,
        heuristicTests: [],
        fallbackUsed: false,
        rationale: `Using native \`jest --findRelatedTests\` for ${changedFiles.length} file(s).`,
        coverageHint,
      };
    }
    return {
      command: `${pmPrefix} --onlyChanged`,
      scope: 'targeted',
      strategy: 'native-changed',
      selectedTests: [],
      heuristicTests: [],
      fallbackUsed: false,
      rationale:
        'Using native `jest --onlyChanged` against working-tree changes.',
      coverageHint,
    };
  }

  if (recipe.framework === 'pytest' && combinedTests.length > 0) {
    return {
      command: `${recipe.command} ${combinedTests.map(quoteShellArg).join(' ')}`,
      scope: 'targeted',
      strategy: heuristicTests.length > 0 ? 'impact-mixed' : 'impact-static',
      selectedTests: combinedTests,
      heuristicTests,
      fallbackUsed: false,
      rationale:
        heuristicTests.length > 0
          ? `Selected ${combinedTests.length} pytest file(s) via Impact (${staticTests.length} static, ${heuristicTests.length} heuristic naming match — may be incomplete).`
          : `Selected ${combinedTests.length} pytest file(s) via static Impact edges.`,
      coverageHint,
    };
  }

  return {
    command: recipe.command,
    scope: 'full',
    strategy: 'full-fallback',
    selectedTests: [],
    heuristicTests: [],
    fallbackUsed: true,
    rationale: `No targeted selector available for framework "${recipe.framework ?? 'unknown'}"; falling back to full suite.`,
    coverageHint,
  };
}
