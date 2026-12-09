import { describe, it, expect } from 'vitest';
import { runDeterministicChecks } from '../src/lib/checks.js';

const goodFiles = [
  { filename: 'src/feature.ts', additions: 20, deletions: 5 },
  { filename: 'src/feature.test.ts', additions: 30, deletions: 0 },
];

describe('runDeterministicChecks', () => {
  it('passes all checks for a well-formed PR', () => {
    const checks = runDeterministicChecks({
      title: 'feat(core): add thing',
      body: 'Implements the thing.\n\nFixes #42',
      files: goodFiles,
      diff: '+const answer = 42;',
    });
    expect(checks.every((c) => c.status === 'pass')).toBe(true);
    expect(checks.map((c) => c.id)).toEqual([
      'linked-issue',
      'conventional-title',
      'tests-changed',
      'pr-size',
      'leftovers',
    ]);
  });

  it('warns on missing issue reference, bad title, and no tests', () => {
    const checks = runDeterministicChecks({
      title: 'update stuff',
      body: 'no reference here',
      files: [{ filename: 'src/a.ts', additions: 1, deletions: 1 }],
      diff: '',
    });
    const byId = Object.fromEntries(checks.map((c) => [c.id, c.status]));
    expect(byId['linked-issue']).toBe('warn');
    expect(byId['conventional-title']).toBe('warn');
    expect(byId['tests-changed']).toBe('warn');
    expect(byId['pr-size']).toBe('pass');
    expect(byId['leftovers']).toBe('pass');
  });

  it('warns on oversized PRs and leftover markers in added lines only', () => {
    const checks = runDeterministicChecks({
      title: 'feat: big',
      body: 'Refs #7',
      files: [{ filename: 'src/big.test.ts', additions: 900, deletions: 100 }],
      diff: [
        '+++ b/src/big.ts',
        '+console.log("debug");',
        '-console.log("removed, fine");',
        '+// TODO: clean this up',
      ].join('\n'),
    });
    const byId = Object.fromEntries(checks.map((c) => [c.id, c.status]));
    expect(byId['pr-size']).toBe('warn');
    expect(byId['leftovers']).toBe('warn');
    const leftovers = checks.find((c) => c.id === 'leftovers');
    expect(leftovers.message).toContain('console.log');
    expect(leftovers.message).not.toContain('removed, fine');
  });
});
