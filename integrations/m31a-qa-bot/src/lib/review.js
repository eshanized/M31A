import { GitHubAppAuth } from './github/auth.js';
import { GitHubClient } from './github/client.js';
import { runDeterministicChecks } from './checks.js';
import { requestAiReview } from './llm.js';

export const COMMENT_MARKER = '<!-- m31a-qa-bot -->';

function log(stage, fields = {}) {
  console.log(JSON.stringify({ stage, ...fields }));
}

export function buildReviewComment({
  checks,
  aiReview,
  aiEnabled,
  draft,
  headSha,
}) {
  const lines = [
    COMMENT_MARKER,
    '## M31A QA Bot',
    '',
    ...checks.map(
      (c) => `- [${c.status === 'pass' ? 'x' : '!'}] **${c.id}**: ${c.message}`,
    ),
    '',
  ];
  if (draft) {
    lines.push(
      'Draft pull request: AI review skipped; deterministic checks only.',
      '',
    );
  } else if (aiReview) {
    lines.push('## AI review', '', aiReview.trim(), '');
  } else if (aiEnabled) {
    lines.push('AI review could not be completed for this revision.', '');
  } else {
    lines.push(
      'AI review is not configured for this bot (set QA_BOT_LLM_* to enable).',
      '',
    );
  }
  lines.push(
    `_Reviewed ${headSha ? `\`${String(headSha).slice(0, 7)}\`` : 'this revision'} · m31a-qa-bot_`,
  );
  return lines.join('\n');
}

/**
 * Posts (or updates) the bot's single review comment on a pull request.
 * Upserting by marker makes webhook redeliveries idempotent.
 */
export async function upsertReviewComment(
  client,
  owner,
  repo,
  pullNumber,
  body,
) {
  const comments = await client.listIssueComments(owner, repo, pullNumber);
  const existing = comments.find(
    (c) => typeof c.body === 'string' && c.body.includes(COMMENT_MARKER),
  );
  if (existing) {
    return client.updateIssueComment(owner, repo, existing.id, body);
  }
  return client.createIssueComment(owner, repo, pullNumber, body);
}

/**
 * Full review flow for one pull_request event. All network stages are
 * retried inside the GitHub client / LLM helper; a diff-fetch failure
 * degrades to a file-list-only review instead of aborting.
 *
 * @param {{ owner: string, repo: string, number: number, title: string, body?: string | null, draft?: boolean, headSha?: string, installationId: string | number }} pullRequest
 * @param {{ config: ReturnType<import('../config.js').loadConfig>, fetchImpl?: typeof fetch, sleep?: (ms: number) => Promise<void>, auth?: GitHubAppAuth, client?: GitHubClient }} deps
 */
export async function processPullRequest(pullRequest, deps) {
  const { config } = deps;
  const auth =
    deps.auth ??
    new GitHubAppAuth({
      appId: config.appId,
      privateKey: config.privateKey,
      fetchImpl: deps.fetchImpl ?? fetch,
      sleep: deps.sleep,
    });
  const client =
    deps.client ??
    new GitHubClient({
      getToken: (installationId) => auth.getToken(installationId),
      installationId: pullRequest.installationId,
      fetchImpl: deps.fetchImpl ?? fetch,
      sleep: deps.sleep,
    });
  const { owner, repo, number } = pullRequest;

  log('review.start', { owner, repo, number });

  const files = await client.listPullRequestFiles(owner, repo, number);
  log('review.files', { owner, repo, number, fileCount: files.length });

  let diff = '';
  try {
    diff = await client.getPullRequestDiff(owner, repo, number);
  } catch (error) {
    console.warn(
      JSON.stringify({
        stage: 'review.diff.failed',
        owner,
        repo,
        number,
        error: String(error?.message ?? error),
      }),
    );
  }

  const checks = runDeterministicChecks({
    title: pullRequest.title,
    body: pullRequest.body,
    files,
    diff,
  });

  const aiReview = pullRequest.draft
    ? null
    : await requestAiReview(
        config.llm,
        {
          title: pullRequest.title,
          body: pullRequest.body,
          diff,
          maxDiffChars: config.maxDiffChars,
        },
        { fetchImpl: deps.fetchImpl ?? fetch, sleep: deps.sleep },
      );

  const body = buildReviewComment({
    checks,
    aiReview,
    aiEnabled: config.llm.enabled,
    draft: Boolean(pullRequest.draft),
    headSha: pullRequest.headSha,
  });

  await upsertReviewComment(client, owner, repo, number, body);
  log('review.done', { owner, repo, number, aiReview: Boolean(aiReview) });
  return {
    files: files.length,
    checks: checks.length,
    aiReview: Boolean(aiReview),
  };
}
