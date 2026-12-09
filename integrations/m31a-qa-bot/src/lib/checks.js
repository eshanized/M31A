/**
 * Deterministic QA checks. These run without any AI provider and give
 * every reviewed PR a useful baseline comment even when AI review is
 * not configured.
 */

const CONVENTIONAL_TITLE =
  /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([\w\s/-]+\))?!?:\s.+/;
const ISSUE_REFERENCE = /#\d+/;
const LEFTOVER_PATTERN = /\b(console\.log|debugger\s*;|TODO\b|FIXME\b)/;
const LARGE_PR_CHANGED_LINES = 800;

/**
 * @param {{ title: string, body?: string | null, files?: Array<{ filename: string, additions?: number, deletions?: number }>, diff?: string }} input
 * @returns {Array<{ id: string, status: 'pass' | 'warn', message: string }>}
 */
export function runDeterministicChecks({ title, body, files = [], diff = '' }) {
  const checks = [];

  checks.push({
    id: 'linked-issue',
    status: ISSUE_REFERENCE.test(body ?? '') ? 'pass' : 'warn',
    message: ISSUE_REFERENCE.test(body ?? '')
      ? 'Pull request description references an issue.'
      : 'No issue reference (#123) found in the pull request description.',
  });

  checks.push({
    id: 'conventional-title',
    status: CONVENTIONAL_TITLE.test(title ?? '') ? 'pass' : 'warn',
    message: CONVENTIONAL_TITLE.test(title ?? '')
      ? 'Title follows Conventional Commits.'
      : 'Title does not follow Conventional Commits (type(scope): summary).',
  });

  const hasTests = files.some(
    (f) => /\.test\./.test(f.filename) || /(^|\/)tests?\//.test(f.filename),
  );
  checks.push({
    id: 'tests-changed',
    status: hasTests ? 'pass' : 'warn',
    message: hasTests
      ? 'Test files are included in this change.'
      : 'No test files are changed in this pull request.',
  });

  const changedLines = files.reduce(
    (sum, f) => sum + (f.additions ?? 0) + (f.deletions ?? 0),
    0,
  );
  checks.push({
    id: 'pr-size',
    status: changedLines > LARGE_PR_CHANGED_LINES ? 'warn' : 'pass',
    message:
      changedLines > LARGE_PR_CHANGED_LINES
        ? `Large change (${changedLines} changed lines); consider splitting.`
        : `Change size is manageable (${changedLines} changed lines).`,
  });

  const leftovers = [];
  for (const line of diff.split('\n')) {
    if (!line.startsWith('+') || line.startsWith('+++')) continue;
    if (LEFTOVER_PATTERN.test(line)) {
      leftovers.push(line.slice(0, 120));
      if (leftovers.length >= 5) break;
    }
  }
  checks.push({
    id: 'leftovers',
    status: leftovers.length > 0 ? 'warn' : 'pass',
    message:
      leftovers.length > 0
        ? `Possible leftovers in added lines: ${leftovers.join(' | ')}`
        : 'No console.log/debugger/TODO/FIXME leftovers in added lines.',
  });

  return checks;
}
