/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { describe, expect, it } from 'vitest';
import { selectTargetedTestCommand } from './testSelection.js';
import type { VerificationRecipeCommand } from './types.js';

const vitestRecipe: VerificationRecipeCommand = {
  id: 'test',
  category: 'test',
  command: 'npm test',
  packageManager: 'npm',
  framework: 'vitest',
  source: 'package.json#scripts.test',
  provenance: 'manifest',
  confidence: 'high',
};

describe('selectTargetedTestCommand', () => {
  it('returns full recipe command when targeted is false', () => {
    const res = selectTargetedTestCommand({
      recipe: vitestRecipe,
      targeted: false,
    });
    expect(res.scope).toBe('full');
    expect(res.command).toBe('npm test');
    expect(res.fallbackUsed).toBe(false);
  });

  it('uses native vitest related / --changed when no Impact tests provided', () => {
    const related = selectTargetedTestCommand({
      recipe: vitestRecipe,
      targeted: true,
      changedFiles: ['src/math.ts'],
    });
    expect(related.scope).toBe('targeted');
    expect(related.strategy).toBe('native-related');
    expect(related.command).toBe('npx vitest related --run src/math.ts');

    const changed = selectTargetedTestCommand({
      recipe: vitestRecipe,
      targeted: true,
    });
    expect(changed.strategy).toBe('native-changed');
    expect(changed.command).toBe('npx vitest run --changed');
  });

  it('discloses heuristic Impact test matches explicitly', () => {
    const res = selectTargetedTestCommand({
      recipe: vitestRecipe,
      targeted: true,
      impactTests: [
        { relativePath: 'src/a.test.ts', isHeuristic: false },
        { relativePath: 'src/b.test.ts', isHeuristic: true },
      ],
    });
    expect(res.scope).toBe('targeted');
    expect(res.strategy).toBe('impact-mixed');
    expect(res.heuristicTests).toEqual(['src/b.test.ts']);
    expect(res.rationale).toContain('heuristic');
  });

  it('falls back safely to full suite for unsupported frameworks like go-test', () => {
    const goRecipe: VerificationRecipeCommand = {
      id: 'test',
      category: 'test',
      command: 'go test ./...',
      framework: 'go-test',
      source: 'go.mod',
      provenance: 'manifest',
      confidence: 'high',
    };
    const res = selectTargetedTestCommand({
      recipe: goRecipe,
      targeted: true,
      changedFiles: ['main.go'],
    });
    expect(res.scope).toBe('full');
    expect(res.strategy).toBe('full-fallback');
    expect(res.fallbackUsed).toBe(true);
    expect(res.command).toBe('go test ./...');
  });

  it('rejects unsafe path traversal and shell metacharacter arguments', () => {
    const res = selectTargetedTestCommand({
      recipe: vitestRecipe,
      targeted: true,
      changedFiles: ['../../etc/passwd', 'a.ts; rm -rf /', '-rf'],
    });
    expect(res.strategy).toBe('native-changed');
    expect(res.command).toBe('npx vitest run --changed');
  });
});
