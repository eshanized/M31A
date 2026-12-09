import { describe, it, expect, vi } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { loadConfig } from '../src/config.js';
import { processPullRequest } from '../src/lib/review.js';

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PRIVATE_KEY_PEM = privateKey.export({ type: 'pkcs8', format: 'pem' });
const noSleep = async () => {};

const PR = {
  owner: 'eshanized',
  repo: 'M31A',
  number: 157,
  title: 'feat(providers): add thing',
  body: 'Closes #156',
  draft: false,
  headSha: 'abc1234',
  installationId: 99,
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/**
 * Builds a fetchImpl routing GitHub + LLM URLs to canned responses and
 * records writes (comment POST/PATCH) for assertions.
 */
function makeFetch({ existingComments = [], diffStatus = 200 } = {}) {
  const writes = [];
  const fetchImpl = vi.fn(async (url, init = {}) => {
    const u = String(url);
    const method = init.method ?? 'GET';
    if (u.startsWith('https://api.github.com/app/installations/')) {
      return jsonResponse(
        {
          token: 'tok',
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        },
        201,
      );
    }
    if (u.startsWith('https://llm.test/')) {
      return jsonResponse({
        choices: [{ message: { content: '## Summary\nLooks good overall.' } }],
      });
    }
    if (u.includes('/pulls/157/files')) {
      return jsonResponse([
        { filename: 'src/feature.ts', additions: 20, deletions: 5 },
        { filename: 'src/feature.test.ts', additions: 30, deletions: 0 },
      ]);
    }
    if (
      u.includes('/pulls/157') &&
      (init.headers?.Accept ?? '').includes('diff')
    ) {
      if (diffStatus !== 200) {
        return new Response('boom', { status: diffStatus });
      }
      return new Response('+const answer = 42;', {
        status: 200,
        headers: { 'content-type': 'application/vnd.github.diff' },
      });
    }
    if (u.includes('/issues/157/comments') && method === 'GET') {
      return jsonResponse(existingComments);
    }
    if (u.includes('/issues/157/comments') && method === 'POST') {
      writes.push({ type: 'create', body: JSON.parse(init.body) });
      return jsonResponse({ id: 1001 }, 201);
    }
    if (u.includes('/issues/comments/') && method === 'PATCH') {
      writes.push({ type: 'update', body: JSON.parse(init.body) });
      return jsonResponse({ id: 1001 });
    }
    throw new Error(`unexpected fetch: ${method} ${u}`);
  });
  return { fetchImpl, writes };
}

function makeConfig(envOverrides = {}) {
  return loadConfig({
    QA_BOT_APP_ID: '1',
    QA_BOT_PRIVATE_KEY: PRIVATE_KEY_PEM,
    QA_BOT_WEBHOOK_SECRET: 'secret',
    ...envOverrides,
  });
}

describe('processPullRequest', () => {
  it('posts a deterministic review comment when AI is not configured', async () => {
    const { fetchImpl, writes } = makeFetch();
    const result = await processPullRequest(PR, {
      config: makeConfig(),
      fetchImpl,
      sleep: noSleep,
    });

    expect(result).toMatchObject({ files: 2, aiReview: false });
    expect(writes).toHaveLength(1);
    expect(writes[0].type).toBe('create');
    expect(writes[0].body.body).toContain('<!-- m31a-qa-bot -->');
    expect(writes[0].body.body).toContain('linked-issue');
    expect(writes[0].body.body).toContain('AI review is not configured');
  });

  it('updates the existing bot comment instead of duplicating on redelivery', async () => {
    const { fetchImpl, writes } = makeFetch({
      existingComments: [{ id: 555, body: '<!-- m31a-qa-bot -->\nold review' }],
    });
    await processPullRequest(PR, {
      config: makeConfig(),
      fetchImpl,
      sleep: noSleep,
    });

    expect(writes).toHaveLength(1);
    expect(writes[0].type).toBe('update');
  });

  it('includes the AI review section when an LLM is configured', async () => {
    const { fetchImpl, writes } = makeFetch();
    const config = makeConfig({
      QA_BOT_LLM_API_KEY: 'llm-key',
      QA_BOT_LLM_BASE_URL: 'https://llm.test/v1',
      QA_BOT_LLM_MODEL: 'test-model',
    });
    const result = await processPullRequest(PR, {
      config,
      fetchImpl,
      sleep: noSleep,
    });

    expect(result.aiReview).toBe(true);
    expect(writes[0].body.body).toContain('Looks good overall.');
  });

  it('still posts deterministic checks when the diff fetch fails', async () => {
    const { fetchImpl, writes } = makeFetch({ diffStatus: 500 });
    const result = await processPullRequest(PR, {
      config: makeConfig(),
      fetchImpl,
      sleep: noSleep,
    });

    expect(result.files).toBe(2);
    expect(writes).toHaveLength(1);
    expect(writes[0].body.body).toContain('<!-- m31a-qa-bot -->');
  });

  it('skips AI review for draft pull requests', async () => {
    const { fetchImpl, writes } = makeFetch();
    const config = makeConfig({
      QA_BOT_LLM_API_KEY: 'llm-key',
      QA_BOT_LLM_BASE_URL: 'https://llm.test/v1',
      QA_BOT_LLM_MODEL: 'test-model',
    });
    const result = await processPullRequest(
      { ...PR, draft: true },
      { config, fetchImpl, sleep: noSleep },
    );

    expect(result.aiReview).toBe(false);
    expect(writes[0].body.body).toContain(
      'Draft pull request: AI review skipped',
    );
  });
});
