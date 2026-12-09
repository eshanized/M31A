import { describe, it, expect, vi } from 'vitest';
import { generateKeyPairSync, verify as cryptoVerify } from 'node:crypto';
import { GitHubAppAuth } from '../src/lib/github/auth.js';

const { publicKey, privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
});
const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
const noSleep = async () => {};

function tokenResponse(token = 'installation-token') {
  return new Response(
    JSON.stringify({
      token,
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
    }),
    { status: 201, headers: { 'content-type': 'application/json' } },
  );
}

describe('GitHubAppAuth', () => {
  it('mints a verifiable RS256 JWT and caches the installation token', async () => {
    let captured;
    const fetchImpl = vi.fn(async (url, init) => {
      captured = { url: String(url), init };
      return tokenResponse();
    });
    const auth = new GitHubAppAuth({
      appId: '12345',
      privateKey: privateKeyPem,
      fetchImpl,
      sleep: noSleep,
    });

    const first = await auth.getToken(99);
    const second = await auth.getToken(99);

    expect(first).toBe('installation-token');
    expect(second).toBe('installation-token');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(captured.url).toContain('/app/installations/99/access_tokens');

    const jwt = captured.init.headers.Authorization.replace('Bearer ', '');
    const [headerSeg, payloadSeg, signatureSeg] = jwt.split('.');
    const header = JSON.parse(Buffer.from(headerSeg, 'base64url').toString());
    const payload = JSON.parse(Buffer.from(payloadSeg, 'base64url').toString());
    expect(header).toMatchObject({ alg: 'RS256', typ: 'JWT' });
    expect(payload.iss).toBe('12345');
    expect(payload.exp - payload.iat).toBe(540);
    const valid = cryptoVerify(
      'RSA-SHA256',
      Buffer.from(`${headerSeg}.${payloadSeg}`),
      publicKey,
      Buffer.from(signatureSeg, 'base64url'),
    );
    expect(valid).toBe(true);
  });

  it('remints after the cached token nears expiry', async () => {
    let nowMs = Date.now();
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(tokenResponse('token-1'))
      .mockResolvedValueOnce(tokenResponse('token-2'));
    const auth = new GitHubAppAuth({
      appId: '12345',
      privateKey: privateKeyPem,
      fetchImpl,
      sleep: noSleep,
      now: () => nowMs,
    });

    await expect(auth.getToken(7)).resolves.toBe('token-1');
    nowMs += 3600_000; // cached token is now expired
    await expect(auth.getToken(7)).resolves.toBe('token-2');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('retries transient mint failures instead of aborting', async () => {
    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error('write ETIMEDOUT'), { code: 'ETIMEDOUT' }),
      )
      .mockResolvedValueOnce(tokenResponse('recovered-token'));
    const auth = new GitHubAppAuth({
      appId: '12345',
      privateKey: privateKeyPem,
      fetchImpl,
      sleep: noSleep,
    });

    await expect(auth.getToken(7)).resolves.toBe('recovered-token');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
