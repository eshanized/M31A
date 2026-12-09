import { createHmac, timingSafeEqual } from 'node:crypto';

const REVIEWABLE_ACTIONS = new Set([
  'opened',
  'reopened',
  'synchronize',
  'ready_for_review',
]);

/**
 * Verifies an x-hub-signature-256 header against the raw request body.
 * Fails closed when no secret is configured.
 *
 * @param {string} signatureHeader
 * @param {Buffer | string} rawBody
 * @param {string} secret
 * @returns {boolean}
 */
export function verifyWebhookSignature(signatureHeader, rawBody, secret) {
  if (!secret || !signatureHeader?.startsWith('sha256=')) return false;
  const expected =
    'sha256=' + createHmac('sha256', secret).update(rawBody).digest('hex');
  const actualBuf = Buffer.from(signatureHeader);
  const expectedBuf = Buffer.from(expected);
  if (actualBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(actualBuf, expectedBuf);
}

/**
 * Routes a parsed webhook payload to a reviewable pull-request target,
 * or returns null when the event should be ignored.
 *
 * @param {string} eventName
 * @param {any} payload
 * @returns {{ owner: string, repo: string, number: number, title: string, body: string | null, draft: boolean, headSha?: string, installationId: string | number } | null}
 */
export function routePullRequestEvent(eventName, payload) {
  if (eventName !== 'pull_request') return null;
  if (!REVIEWABLE_ACTIONS.has(payload?.action)) return null;
  const pr = payload.pull_request;
  if (!pr) return null;
  // Never review our own comments/PRs (prod app login is slug + [bot]).
  if (payload.sender?.login?.includes('m31a-qa-bot')) return null;
  const installationId = payload.installation?.id;
  if (!installationId) return null;
  return {
    owner: payload.repository.owner.login,
    repo: payload.repository.name,
    number: pr.number,
    title: pr.title ?? '',
    body: pr.body ?? null,
    draft: Boolean(pr.draft),
    headSha: pr.head?.sha,
    installationId,
  };
}
