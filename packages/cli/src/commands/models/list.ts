import type { CommandModule } from 'yargs';
import {
  type Config,
  type DiscoveredModel,
  type ProviderCatalogueSnapshot,
  NVIDIA_NIM_PROVIDER_ID,
  tokenLimit,
  outputTokenLimit,
  DEFAULT_TOKEN_LIMIT,
  filterActiveChatModels,
  getAuthTypeFromEnv,
  normalizeProviderId,
  debugLogger,
} from '@m31a/core';
import chalk from 'chalk';
import { loadSettings, type LoadedSettings } from '../../config/settings.js';
import { validateAuthMethod } from '../../config/auth.js';
import { loadCliConfig, type CliArgs } from '../../config/config.js';
import { buildAvailableModels } from '../../acp/acpUtils.js';
import { exitCli } from '../utils.js';
import { initializeOutputListenersAndFlush } from '../../m31a.js';

export interface ModelListing {
  modelId: string;
  id: string;
  providerId?: string;
  providerDisplayName?: string;
  name: string;
  displayName: string;
  description: string;
  tier?: string;
  contextLimits: {
    inputTokens: number;
    outputTokens?: number;
  };
}

export interface HandleListModelsOptions {
  outputFormat?: 'text' | 'json';
  provider?: string;
  all?: boolean;
  free?: boolean;
  refresh?: boolean;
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

export function getModelListings(
  config: Config,
  settings: LoadedSettings,
): ModelListing[] {
  const { availableModels } = buildAvailableModels(config, settings);

  return (availableModels ?? []).map((m) => {
    const inputTokens = tokenLimit(m.modelId) ?? DEFAULT_TOKEN_LIMIT;
    const outputTokens = outputTokenLimit(m.modelId);
    return {
      modelId: m.modelId,
      id: m.modelId,
      name: m.name ?? m.modelId,
      displayName: m.name ?? m.modelId,
      description: m.description ?? '',
      contextLimits: {
        inputTokens,
        ...(outputTokens !== undefined ? { outputTokens } : {}),
      },
    };
  });
}

function serializeProviderModel(model: DiscoveredModel) {
  return {
    id: model.id,
    modelId: model.id,
    providerId: model.providerId,
    name: model.name ?? model.id,
    ...(model.description ? { description: model.description } : {}),
    ...(model.family ? { family: model.family } : {}),
    ...(model.contextLength !== undefined
      ? { contextLength: model.contextLength }
      : {}),
    ...(model.maxOutputTokens !== undefined
      ? { maxOutputTokens: model.maxOutputTokens }
      : {}),
    ...(model.inputModalities
      ? { inputModalities: model.inputModalities }
      : {}),
    ...(model.outputModalities
      ? { outputModalities: model.outputModalities }
      : {}),
    capabilities: model.capabilities,
    ...(model.pricing ? { pricing: model.pricing } : {}),
    status: model.status ?? 'unknown',
    availability: model.availability ?? 'live',
  };
}

function getSnapshotDisplayModels(
  snapshot: ProviderCatalogueSnapshot,
  freeOnly: boolean = false,
): DiscoveredModel[] {
  const activeModels = filterActiveChatModels(snapshot.models);
  const filtered = freeOnly
    ? activeModels.filter((m) => m.pricing?.isFree === true)
    : activeModels;
  const hasFree = filtered.some((m) => m.pricing?.isFree === true);
  if (!hasFree) {
    return filtered;
  }
  return [...filtered].sort((a, b) => {
    const aFree = a.pricing?.isFree === true ? 0 : 1;
    const bFree = b.pricing?.isFree === true ? 0 : 1;
    if (aFree !== bFree) return aFree - bFree;
    return (a.name ?? a.id).localeCompare(b.name ?? b.id);
  });
}

function serializeProviderSnapshot(
  snapshot: ProviderCatalogueSnapshot,
  freeOnly: boolean = false,
) {
  const activeModels = getSnapshotDisplayModels(snapshot, freeOnly);
  return {
    providerId: snapshot.providerId,
    providerDisplayName: snapshot.displayName,
    status: snapshot.status,
    fetchedAt: snapshot.fetchedAt ?? null,
    isStale: snapshot.isStale,
    fromCache: snapshot.fromCache,
    ...(snapshot.error ? { error: snapshot.error } : {}),
    models: activeModels.map(serializeProviderModel),
  };
}

function writeSnapshotsText(
  snapshots: ProviderCatalogueSnapshot[],
  freeOnly: boolean = false,
): void {
  for (const snapshot of snapshots) {
    const activeModels = getSnapshotDisplayModels(snapshot, freeOnly);
    const freeCount = activeModels.filter(
      (m) => m.pricing?.isFree === true,
    ).length;
    const freshness = snapshot.fetchedAt
      ? new Date(snapshot.fetchedAt).toISOString()
      : 'never';
    const countLabel = freeOnly
      ? `${activeModels.length} free models`
      : `${activeModels.length} models${freeCount > 0 ? ` (${freeCount} free)` : ''}`;
    process.stdout.write(
      `${chalk.bold(snapshot.displayName)} (${snapshot.providerId}) · status: ${snapshot.status}${
        snapshot.isStale ? ' (stale cache)' : ''
      } · refreshed: ${freshness} · ${countLabel}\n`,
    );
    if (snapshot.error) {
      process.stdout.write(`  Note: ${snapshot.error.message}\n`);
    }
    for (const model of activeModels) {
      const displayName =
        model.name && model.name !== model.id
          ? `${model.id} (${model.name})`
          : model.id;
      const ctxText =
        model.contextLength !== undefined
          ? `${model.contextLength.toLocaleString()} ctx`
          : 'ctx unknown';
      const outText =
        model.maxOutputTokens !== undefined
          ? ` / ${model.maxOutputTokens.toLocaleString()} out`
          : '';
      const priceText = model.pricing?.isFree
        ? ' · Free'
        : model.pricing?.inputPerMillion !== undefined &&
            model.pricing?.outputPerMillion !== undefined
          ? ` · $${model.pricing.inputPerMillion}/$${model.pricing.outputPerMillion} per 1M`
          : '';
      process.stdout.write(
        `  - ${chalk.bold(displayName)} [${ctxText}${outText}${priceText}]\n`,
      );
    }
    process.stdout.write('\n');
  }
}

export async function handleList(
  options?: HandleListModelsOptions,
): Promise<void> {
  const workspaceDir = process.cwd();
  const settings = options?.loadedSettings ?? loadSettings(workspaceDir);
  const argv: CliArgs = {
    ...DEFAULT_CLI_ARGS,
    ...options?.argv,
    ...(options?.provider ? { provider: options.provider } : {}),
    isCommand: true,
  };

  const config = await loadCliConfig(
    settings.merged,
    'models-list-session',
    argv,
    {
      cwd: workspaceDir,
      skipExtensions: true,
      loadedSettings: settings,
    },
  );

  initializeOutputListenersAndFlush(config);

  await config.storage.initialize();

  const useProviderCatalogue =
    Boolean(options?.all) ||
    Boolean(options?.provider) ||
    Boolean(options?.refresh) ||
    typeof config.getModelCatalogueService === 'function';

  if (
    !options?.all &&
    !options?.provider &&
    typeof config.getModelCatalogueService !== 'function'
  ) {
    const authConfig = settings.merged.security?.auth;
    const authType = authConfig?.selectedType || getAuthTypeFromEnv();
    const enforcedType = authConfig?.enforcedType;
    if (enforcedType && authType !== enforcedType) {
      const message = authType
        ? `The enforced authentication type is '${enforcedType}', but the current type is '${authType}'. Please re-authenticate with the correct type.`
        : `The auth type '${enforcedType}' is enforced, but no authentication is configured.`;
      throw new Error(message);
    }

    if (authType && !authConfig?.useExternal) {
      try {
        const authError = await validateAuthMethod(authType);
        if (authError) {
          throw new Error(authError);
        }
        config.isBrowserLaunchSuppressed = () => true;
        await config.refreshAuth(authType);
      } catch (e) {
        if (enforcedType) {
          throw e;
        }
        debugLogger.debug(
          'Failed to refresh auth for models list, falling back to default catalog:',
          e,
        );
      }
    }

    const models = getModelListings(config, settings);

    if (options?.outputFormat === 'json') {
      process.stdout.write(JSON.stringify(models, null, 2) + '\n');
      return;
    }

    process.stdout.write(chalk.bold('Available Models:') + '\n\n');
    for (const model of models) {
      process.stdout.write(`${chalk.bold(model.modelId)} (${model.name})\n`);
      if (model.description) {
        process.stdout.write(`  Description:   ${model.description}\n`);
      }
      const outputLimitText =
        model.contextLimits.outputTokens !== undefined
          ? ` / ${model.contextLimits.outputTokens.toLocaleString()} output tokens`
          : '';
      process.stdout.write(
        `  Context limit: ${model.contextLimits.inputTokens.toLocaleString()} input tokens${outputLimitText}\n\n`,
      );
    }
    return;
  }

  if (useProviderCatalogue) {
    const catalogue = config.getModelCatalogueService();
    const forceRefresh = options?.refresh === true;

    const requestedProvider = options?.provider;
    if (options?.all || requestedProvider) {
      const snapshots = options?.all
        ? await catalogue.getAllProviderModels({ forceRefresh })
        : [
            await catalogue.getProviderModels(
              normalizeProviderId(requestedProvider ?? NVIDIA_NIM_PROVIDER_ID),
              { forceRefresh },
            ),
          ];

      if (options?.outputFormat === 'json') {
        process.stdout.write(
          JSON.stringify(
            {
              providers: snapshots.map((snapshot) =>
                serializeProviderSnapshot(snapshot, options?.free === true),
              ),
            },
            null,
            2,
          ) + '\n',
        );
        return;
      }

      process.stdout.write(chalk.bold('Available Models:') + '\n\n');
      writeSnapshotsText(snapshots, options?.free === true);
      return;
    }

    // Active provider path when ModelCatalogueService is available
    const activeProvider =
      config.getActiveProvider?.() ??
      config.getProvider?.() ??
      NVIDIA_NIM_PROVIDER_ID;
    const snapshot = await catalogue.getProviderModels(activeProvider, {
      forceRefresh,
    });
    const activeModels = getSnapshotDisplayModels(
      snapshot,
      options?.free === true,
    );

    if (options?.outputFormat === 'json') {
      if (activeModels.length > 0) {
        const listings = activeModels.map((m) => ({
          modelId: m.id,
          id: m.id,
          providerId: snapshot.providerId,
          providerDisplayName: snapshot.displayName,
          name: m.name ?? m.id,
          displayName: m.name ?? m.id,
          description: m.description ?? '',
          contextLimits: {
            inputTokens: m.contextLength ?? tokenLimit(m.id),
            ...(m.maxOutputTokens !== undefined
              ? { outputTokens: m.maxOutputTokens }
              : {}),
          },
          capabilities: m.capabilities,
          ...(m.pricing ? { pricing: m.pricing } : {}),
          availability: m.availability ?? 'live',
          discoveryStatus: snapshot.status,
          isStale: snapshot.isStale,
        }));
        process.stdout.write(JSON.stringify(listings, null, 2) + '\n');
        return;
      }
      if (activeProvider === NVIDIA_NIM_PROVIDER_ID && !options?.free) {
        const fallbackListings = getModelListings(config, settings);
        process.stdout.write(JSON.stringify(fallbackListings, null, 2) + '\n');
        return;
      }
      process.stdout.write(
        JSON.stringify(
          [serializeProviderSnapshot(snapshot, options?.free === true)],
          null,
          2,
        ) + '\n',
      );
      return;
    }

    process.stdout.write(chalk.bold('Available Models:') + '\n\n');
    if (
      activeModels.length > 0 ||
      activeProvider !== NVIDIA_NIM_PROVIDER_ID ||
      options?.free
    ) {
      writeSnapshotsText([snapshot], options?.free === true);
      return;
    }

    const fallbackModels = getModelListings(config, settings);
    if (snapshot.error) {
      process.stdout.write(
        chalk.yellow(
          `Discovery status (${snapshot.displayName}): ${snapshot.error.message}\n\n`,
        ),
      );
    }
    for (const model of fallbackModels) {
      process.stdout.write(`${chalk.bold(model.modelId)} (${model.name})\n`);
      if (model.description) {
        process.stdout.write(`  Description:   ${model.description}\n`);
      }
      const outputLimitText =
        model.contextLimits.outputTokens !== undefined
          ? ` / ${model.contextLimits.outputTokens.toLocaleString()} output tokens`
          : '';
      process.stdout.write(
        `  Context limit: ${model.contextLimits.inputTokens.toLocaleString()} input tokens${outputLimitText}\n\n`,
      );
    }
  }
}

interface ListArgs extends Partial<CliArgs> {
  'output-format'?: string;
  provider?: string;
  all?: boolean;
  free?: boolean;
  refresh?: boolean;
  loadedSettings?: LoadedSettings;
}

export const listCommand: CommandModule<object, ListArgs> = {
  command: ['$0', 'list'],
  describe: 'Lists available models.',
  builder: (yargs) =>
    yargs
      .option('output-format', {
        alias: 'o',
        type: 'string',
        describe: 'The format of the CLI output.',
        choices: ['text', 'json'],
        default: 'text',
      })
      .option('provider', {
        alias: 'p',
        type: 'string',
        describe:
          'List models for a specific provider (nvidia-nim, groq, openrouter, tokenrouter, orcarouter, or custom).',
      })
      .option('all', {
        alias: 'a',
        type: 'boolean',
        describe: 'List models across all built-in and configured providers.',
        default: false,
      })
      .option('free', {
        type: 'boolean',
        describe: 'Show only free models when provider pricing is available.',
        default: false,
      })
      .option('refresh', {
        type: 'boolean',
        describe: 'Force a live refresh of the provider catalogue.',
        default: false,
      }),
  handler: async (argv) => {
    const outputFormat = argv['output-format'] === 'json' ? 'json' : 'text';
    let exitCode: number | undefined;
    try {
      await handleList({
        outputFormat,
        provider: argv.provider,
        all: argv.all,
        free: argv.free,
        refresh: argv.refresh,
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
