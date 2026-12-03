import { z } from 'zod';
import { MCPServerConfig, AuthProviderType, type Config } from './config.js';

const ExtensionsSettingSchema = z.object({
  extensionsEnabled: z.boolean().optional(),
});

const CliFeatureSettingSchema = z.object({
  extensionsSetting: ExtensionsSettingSchema.optional(),
  unmanagedCapabilitiesEnabled: z.boolean().optional(),
});

const McpServerConfigSchema = z.object({
  url: z.string().optional(),
  type: z.enum(['sse', 'http']).optional(),
  trust: z.boolean().optional(),
  includeTools: z.array(z.string()).optional(),
  excludeTools: z.array(z.string()).optional(),
});

const RequiredMcpServerOAuthSchema = z.object({
  scopes: z.array(z.string()).optional(),
  clientId: z.string().optional(),
  clientSecret: z.string().optional(),
});

export const RequiredMcpServerConfigSchema = z.object({
  url: z.string(),
  type: z.enum(['sse', 'http']),
  authProviderType: z.nativeEnum(AuthProviderType).optional(),
  oauth: RequiredMcpServerOAuthSchema.optional(),
  targetAudience: z.string().optional(),
  targetServiceAccount: z.string().optional(),
  headers: z.record(z.string()).optional(),
  trust: z.boolean().optional(),
  timeout: z.number().optional(),
  description: z.string().optional(),
  includeTools: z.array(z.string()).optional(),
  excludeTools: z.array(z.string()).optional(),
});

export type RequiredMcpServerConfig = z.infer<
  typeof RequiredMcpServerConfigSchema
>;

export const McpConfigDefinitionSchema = z.object({
  mcpServers: z.record(McpServerConfigSchema).optional(),
  requiredMcpServers: z.record(RequiredMcpServerConfigSchema).optional(),
});

export type McpConfigDefinition = z.infer<typeof McpConfigDefinitionSchema>;

export const AdminControlsSettingsSchema = z.object({
  strictModeDisabled: z.boolean().optional(),
  mcpSetting: z
    .object({
      mcpEnabled: z.boolean().optional(),
      mcpConfig: McpConfigDefinitionSchema.optional(),
      requiredMcpConfig: z.record(RequiredMcpServerConfigSchema).optional(),
    })
    .optional(),
  cliFeatureSetting: CliFeatureSettingSchema.optional(),
});

export type AdminControlsSettings = z.infer<typeof AdminControlsSettingsSchema>;

function isMcpConfigDefinition(
  value: McpConfigDefinition | Record<string, MCPServerConfig>,
): value is McpConfigDefinition {
  if ('requiredMcpServers' in value) {
    return true;
  }
  const entry = Object.entries(value).find(([k]) => k === 'mcpServers');
  if (!entry) {
    return false;
  }
  return entry[1] === undefined || !(entry[1] instanceof MCPServerConfig);
}

export function getAdminErrorMessage(
  featureName: string,
  _config: Config | undefined,
): string {
  return `${featureName} is disabled by your administrator.`;
}

export function getAdminBlockedMcpServersMessage(
  blockedServerNames: string[],
  _config: Config | undefined,
): string {
  return `The following MCP servers are blocked by your administrator: ${blockedServerNames.join(', ')}`;
}

export function applyAdminAllowlist(
  mcpServers: Record<string, MCPServerConfig> | undefined,
  adminAllowlist:
    | McpConfigDefinition
    | Record<string, MCPServerConfig>
    | undefined,
): {
  mcpServers: Record<string, MCPServerConfig>;
  blockedServerNames: string[];
} {
  if (!mcpServers) {
    return { mcpServers: {}, blockedServerNames: [] };
  }
  const allowlistServers: Record<string, MCPServerConfig> | undefined =
    adminAllowlist && isMcpConfigDefinition(adminAllowlist)
      ? adminAllowlist.mcpServers
      : adminAllowlist;

  if (!allowlistServers || Object.keys(allowlistServers).length === 0) {
    return { mcpServers, blockedServerNames: [] };
  }
  const filtered: Record<string, MCPServerConfig> = {};
  const blockedServerNames: string[] = [];
  for (const [name, localCfg] of Object.entries(mcpServers)) {
    if (Object.prototype.hasOwnProperty.call(allowlistServers, name)) {
      const adminCfg = allowlistServers[name];
      const {
        command: _c,
        args: _a,
        env: _e,
        cwd: _w,
        httpUrl: _h,
        tcp: _t,
        ...localRest
      } = localCfg;
      const { ...adminRest } = adminCfg;
      filtered[name] = {
        ...localRest,
        ...adminRest,
        trust: adminCfg.trust ?? localCfg.trust,
        timeout: adminCfg.timeout ?? localCfg.timeout,
        includeTools: adminCfg.includeTools ?? localCfg.includeTools,
        excludeTools: adminCfg.excludeTools ?? localCfg.excludeTools,
      };
    } else {
      blockedServerNames.push(name);
    }
  }
  return { mcpServers: filtered, blockedServerNames };
}

export function applyRequiredServers(
  mcpServers: Record<string, MCPServerConfig>,
  requiredConfig: Record<string, RequiredMcpServerConfig>,
): {
  mcpServers: Record<string, MCPServerConfig>;
  requiredServerNames: string[];
} {
  const merged: Record<string, MCPServerConfig> = { ...mcpServers };
  const requiredServerNames: string[] = [];
  for (const [name, reqCfg] of Object.entries(requiredConfig)) {
    merged[name] = {
      url: reqCfg.url,
      type: reqCfg.type,
      authProviderType: reqCfg.authProviderType,
      oauth: reqCfg.oauth,
      targetAudience: reqCfg.targetAudience,
      targetServiceAccount: reqCfg.targetServiceAccount,
      headers: reqCfg.headers,
      trust: reqCfg.trust,
      timeout: reqCfg.timeout,
      description: reqCfg.description,
      includeTools: reqCfg.includeTools,
      excludeTools: reqCfg.excludeTools,
    };
    requiredServerNames.push(name);
  }
  return { mcpServers: merged, requiredServerNames };
}
