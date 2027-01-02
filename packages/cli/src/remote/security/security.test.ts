import { IncomingMessage } from 'node:http';
import { Socket } from 'node:net';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockKeychain = {
  getPassword: vi.fn<() => Promise<string | null>>(),
  setPassword: vi.fn<() => Promise<void>>(),
  deletePassword: vi.fn<() => Promise<boolean>>(),
  isUsingFileFallback: vi.fn<() => Promise<boolean>>(),
};

vi.mock('@m31a/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@m31a/core')>();
  return {
    ...actual,
    KeychainService: vi.fn().mockImplementation(() => mockKeychain),
  };
});

import {
  SlidingWindowRateLimiter,
  createPairingChallenge,
  extractBearerToken,
  generateGatewaySecret,
  generatePairingCode,
  hashPairingCode,
  isAuthorizedGatewayRequest,
  timingSafeTokenEquals,
  verifyPairingCode,
} from './auth.js';
import {
  KeychainRemoteSecretStore,
  MemoryRemoteSecretStore,
  isValidTelegramBotTokenFormat,
  redactRemoteSecrets,
} from './secrets.js';
import {
  buildWorkspaceEntry,
  canonicalizeWorkspaceDirectory,
  isValidWorkspaceId,
  normalizeWorkspaceId,
  resolveAuthorizedWorkspace,
  toPublicWorkspaceInfo,
} from './workspaces.js';

const TEST_ROOT = existsSync('/tmp/opencode') ? '/tmp/opencode' : tmpdir();

function makeRequestWithAuth(authHeader?: string | string[]): IncomingMessage {
  const req = new IncomingMessage(new Socket());
  if (authHeader !== undefined) {
    (req.headers as Record<string, string | string[]>)['authorization'] =
      authHeader;
  }
  return req;
}

