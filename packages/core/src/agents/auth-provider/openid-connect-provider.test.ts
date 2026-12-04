import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const mockOpenBrowserSecurely = vi.hoisted(() => vi.fn());
const mockGetConsent = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));

vi.mock('../../utils/secure-browser-launcher.js', () => ({
  openBrowserSecurely: mockOpenBrowserSecurely,
}));
vi.mock('../../utils/authConsent.js', () => ({
  getConsentForOauth: mockGetConsent,
}));
vi.mock('../../utils/events.js', () => ({
  coreEvents: { emitFeedback: vi.fn(), emitConsoleLog: vi.fn() },
}));
vi.mock('../../mcp/oauth-token-storage.js', () => {
  const saveToken = vi.fn();
  const getCredentials = vi.fn();
  const isTokenExpired = vi.fn();
  const deleteCredentials = vi.fn();
  return {
    MCPOAuthTokenStorage: vi.fn(() => ({
      saveToken,
      getCredentials,
      isTokenExpired,
      deleteCredentials,
    })),
  };
});

import { MCPOAuthTokenStorage } from '../../mcp/oauth-token-storage.js';
import { REDIRECT_PATH } from '../../utils/oauth-flow.js';
import { OpenIdConnectAuthProvider } from './openid-connect-provider.js';

const realFetch = global.fetch;

describe('OpenIdConnectAuthProvider (real local discovery and token server)', () => {
  let server: http.Server;
  let issuer: string;
  let tokenRequests: Array<{
    body: URLSearchParams;
    authorization: string | null;
  }>;
  let authorizationUrl: URL | undefined;

  const tokenResponse = {
    access_token: 'oidc-access-token',
    token_type: 'Bearer',
    expires_in: 3600,
    refresh_token: 'oidc-refresh-token',
    scope: 'openid profile',
  };

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const pathname = url.pathname;

      if (pathname.endsWith('/.well-known/openid-configuration')) {
        const isBadIssuer = pathname.startsWith('/bad-issuer');
        const metadata = {
          issuer: isBadIssuer ? 'https://evil.example.com' : issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          scopes_supported: ['openid', 'profile', 'offline_access'],
        };
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(metadata));
        return;
      }

      if (pathname === '/token' && req.method === 'POST') {
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => chunks.push(chunk));
        req.on('end', () => {
          tokenRequests.push({
            body: new URLSearchParams(Buffer.concat(chunks).toString()),
            authorization: req.headers.authorization ?? null,
          });
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify(tokenResponse));
        });
        return;
      }

      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const { port } = server.address() as AddressInfo;
    issuer = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    global.fetch = realFetch;
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });

  beforeEach(() => {
    global.fetch = realFetch;
    tokenRequests = [];
    authorizationUrl = undefined;
    vi.clearAllMocks();

    const storage = new MCPOAuthTokenStorage();
    vi.mocked(storage.getCredentials).mockResolvedValue(null);
    vi.mocked(storage.isTokenExpired).mockReturnValue(false);
    vi.mocked(storage.saveToken).mockResolvedValue(undefined);

    mockOpenBrowserSecurely.mockImplementation(async (authUrlStr: string) => {
      authorizationUrl = new URL(authUrlStr);
      const redirectUri = authorizationUrl.searchParams.get('redirect_uri')!;
      const state = authorizationUrl.searchParams.get('state')!;
      const callbackUrl = new URL(redirectUri);
      callbackUrl.pathname = REDIRECT_PATH;
      callbackUrl.searchParams.set('code', 'auth-code');
      callbackUrl.searchParams.set('state', state);
      // RFC 9207 issuer binding is enabled for OIDC.
      callbackUrl.searchParams.set('iss', issuer);
      setImmediate(() => {
        realFetch(callbackUrl.toString()).catch(() => {});
      });
    });
  });

  afterEach(() => {
    global.fetch = realFetch;
  });

  function createProvider(
    overrides: {
      issuer_url?: string;
      scopes?: string[];
      target_audience?: string;
    } = {},
  ) {
    return new OpenIdConnectAuthProvider(
      {
        type: 'openIdConnect',
        issuer_url: overrides.issuer_url ?? issuer,
        client_id: 'm31a-client',
        client_secret: 'm31a-secret',
        scopes: overrides.scopes,
        target_audience: overrides.target_audience,
      },
      'oidc-agent',
    );
  }

  it('fails safely when discovery metadata is unavailable', async () => {
    const provider = createProvider({ issuer_url: issuer });
    // Point discovery at a path the local server does not serve.
    const failingProvider = new OpenIdConnectAuthProvider(
      {
        type: 'openIdConnect',
        issuer_url: `${issuer}/missing`,
        client_id: 'm31a-client',
      },
      'oidc-agent',
    );
    await expect(failingProvider.initialize()).rejects.toThrow(
      /No OpenID Connect discovery metadata|issuer/,
    );
    await expect(provider.initialize()).resolves.toBeUndefined();
  });

  it('rejects discovery metadata whose issuer does not match the configured issuer', async () => {
    const provider = createProvider({ issuer_url: `${issuer}/bad-issuer` });
    await expect(provider.initialize()).rejects.toThrow(/issuer/i);
  });

  it('runs PKCE authorization code flow and persists tokens through secure storage', async () => {
    const provider = createProvider({
      scopes: ['profile'],
      target_audience: 'm31a-audience',
    });
    await provider.initialize();

    const headers = await provider.headers();
    expect(headers).toEqual({ Authorization: 'Bearer oidc-access-token' });

    expect(authorizationUrl).toBeDefined();
    const scopes = authorizationUrl!.searchParams.get('scope')!.split(' ');
    expect(scopes).toContain('openid');
    expect(scopes).toContain('profile');
    expect(authorizationUrl!.searchParams.get('audience')).toBe(
      'm31a-audience',
    );
    expect(authorizationUrl!.searchParams.get('code_challenge_method')).toBe(
      'S256',
    );
    const challenge = authorizationUrl!.searchParams.get('code_challenge');
    expect(challenge).toBeTruthy();

    expect(tokenRequests).toHaveLength(1);
    const tokenBody = tokenRequests[0].body;
    expect(tokenBody.get('grant_type')).toBe('authorization_code');
    expect(tokenBody.get('code')).toBe('auth-code');
    const verifier = tokenBody.get('code_verifier');
    expect(verifier).toBeTruthy();
    expect(verifier).not.toBe(challenge);

    const storage = new MCPOAuthTokenStorage();
    expect(storage.saveToken).toHaveBeenCalledWith(
      'oidc-agent',
      expect.objectContaining({
        accessToken: 'oidc-access-token',
        refreshToken: 'oidc-refresh-token',
      }),
      'm31a-client',
      `${issuer}/token`,
    );
  });

  it('rejects a callback with a mismatched state', async () => {
    mockOpenBrowserSecurely.mockImplementationOnce(
      async (authUrlStr: string) => {
        const authUrl = new URL(authUrlStr);
        const callbackUrl = new URL(authUrl.searchParams.get('redirect_uri')!);
        callbackUrl.pathname = REDIRECT_PATH;
        callbackUrl.searchParams.set('code', 'auth-code');
        callbackUrl.searchParams.set('state', 'wrong-state');
        callbackUrl.searchParams.set('iss', issuer);
        setImmediate(() => {
          realFetch(callbackUrl.toString()).catch(() => {});
        });
      },
    );

    const provider = createProvider();
    await provider.initialize();
    await expect(provider.headers()).rejects.toThrow();
    expect(tokenRequests).toHaveLength(0);
  });
});
