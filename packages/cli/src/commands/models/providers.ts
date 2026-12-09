import type { CommandModule } from 'yargs';
import {
  NVIDIA_NIM_PROVIDER_ID,
  ProviderRegistry,
  listBuiltInProviderMetadata,
  resolveProviderApiKey,
  type Config,
} from '@m31a/core';
import chalk from 'chalk';
import { loadSettings, type LoadedSettings } from '../../config/settings.js';
import { loadCliConfig, type CliArgs } from '../../config/config.js';
import { exitCli } from '../utils.js';
import { initializeOutputListenersAndFlush } from '../../m31a.js';

export interface ProviderSummaryOutput {
  id: string;
  displayName: string;
  description: string;
  defaultBaseUrl: string;
  apiKeyEnvVar?: string;
  accountIdEnvVar?: string;
  isBuiltIn: boolean;
  active: boolean;
  configured: boolean;
  credentialSource: string;
}

export interface HandleProvidersOptions {
  outputFormat?: 'text' | 'json';
  loadedSettings?: LoadedSettings;
  argv?: Partial<CliArgs>;
}

const DEFAULT_CLI_ARGS: CliArgs = {
  model: undefined,
  sandbox: undefined,
  debug: false,
  prompt: undefined,
  promptInteractive: undefined,
  query: undefined,
  yolo: undefined,
  approvalMode: undefined,
  policy: undefined,
  adminPolicy: undefined,
  allowedMcpServerNames: undefined,
  allowedTools: undefined,
  extensions: undefined,
  listExtensions: undefined,
  listModels: undefined,
  resume: undefined,
  sessionId: undefined,
  listSessions: undefined,
  deleteSession: undefined,
  includeDirectories: undefined,
  screenReader: undefined,
  useWriteTodos: undefined,
  outputFormat: undefined,
  fakeResponses: undefined,
  recordResponses: undefined,
  rawOutput: undefined,
  acceptRawOutputRisk: undefined,
  skipTrust: undefined,
  isCommand: true,
};

export async function getProviderListings(
  config: Config,
): Promise<ProviderSummaryOutput[]> {
  const activeProvider =
    config.getActiveProvider?.() ??
    config.getProvider?.() ??
    NVIDIA_NIM_PROVIDER_ID;
  const registry = new ProviderRegistry({
    providers: config.getProviders?.(),
    env: { ...process.env, ...(config.env ?? {}) },
  });

  const builtIns = listBuiltInProviderMetadata();
  const seen = new Set<string>();
  const results: ProviderSummaryOutput[] = [];

  for (const meta of builtIns) {
    seen.add(meta.id);
    const providerCfg = registry.getProvider(meta.id);
    const keyRes = await resolveProviderApiKey(meta.id, {
      providerConfigApiKey: providerCfg?.apiKey,
    });
    results.push({
      id: meta.id,
      displayName: meta.displayName,
      description: meta.description,
      defaultBaseUrl: providerCfg?.baseUrl ?? meta.defaultBaseUrl,
      ...(meta.apiKeyEnvVar ? { apiKeyEnvVar: meta.apiKeyEnvVar } : {}),
      ...(meta.accountIdEnvVar
        ? { accountIdEnvVar: meta.accountIdEnvVar }
        : {}),
      isBuiltIn: true,
      active: activeProvider === meta.id,
      configured:
        Boolean(keyRes.apiKey) &&
        (!meta.accountIdEnvVar ||
          /^[a-f0-9]{32}$/i.test(
            (
              process.env[meta.accountIdEnvVar] ??
              config.env?.[meta.accountIdEnvVar] ??
              ''
            ).trim(),
          )),
      credentialSource: keyRes.source,
    });
  }

  for (const id of registry.listProviders()) {
    if (seen.has(id)) {
      continue;
    }
    const providerCfg = registry.getProvider(id);
    const meta = registry.getProviderMetadata(id);
    if (!providerCfg) continue;
    const keyRes = await resolveProviderApiKey(id, {
      providerConfigApiKey: providerCfg.apiKey,
    });
    results.push({
      id,
      displayName: meta?.displayName ?? id,
      description:
        meta?.description ?? `Custom provider (${providerCfg.baseUrl})`,
      defaultBaseUrl: providerCfg.baseUrl,
      isBuiltIn: false,
      active: activeProvider === id,
      configured: !meta?.requiresApiKey || Boolean(keyRes.apiKey),
      credentialSource: keyRes.source,
    });
  }

  return results;
}

export async function handleProviders(
  options?: HandleProvidersOptions,
): Promise<void> {
  const workspaceDir = process.cwd();
  const settings = options?.loadedSettings ?? loadSettings(workspaceDir);
  const argv: CliArgs = {
    ...DEFAULT_CLI_ARGS,
    ...options?.argv,
    isCommand: true,
  };

  const config = await loadCliConfig(
    settings.merged,
    'models-providers-session',
    argv,
    {
      cwd: workspaceDir,
      skipExtensions: true,
      loadedSettings: settings,
    },
  );
  initializeOutputListenersAndFlush(config);
  await config.storage.initialize();

  const providers = await getProviderListings(config);

  if (options?.outputFormat === 'json') {
    process.stdout.write(JSON.stringify({ providers }, null, 2) + '\n');
    return;
  }

  process.stdout.write(chalk.bold('Available Providers:') + '\n\n');
  for (const provider of providers) {
    const activeBadge = provider.active ? chalk.green(' [active]') : '';
    const statusBadge = provider.configured
      ? chalk.green(`configured (${provider.credentialSource})`)
      : chalk.yellow('not configured');
    process.stdout.write(
      `${chalk.bold(provider.displayName)} (${provider.id})${activeBadge} · ${statusBadge}\n`,
    );
    process.stdout.write(`  Endpoint: ${provider.defaultBaseUrl}\n`);
    if (provider.apiKeyEnvVar) {
      process.stdout.write(`  Env var:  ${provider.apiKeyEnvVar}\n`);
    }
    process.stdout.write(`  ${provider.description}\n\n`);
  }
}

interface ProvidersArgs extends Partial<CliArgs> {
  'output-format'?: string;
  loadedSettings?: LoadedSettings;
}

export const providersCommand: CommandModule<object, ProvidersArgs> = {
  command: 'providers',
  describe: 'Lists available LLM providers and their configuration status.',
  builder: (yargs) =>
    yargs.option('output-format', {
      alias: 'o',
      type: 'string',
      describe: 'The format of the CLI output.',
      choices: ['text', 'json'],
      default: 'text',
    }),
  handler: async (argv) => {
    const outputFormat = argv['output-format'] === 'json' ? 'json' : 'text';
    let exitCode: number | undefined;
    try {
      await handleProviders({
        outputFormat,
        loadedSettings: argv.loadedSettings,
        argv,
      });
    } catch (error) {
      process.stderr.write(
        'Error: ' +
          (error instanceof Error
            ? error.stack || error.message
            : String(error)) +
          '\n',
      );
      process.exitCode = 1;
      exitCode = 1;
    } finally {
      if (exitCode !== undefined) {
        await exitCli(exitCode);
      } else {
        await exitCli();
      }
    }
  },
};