describe('remote security modules', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(TEST_ROOT, 'm31a-sec-'));
    vi.clearAllMocks();
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('covers auth helpers, pairing verification, bearer parsing, and rate limiter', () => {
    expect(generateGatewaySecret().length).toBeGreaterThanOrEqual(32);
    expect(generatePairingCode()).toMatch(/^[0-9a-f]{32}$/);
    expect(hashPairingCode(' ABCD ')).toBe(hashPairingCode('abcd'));
    expect(timingSafeTokenEquals('abc', 'abc')).toBe(true);
    expect(timingSafeTokenEquals('abc', 'abd')).toBe(false);

    expect(verifyPairingCode('abc', undefined).ok).toBe(false);

    const challenge = createPairingChallenge(1000, 100);
    expect(
      verifyPairingCode(
        challenge.code,
        { ...challenge.record, consumedAt: 200 },
        300,
      ),
    ).toEqual({ ok: false, reason: 'Pairing code has already been used.' });

    expect(verifyPairingCode(challenge.code, challenge.record, 5000)).toEqual({
      ok: false,
      reason: 'Pairing code has expired. Run "m31a remote pair" locally.',
    });

    expect(verifyPairingCode('wrong', challenge.record, 500)).toEqual({
      ok: false,
      reason: 'Invalid pairing code.',
    });
    expect(verifyPairingCode(challenge.code, challenge.record, 500)).toEqual({
      ok: true,
    });

    expect(extractBearerToken(undefined)).toBeUndefined();
    expect(extractBearerToken(['Bearer tok1', 'Bearer tok2'])).toBe('tok1');
    expect(extractBearerToken('Basic abc')).toBeUndefined();
    expect(extractBearerToken('Bearer   ')).toBeUndefined();
    expect(extractBearerToken('Bearer\ttok')).toBe('tok');
    expect(
      extractBearerToken('Bearer' + ' '.repeat(40000) + '\na\nb'),
    ).toBeUndefined();
    expect(extractBearerToken('Bearer tok\nline2')).toBeUndefined();
    expect(
      isAuthorizedGatewayRequest(
        makeRequestWithAuth('Bearer secret'),
        'secret',
      ),
    ).toBe(true);
    expect(
      isAuthorizedGatewayRequest(makeRequestWithAuth(undefined), 'secret'),
    ).toBe(false);
    expect(
      isAuthorizedGatewayRequest(makeRequestWithAuth('Bearer secret'), ''),
    ).toBe(false);

    let now = 1000;
    const limiter = new SlidingWindowRateLimiter(2, 100, () => now);
    expect(limiter.allow('k1')).toBe(true);
    now = 1050;
    expect(limiter.allow('k1')).toBe(true);
    expect(limiter.allow('k1')).toBe(false);
    expect(limiter.allow('k2')).toBe(true);
    now = 1120;
    limiter.prune();
    expect(limiter.allow('k1')).toBe(true);
    now = 1300;
    limiter.prune();
    expect(limiter.allow('k1')).toBe(true);
  });

  it('covers KeychainRemoteSecretStore, MemoryRemoteSecretStore, token format, and redaction', async () => {
    mockKeychain.getPassword.mockResolvedValue('val-1');
    mockKeychain.setPassword.mockResolvedValue(undefined);
    mockKeychain.deletePassword.mockResolvedValue(true);
    mockKeychain.isUsingFileFallback.mockResolvedValue(false);

    const keychainStore = new KeychainRemoteSecretStore();
    expect(await keychainStore.getSecret('acc')).toBe('val-1');
    await keychainStore.setSecret('acc', 'val-2');
    expect(mockKeychain.setPassword).toHaveBeenCalledWith('acc', 'val-2');
    expect(await keychainStore.deleteSecret('acc')).toBe(true);
    expect(await keychainStore.isUsingFileFallback()).toBe(false);

    const memStore = new MemoryRemoteSecretStore();
    expect(await memStore.getSecret('x')).toBeNull();
    await memStore.setSecret('x', 'y');
    expect(await memStore.getSecret('x')).toBe('y');
    expect(await memStore.deleteSecret('x')).toBe(true);
    expect(await memStore.deleteSecret('x')).toBe(false);

    expect(
      isValidTelegramBotTokenFormat('123456:ABCDEFGHIJKLMNOPQRSTUVWX'),
    ).toBe(true);
    expect(isValidTelegramBotTokenFormat('invalid')).toBe(false);

    const redacted = redactRemoteSecrets(
      'err custom-secret https://api.telegram.org/bot123456:ABCDEFGHIJKLMNOPQRSTUVWX/sendMessage sk-0123456789abcdef0123 gsk_0123456789abcdef',
      ['custom-secret', undefined],
    );
    expect(redacted).not.toContain('custom-secret');
    expect(redacted).not.toContain('ABCDEFGHIJKLMNOPQRSTUVWX');
    expect(redacted).not.toContain('sk-0123456789abcdef0123');
    expect(redacted).not.toContain('gsk_0123456789abcdef');
  });

  it('covers workspace normalization, validation, resolution, and public info', () => {
    expect(normalizeWorkspaceId('My Project!')).toBe('my-project');
    expect(() => normalizeWorkspaceId('!!!')).toThrow(
      /Invalid workspace identifier/,
    );
    expect(isValidWorkspaceId('m31a-1')).toBe(true);
    expect(isValidWorkspaceId('../etc')).toBe(false);

    expect(() => canonicalizeWorkspaceDirectory('   ')).toThrow(
      /cannot be empty/,
    );
    expect(() =>
      canonicalizeWorkspaceDirectory(join(tempDir, 'does-not-exist')),
    ).toThrow(/does not exist/);

    const filePath = join(tempDir, 'file.txt');
    writeFileSync(filePath, 'hi');
    expect(() => canonicalizeWorkspaceDirectory(filePath)).toThrow(
      /not a directory/,
    );

    const ws = buildWorkspaceEntry({ path: tempDir, now: 123 });
    expect(ws.addedAt).toBe(123);
    expect(toPublicWorkspaceInfo(ws).id).toBe(ws.id);
    const rootWs = buildWorkspaceEntry({ path: '/', now: 456 });
    expect(rootWs.id).toBe('workspace');

    expect(resolveAuthorizedWorkspace([ws], '../bad')).toBeUndefined();
    expect(resolveAuthorizedWorkspace([ws], 'unknown')).toBeUndefined();
    expect(resolveAuthorizedWorkspace([ws], ws.id)?.path).toBe(ws.path);

    const missingWs = { ...ws, id: 'gone', path: join(tempDir, 'missing') };
    expect(resolveAuthorizedWorkspace([missingWs], 'gone')).toBeUndefined();
  });
});
