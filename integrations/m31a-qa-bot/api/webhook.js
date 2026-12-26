import { loadConfig, validateConfig } from '../src/config.js';
import {
  verifyWebhookSignature,
  routePullRequestEvent,
} from '../src/lib/webhook.js';
import { processPullRequest } from '../src/lib/review.js';

async function scheduleBackground(promise) {
  try {
    const { waitUntil } = await import('@vercel/functions');
    waitUntil(promise);
  } catch {
    // Not running on Vercel (local dev): let the promise float; the
    // process stays alive while it settles in dev.
    void promise.catch(() => {});
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.statusCode = 405;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'method_not_allowed' }));
    return;
  }

  const config = loadConfig();
  const problems = validateConfig(config);
  if (problems.length > 0) {
    console.error(JSON.stringify({ stage: 'webhook.config', problems }));
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'bot_not_configured' }));
    return;
  }

  const MAX_WEBHOOK_BODY_BYTES = 5 * 1024 * 1024;
  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > MAX_WEBHOOK_BODY_BYTES) {
      res.statusCode = 413;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: 'payload_too_large' }));
      return;
    }
    chunks.push(buf);
  }
  const rawBody = Buffer.concat(chunks);

  const signature = req.headers['x-hub-signature-256'];
  if (!verifyWebhookSignature(signature, rawBody, config.webhookSecret)) {
    res.statusCode = 401;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'invalid_signature' }));
    return;
  }

  let payload;
  try {
    payload = JSON.parse(rawBody.toString('utf8'));
  } catch {
    res.statusCode = 400;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'invalid_json' }));
    return;
  }

  const target = routePullRequestEvent(req.headers['x-github-event'], payload);
  res.statusCode = 202;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ accepted: Boolean(target) }));
  if (!target) return;

  const work = processPullRequest(target, { config }).catch((error) => {
    console.error(
      JSON.stringify({
        stage: 'review.failed',
        owner: target.owner,
        repo: target.repo,
        number: target.number,
        error: String(error?.message ?? error),
        code: error?.code ?? error?.cause?.code,
      }),
    );
  });
  await scheduleBackground(work);
}
