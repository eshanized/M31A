import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { PairingChallengeRecord } from '../types/index.js';

/** Generates a 256-bit high-entropy gateway bearer secret. */
export function generateGatewaySecret(): string {
  return randomBytes(32).toString('base64url');
}

/** Generates a stable opaque gateway identifier for multi-tenant relay routing. */
export function generateGatewayId(): string {
  return `gw_${randomBytes(8).toString('hex')}`;
}

/** Generates a 256-bit high-entropy secret authenticating the WebSocket tunnel. */
export function generateTunnelSecret(): string {
  return randomBytes(32).toString('base64url');
}

/**
 * Generates a single-use pairing code with 128 bits of cryptographic randomness
 * formatted as 32 lowercase hex characters.
 */
export function generatePairingCode(): string {
  return randomBytes(16).toString('hex');
}

export function hashPairingCode(code: string): string {
  return createHash('sha256')
    .update(code.trim().toLowerCase(), 'utf8')
    .digest('hex');
}

export function createPairingChallenge(
  ttlMs: number,
  now = Date.now(),
): { code: string; record: PairingChallengeRecord } {
  const code = generatePairingCode();
  return {
    code,
    record: {
      codeHash: hashPairingCode(code),
      createdAt: now,
      expiresAt: now + ttlMs,
    },
  };
}

export function timingSafeTokenEquals(a: string, b: string): boolean {
  const hashA = createHash('sha256').update(a, 'utf8').digest();
  const hashB = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(hashA, hashB);
}

export function verifyPairingCode(
  submittedCode: string,
  challenge: PairingChallengeRecord | undefined,
  now = Date.now(),
): { ok: true } | { ok: false; reason: string } {
  if (!challenge) {
    return {
      ok: false,
      reason: 'No active pairing challenge. Run "m31a remote pair" locally.',
    };
  }
  if (challenge.consumedAt !== undefined) {
    return {
      ok: false,
      reason: 'Pairing code has already been used.',
    };
  }
  if (now > challenge.expiresAt) {
    return {
      ok: false,
      reason: 'Pairing code has expired. Run "m31a remote pair" locally.',
    };
  }
  const submittedHash = hashPairingCode(submittedCode);
  if (!timingSafeTokenEquals(submittedHash, challenge.codeHash)) {
    return {
      ok: false,
      reason: 'Invalid pairing code.',
    };
  }
  return { ok: true };
}

export function extractBearerToken(
  headerValue: string | string[] | undefined,
): string | undefined {
  const raw = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  if (!raw) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length <= 7 || trimmed.slice(0, 6).toLowerCase() !== 'bearer') {
    return undefined;
  }
  const rest = trimmed.slice(6);
  if (!/^\s/.test(rest)) {
    return undefined;
  }
  const token = rest.trimStart();
  if (!token || token.includes('\r') || token.includes('\n')) {
    return undefined;
  }
  return token;
}

export function isAuthorizedGatewayRequest(
  req: IncomingMessage,
  expectedSecret: string,
): boolean {
  const bearer = extractBearerToken(req.headers['authorization']);
  if (!bearer || !expectedSecret) {
    return false;
  }
  return timingSafeTokenEquals(bearer, expectedSecret);
}

export class SlidingWindowRateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly maxRequests: number,
    private readonly windowMs: number,
    private readonly clock: () => number = () => Date.now(),
  ) {}

  allow(key: string): boolean {
    const now = this.clock();
    if (!this.hits.has(key) && this.hits.size >= 1024) {
      this.prune();
    }
    const cutoff = now - this.windowMs;
    const timestamps = (this.hits.get(key) ?? []).filter((ts) => ts > cutoff);
    if (timestamps.length >= this.maxRequests) {
      this.hits.set(key, timestamps);
      return false;
    }
    timestamps.push(now);
    this.hits.set(key, timestamps);
    return true;
  }

  prune(): void {
    const cutoff = this.clock() - this.windowMs;
    for (const [key, timestamps] of this.hits.entries()) {
      const remaining = timestamps.filter((ts) => ts > cutoff);
      if (remaining.length === 0) {
        this.hits.delete(key);
      } else {
        this.hits.set(key, remaining);
      }
    }
  }
}
