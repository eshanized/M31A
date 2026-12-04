/**
 * @fileoverview OpenID Connect authentication for A2A remote agents.
 *
 * The provider intentionally reuses the OAuth 2.0 Authorization Code + PKCE
 * implementation, callback server, retry handling, and secure token storage.
 * OIDC adds discovery, issuer validation, the mandatory `openid` scope and
 * optional audience propagation.
 *
 * ID-token verification is deliberately NOT claimed: the A2A client contract
 * needs an access token for request authorization, and this provider does not
 * validate id_token signatures, audience or expiry.
 */

import type { AgentCard } from '@a2a-js/sdk';
import { OAuthUtils } from '../../mcp/oauth-utils.js';
import type { OAuthFlowConfig } from '../../utils/oauth-flow.js';
import { debugLogger } from '../../utils/debugLogger.js';
import { OAuth2AuthProvider } from './oauth2-provider.js';
import type { A2AAuthProviderType, OpenIdConnectAuthConfig } from './types.js';

/** Raised when the issuer cannot be discovered or its metadata is invalid. */
export class OpenIdConnectDiscoveryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OpenIdConnectDiscoveryError';
  }
}

function assertValidIssuer(issuerUrl: string): URL {
  let url: URL;
  try {
    url = new URL(issuerUrl);
  } catch {
    throw new OpenIdConnectDiscoveryError(
      `Invalid OpenID Connect issuer URL: "${issuerUrl}"`,
    );
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new OpenIdConnectDiscoveryError(
      `OpenID Connect issuer must use http or https, received "${url.protocol}"`,
    );
  }
  if (url.username || url.password) {
    throw new OpenIdConnectDiscoveryError(
      'OpenID Connect issuer URL must not contain credentials',
    );
  }
  if (url.search || url.hash) {
    throw new OpenIdConnectDiscoveryError(
      'OpenID Connect issuer URL must not contain a query string or fragment',
    );
  }
  return url;
}

/**
 * OpenID Connect provider for A2A agents whose card declares an
 * `openIdConnect` security scheme.
 */
export class OpenIdConnectAuthProvider extends OAuth2AuthProvider {
  override readonly type: A2AAuthProviderType = 'openIdConnect';

  private readonly oidcConfig: OpenIdConnectAuthConfig;
  private discoveryPromise: Promise<void> | null = null;

  constructor(
    config: OpenIdConnectAuthConfig,
    agentName: string,
    agentCard?: AgentCard,
    agentCardUrl?: string,
  ) {
    const configuredScopes = new Set<string>([
      'openid',
      ...(config.scopes ?? []),
    ]);
    super(
      {
        type: 'oauth2',
        client_id: config.client_id,
        client_secret: config.client_secret,
        scopes: [...configuredScopes],
        issuer: config.issuer_url,
        audiences: config.target_audience
          ? [config.target_audience]
          : undefined,
      },
      agentName,
      agentCard,
      agentCardUrl,
    );
    this.oidcConfig = config;
    this.expectedIssuer = config.issuer_url;
  }

  override async initialize(): Promise<void> {
    await this.discoverIssuerMetadata();
    await super.initialize();
  }

  /**
   * Discover the issuer's `.well-known/openid-configuration` document and
   * validate the issuer identity and both endpoint URLs before any token is
   * requested. OAuthUtils enforces exact issuer equality and origin pinning
   * for the discovered endpoints.
   */
  private async discoverIssuerMetadata(): Promise<void> {
    if (!this.discoveryPromise) {
      this.discoveryPromise = this.doDiscoverIssuerMetadata().catch(
        (error: unknown) => {
          // Allow a later retry after a transient discovery failure.
          this.discoveryPromise = null;
          throw error;
        },
      );
    }
    await this.discoveryPromise;
  }

  private async doDiscoverIssuerMetadata(): Promise<void> {
    const issuer = assertValidIssuer(this.oidcConfig.issuer_url);

    // Loopback issuers are permitted for local development and integration
    // tests; private-network targets other than loopback remain rejected.
    const metadata = await OAuthUtils.discoverAuthorizationServerMetadata(
      issuer.toString(),
      { allowLoopback: true, allowPrivateNetwork: false },
    );

    if (!metadata) {
      throw new OpenIdConnectDiscoveryError(
        `No OpenID Connect discovery metadata found for issuer "${issuer.toString()}". ` +
          'Check that the issuer exposes /.well-known/openid-configuration.',
      );
    }

    if (
      !metadata.authorization_endpoint ||
      !metadata.authorization_endpoint.trim()
    ) {
      throw new OpenIdConnectDiscoveryError(
        `OpenID Connect issuer "${issuer.toString()}" discovery metadata is missing authorization_endpoint`,
      );
    }
    if (!metadata.token_endpoint || !metadata.token_endpoint.trim()) {
      throw new OpenIdConnectDiscoveryError(
        `OpenID Connect issuer "${issuer.toString()}" discovery metadata is missing token_endpoint`,
      );
    }

    // OAuthUtils.discoverAuthorizationServerMetadata already verifies that
    // metadata.issuer exactly matches the URL used for discovery.
    this.authorizationUrl = metadata.authorization_endpoint;
    this.tokenUrl = metadata.token_endpoint;
    this.expectedIssuer = metadata.issuer;

    const configuredScopes = this.oidcConfig.scopes;
    if (configuredScopes && configuredScopes.length > 0) {
      this.scopes = [...new Set(['openid', ...configuredScopes])];
    } else {
      const supported = metadata.scopes_supported ?? [];
      this.scopes = [
        'openid',
        ...supported.filter(
          (scope) => scope !== 'openid' && scope !== 'offline_access',
        ),
      ];
      if (supported.includes('offline_access')) {
        this.scopes.push('offline_access');
      }
    }

    debugLogger.debug(
      `[OpenIdConnectAuthProvider] Discovered OIDC endpoints for "${this.agentName}"`,
    );
  }

  protected override buildFlowConfig(): OAuthFlowConfig {
    const config = super.buildFlowConfig();
    return {
      ...config,
      // A2A has no MCP resource parameter; target_audience is sent as the
      // standard OAuth `audience` parameter when configured.
      audiences: this.oidcConfig.target_audience
        ? [this.oidcConfig.target_audience]
        : config.audiences,
    };
  }
}
