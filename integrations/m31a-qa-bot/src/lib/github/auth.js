import { createSign, createPrivateKey } from 'node:crypto';
import { withRetry } from '../retry.js';

const API_BASE = 'https://api.github.com';
const TOKEN_REFRESH_MARGIN_MS = 60_000;

function base64UrlEncode(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

/**
 * Mints GitHub App installation tokens directly (RS256 JWT via
 * node:crypto) with a module-level cache.
 *
 * The previous bot minted a fresh token on every serverless invocation
 * through @octokit/auth-app with no retry, so a single socket timeout
 * against the token endpoint aborted the entire review. Here tokens
 * are cached per installation until shortly before expiry and minting
 * is retried on transient network failures.
 */
export class GitHubAppAuth {
  /**
   * @param {{ appId: string, privateKey: string, fetchImpl?: typeof fetch, sleep?: (ms: number) => Promise<void>, now?: () => number }} options
   */
  constructor({ appId, privateKey, fetchImpl = fetch, sleep, now = Date.now }) {
    this.appId = appId;
    this.privateKey = privateKey;
    this.fetchImpl = fetchImpl;
    this.sleep = sleep;
    this.now = now;
    /** @type {Map<string, { token: string, expiresAtMs: number }>} */
    this.tokenCache = new Map();
  }

  createAppJwt() {
    const issuedAt = Math.floor(this.now() / 1000);
    const header = base64UrlEncode(
      JSON.stringify({ alg: 'RS256', typ: 'JWT' }),
    );
    const payload = base64UrlEncode(
      JSON.stringify({ iat: issuedAt, exp: issuedAt + 540, iss: this.appId }),
    );
    const signer = createSign('RSA-SHA256');
    signer.update(`${header}.${payload}`);
    const signature = signer.sign(createPrivateKey(this.privateKey));
    return `${header}.${payload}.${base64UrlEncode(signature)}`;
  }

  async mintInstallationToken(installationId) {
    const jwt = this.createAppJwt();
    const response = await this.fetchImpl(
      `${API_BASE}/app/installations/${installationId}/access_tokens`,
      {
        method: 'POST',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${jwt}`,
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'm31a-qa-bot',
        },
      },
    );
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      const error = new Error(
        `GitHub App token request failed with ${response.status}: ${body.slice(0, 200)}`,
      );
      error.status = response.status;
      throw error;
    }
    const data = await response.json();
    return { token: data.token, expiresAtMs: Date.parse(data.expires_at) };
  }

  /**
   * Returns a valid installation token, reusing the cached token until
   * shortly before expiry and retrying transient mint failures.
   *
   * @param {string | number} installationId
   * @returns {Promise<string>}
   */
  async getToken(installationId) {
    const key = String(installationId);
    const cached = this.tokenCache.get(key);
    if (cached && cached.expiresAtMs - this.now() > TOKEN_REFRESH_MARGIN_MS) {
      return cached.token;
    }
    const minted = await withRetry(() => this.mintInstallationToken(key), {
      attempts: 3,
      ...(this.sleep ? { sleep: this.sleep } : {}),
      onRetry: (error, attempt) => {
        console.warn(
          JSON.stringify({
            stage: 'auth.mint.retry',
            installationId: key,
            attempt,
            error: String(error?.message ?? error),
          }),
        );
      },
    });
    this.tokenCache.set(key, minted);
    return minted.token;
  }
}
