import type { CommandModule } from 'yargs';
import {
  BUILT_IN_PROVIDER_IDS,
  NVIDIA_NIM_PROVIDER_ID,
  normalizeProviderId,
  type ProviderCatalogueSnapshot,
} from '@m31a/core';
import chalk from 'chalk';
import { loadSettings, type LoadedSettings } from '../../config/settings.js';
import { loadCliConfig, type CliArgs } from '../../config/config.js';
import { exitCli } from '../utils.js';
import { initializeOutputListenersAndFlush } from '../../m31a.js';

export interface HandleRefreshOptions {
  provider?: string;
  all?: boolean;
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

function serializeSnapshotSummary(snapshot: ProviderCatalogueSnapshot) {
  return {
    providerId: snapshot.providerId,
    displayName: snapshot.displayName,
    status: snapshot.status,
    modelCount: snapshot.models.length,
    fetchedAt: snapshot.fetchedAt ?? null,
    isStale: snapshot.isStale,
    fromCache: snapshot.fromCache,
    ...(snapshot.error ? { error: snapshot.error } : {}),
  };
}

export async function handleRefresh(
  options?: HandleRefreshOptions,
): Promise<ProviderCatalogueSnapshot[]> {
  const workspaceDir = process.cwd();
  const settings = options?.loadedSettings ?? loadSettings(workspaceDir);
  const argv: CliArgs = {
    ...DEFAULT_CLI_ARGS,
    ...options?.argv,
    isCommand: true,
  };

  const config = await loadCliConfig(
    settings.merged,
    'models-refresh-session',
    argv,
    {
      cwd: workspaceDir,
      loadedSettings: settings,
    },
  );
  initializeOutputListenersAndFlush(config);
  await config.storage.initialize();

  const catalogue = config.getModelCatalogueService();
  let snapshots: ProviderCatalogueSnapshot[];
  if (options?.all) {
    snapshots = await catalogue.refreshAll();
  } else {
    const targetProvider = normalizeProviderId(
      options?.provider ??
        config.getActiveProvider?.() ??
        config.getProvider?.() ??
        NVIDIA_NIM_PROVIDER_ID,
    );
    snapshots = [await catalogue.refreshProvider(targetProvider)];
  }

  if (options?.outputFormat === 'json') {
    process.stdout.write(
      JSON.stringify(
        {
          providers: snapshots.map(serializeSnapshotSummary),
        },
        null,
        2,
      ) + '\n',
    );
    return snapshots;
  }

  process.stdout.write(chalk.bold('Model Catalogue Refresh:') + '\n\n');
  for (const snap of snapshots) {
    const statusLabel =
      snap.status === 'connected'
        ? chalk.green(snap.status)
        : snap.status === 'stale'
          ? chalk.yellow(snap.status)
          : chalk.red(snap.status);
    process.stdout.write(
      `${chalk.bold(snap.displayName)} (${snap.providerId}): ${statusLabel} · ${snap.models.length} models\n`,
    );
    if (snap.error) {
      process.stdout.write(`  Note: ${snap.error.message}\n`);
    }
  }
  return snapshots;
}

interface RefreshArgs extends Partial<CliArgs> {
  provider?: string;
  all?: boolean;
  'output-format'?: string;
  loadedSettings?: LoadedSettings;
}

export const refreshCommand: CommandModule<object, RefreshArgs> = {
  command: 'refresh',
  describe: 'Refreshes cached provider model catalogues.',
  builder: (yargs) =>
    yargs
      .option('provider', {
        alias: 'p',
        type: 'string',
        describe: `Provider ID to refresh (${BUILT_IN_PROVIDER_IDS.join(', ')}, or custom).`,
      })
      .option('all', {
        alias: 'a',
        type: 'boolean',
        describe: 'Refresh all configured and built-in providers.',
        default: false,
      })
      .option('output-format', {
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
      const snapshots = await handleRefresh({
        provider: argv.provider,
        all: argv.all,
        outputFormat,
        loadedSettings: argv.loadedSettings,
        argv,
      });
      if (snapshots.some((snapshot) => snapshot.status === 'auth_failed')) {
        process.exitCode = 1;
        exitCode = 1;
      }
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
