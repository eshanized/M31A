import {
  type AgentLoopContext,
  AuthType,
  getProviderMetadata,
  getVersion,
  isBuiltInProviderId,
  listBuiltInProviderMetadata,
  normalizeProviderId,
} from '@m31a/core';
import * as acp from '@agentclientprotocol/sdk';
import { z } from 'zod';
import { SettingScope, type LoadedSettings } from '../config/settings.js';
import type { CliArgs } from '../config/config.js';
import { getAcpErrorMessage } from './acpErrors.js';
import { AcpSessionManager, type AuthDetails } from './acpSessionManager.js';
import { hasMeta } from './acpUtils.js';

export class M31aAgent {
  private apiKey: string | undefined;
  private baseUrl: string | undefined;
  private customHeaders: Record<string, string> | undefined;
  private providerId: string | undefined;
  private sessionManager: AcpSessionManager;

  constructor(
    private context: AgentLoopContext,
    private settings: LoadedSettings,
    argv: CliArgs,
    connection: acp.AgentSideConnection,
  ) {
    this.sessionManager = new AcpSessionManager(settings, argv, connection);
  }

  async dispose(): Promise<void> {
    await this.sessionManager.dispose();
  }

  async initialize(
    args: acp.InitializeRequest,
  ): Promise<acp.InitializeResponse> {
    if (args.clientCapabilities) {
      this.sessionManager.setClientCapabilities(args.clientCapabilities);
    }

    // Advertise every built-in provider plus any configured custom providers.
    // The legacy NIM method id (`nvidia-nim`, also `AuthType.USE_NVIDIA_NIM`)
    // is retained first for compatibility with existing clients.
    const customProviderIds = Object.keys(
      this.context.config?.getProviders?.() ?? {},
    ).filter((id) => !isBuiltInProviderId(id));
    const authMethods = [
      ...listBuiltInProviderMetadata().map((meta) => ({
        id: meta.id,
        name: `${meta.displayName} API key`,
        description: `Use a ${meta.apiKeyEnvVar ?? 'configured credential'} with ${meta.displayName} (${meta.defaultBaseUrl})`,
        _meta: {
          'api-key': {
            provider: meta.id,
          },
        },
      })),
      ...customProviderIds.map((id) => {
        const meta = getProviderMetadata(id);
        const configuredBaseUrl =
          this.context.config?.getProviders?.()[id]?.baseUrl;
        const displayName = meta?.displayName ?? id;
        return {
          id,
          name: `${displayName} API key`,
          description: `Use your configured credential with ${displayName} (${configuredBaseUrl ?? meta?.defaultBaseUrl ?? 'custom endpoint'})`,
          _meta: {
            'api-key': {
              provider: id,
            },
          },
        };
      }),
    ];

    await this.context.config.initialize();
    const version = await getVersion();
    return {
      protocolVersion: acp.PROTOCOL_VERSION,
      authMethods,
      agentInfo: {
        name: 'm31a',
        title: 'M31A',
        version,
      },
      agentCapabilities: {
        loadSession: true,
        promptCapabilities: {
          image: true,
          audio: true,
          embeddedContext: true,
        },
        mcpCapabilities: {
          http: true,
          sse: true,
        },
      },
    };
  }

