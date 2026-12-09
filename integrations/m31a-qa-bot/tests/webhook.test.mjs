import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import {
  verifyWebhookSignature,
  routePullRequestEvent,
} from '../src/lib/webhook.js';

const SECRET = 'test-secret';

function sign(body) {
  return 'sha256=' + createHmac('sha256', SECRET).update(body).digest('hex');
}

describe('verifyWebhookSignature', () => {
  it('accepts a correctly signed body', () => {
    const body = Buffer.from('{"action":"opened"}');
    expect(verifyWebhookSignature(sign(body), body, SECRET)).toBe(true);
  });

  it('rejects tampered bodies, wrong secrets, and malformed headers', () => {
    const body = Buffer.from('{"action":"opened"}');
    expect(
      verifyWebhookSignature(
        sign(body),
        Buffer.from('{"action":"closed"}'),
        SECRET,
      ),
    ).toBe(false);
    expect(verifyWebhookSignature(sign(body), body, 'other-secret')).toBe(
      false,
    );
    expect(verifyWebhookSignature(undefined, body, SECRET)).toBe(false);
    expect(verifyWebhookSignature('sha256=short', body, SECRET)).toBe(false);
    expect(verifyWebhookSignature(sign(body), body, '')).toBe(false);
  });
});

function pullRequestPayload(overrides = {}) {
  return {
    action: 'opened',
    sender: { login: 'contributor' },
    installation: { id: 99 },
    repository: { name: 'M31A', owner: { login: 'eshanized' } },
    pull_request: {
      number: 157,
      title: 'feat(providers): add thing',
      body: 'Closes #156',
      draft: false,
      head: { sha: 'abc123' },
    },
    ...overrides,
  };
}

describe('routePullRequestEvent', () => {
  it('routes opened pull_request events to a review target', () => {
    const target = routePullRequestEvent('pull_request', pullRequestPayload());
    expect(target).toMatchObject({
      owner: 'eshanized',
      repo: 'M31A',
      number: 157,
      title: 'feat(providers): add thing',
      draft: false,
      headSha: 'abc123',
      installationId: 99,
    });
  });

  it('routes synchronize and ready_for_review', () => {
    for (const action of ['synchronize', 'ready_for_review', 'reopened']) {
      const payload = pullRequestPayload({ action });
      expect(routePullRequestEvent('pull_request', payload)).not.toBeNull();
    }
  });

  it('ignores non-reviewable actions, events, and the bot itself', () => {
    expect(
      routePullRequestEvent(
        'pull_request',
        pullRequestPayload({ action: 'closed' }),
      ),
    ).toBeNull();
    expect(routePullRequestEvent('issues', pullRequestPayload())).toBeNull();
    const botPayload = pullRequestPayload({
      sender: { login: 'm31a-qa-bot[bot]' },
    });
    expect(routePullRequestEvent('pull_request', botPayload)).toBeNull();
    const noInstallation = pullRequestPayload({ installation: undefined });
    expect(routePullRequestEvent('pull_request', noInstallation)).toBeNull();
  });
});