  async authenticate(req: acp.AuthenticateRequest): Promise<void> {
    const { methodId } = req;
    // Check for api-key in _meta
    const meta = hasMeta(req) ? req._meta : undefined;
    const apiKey =
      typeof meta?.['api-key'] === 'string' ? meta['api-key'] : undefined;

    let providerId: string;
    // Refresh auth with the requested method. Method ids are provider ids:
    // the legacy `AuthType.USE_NVIDIA_NIM` value (`nvidia-nim`) remains valid,
    // as do all built-in and configured custom provider ids. The legacy auth
    // marker is kept for `selectedType` compatibility; the provider id is the
    // authority and is passed to `refreshAuth` explicitly.
    const method: AuthType = AuthType.USE_NVIDIA_NIM;
    try {
      providerId = normalizeProviderId(methodId);
      const knownProviderIds = new Set([
        ...listBuiltInProviderMetadata().map((m) => m.id),
        ...Object.keys(this.context.config?.getProviders?.() ?? {}).map((id) =>
          normalizeProviderId(id),
        ),
      ]);
      if (!providerId || !knownProviderIds.has(providerId)) {
        throw new acp.RequestError(
          -32602,
          `Invalid authentication method "${methodId}". Advertised methods: ${[...knownProviderIds].join(', ')}.`,
        );
      }

      // Extract gateway details if present
      const gatewaySchema = z.object({
        baseUrl: z.string().optional(),
        headers: z.record(z.string()).optional(),
      });

      let baseUrl: string | undefined;
      let headers: Record<string, string> | undefined;

      if (meta?.['gateway']) {
        const result = gatewaySchema.safeParse(meta['gateway']);
        if (result.success) {
          baseUrl = result.data.baseUrl;
          headers = result.data.headers;
        } else {
          throw new acp.RequestError(
            -32602,
            `Malformed gateway payload: ${result.error.message}`,
          );
        }
      }

      // Only reuse a cached API key for the exact same provider and baseUrl.
      const sameTarget =
        this.providerId === providerId && this.baseUrl === baseUrl;
      if (apiKey) {
        this.apiKey = apiKey;
      } else if (!sameTarget) {
        this.apiKey = undefined;
      }

      this.providerId = providerId;
      this.baseUrl = baseUrl;
      this.customHeaders = headers;

      await this.context.config.refreshAuth(
        method,
        apiKey ?? this.apiKey,
        baseUrl,
        headers,
        providerId,
      );
    } catch (e) {
      if (e instanceof acp.RequestError) {
        throw e;
      }
      throw new acp.RequestError(-32000, getAcpErrorMessage(e));
    }
    this.providerId = providerId;
    this.settings.setValue(
      SettingScope.User,
      'security.auth.selectedType',
      method,
    );
    this.settings.setValue(SettingScope.User, 'model.provider', providerId);
  }

  private getAuthDetails(): AuthDetails {
    return {
      apiKey: this.apiKey,
      baseUrl: this.baseUrl,
      customHeaders: this.customHeaders,
      providerId: this.providerId,
    };
  }

  async newSession(
    params: acp.NewSessionRequest,
  ): Promise<acp.NewSessionResponse> {
    return this.sessionManager.newSession(params, this.getAuthDetails());
  }

  async loadSession(
    params: acp.LoadSessionRequest,
  ): Promise<acp.LoadSessionResponse> {
    return this.sessionManager.loadSession(params, this.getAuthDetails());
  }

  async cancel(params: acp.CancelNotification): Promise<void> {
    const session = this.sessionManager.getSession(params.sessionId);
    if (!session) {
      throw new acp.RequestError(
        -32602,
        `Session not found: ${params.sessionId}`,
      );
    }
    await session.cancelPendingPrompt();
  }

  async prompt(params: acp.PromptRequest): Promise<acp.PromptResponse> {
    const session = this.sessionManager.getSession(params.sessionId);
    if (!session) {
      throw new acp.RequestError(
        -32602,
        `Session not found: ${params.sessionId}`,
      );
    }
    return session.prompt(params);
  }

  async setSessionMode(
    params: acp.SetSessionModeRequest,
  ): Promise<acp.SetSessionModeResponse> {
    const session = this.sessionManager.getSession(params.sessionId);
    if (!session) {
      throw new acp.RequestError(
        -32602,
        `Session not found: ${params.sessionId}`,
      );
    }
    return session.setMode(params.modeId);
  }

  async unstable_setSessionModel(
    params: acp.SetSessionModelRequest,
  ): Promise<acp.SetSessionModelResponse> {
    const session = this.sessionManager.getSession(params.sessionId);
    if (!session) {
      throw new acp.RequestError(
        -32602,
        `Session not found: ${params.sessionId}`,
      );
    }
    return params._meta
      ? session.setModel(
          params.modelId,
          params._meta as Record<string, unknown>,
        )
      : session.setModel(params.modelId);
  }
}
