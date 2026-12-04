import { type CommandModule } from 'yargs';
import { loadSettings, SettingScope } from '../../config/settings.js';
import { requestConsentNonInteractive } from '../../config/extensions/consent.js';
import { ExtensionManager } from '../../config/extension-manager.js';
import { debugLogger, FatalConfigError, getErrorMessage } from '@m31a/core';
import { promptForSetting } from '../../config/extensions/extensionSettings.js';
import { exitCli } from '../utils.js';
import { McpServerEnablementManager } from '../../config/mcp/mcpServerEnablement.js';

interface EnableArgs {
  name: string;
  scope?: string;
}

function parseScope(scope: string): SettingScope {
  switch (scope.toLowerCase()) {
    case 'workspace':
      return SettingScope.Workspace;
    case 'system':
      return SettingScope.System;
    case 'systemdefaults':
      return SettingScope.SystemDefaults;
    case 'user':
    default:
      return SettingScope.User;
  }
}

export async function handleEnable(args: EnableArgs) {
  const workingDir = process.cwd();
  const loadedSettings = loadSettings(workingDir);
  const extensionManager = new ExtensionManager({
    workspaceDir: workingDir,
    requestConsent: requestConsentNonInteractive,
    requestSetting: promptForSetting,
    settings: loadedSettings.merged,
  });
  await extensionManager.loadExtensions();

  try {
    if (args.scope) {
      await extensionManager.enableExtension(args.name, parseScope(args.scope));
    } else {
      await extensionManager.enableExtension(args.name, SettingScope.User);
      const workspaceReadOnly =
        loadedSettings.workspace?.readOnly ??
        (loadedSettings.workspace
          ? loadedSettings.workspace.path === '' ||
            loadedSettings.workspace.path === loadedSettings.user?.path
          : false);
      if (!workspaceReadOnly) {
        await extensionManager.enableExtension(
          args.name,
          SettingScope.Workspace,
        );
      }
    }

    // Auto-enable any disabled MCP servers for this extension
    const extension = extensionManager
      .getExtensions()
      .find((e) => e.name === args.name);

    if (extension?.mcpServers) {
      const mcpEnablementManager = McpServerEnablementManager.getInstance();
      const enabledServers = await mcpEnablementManager.autoEnableServers(
        Object.keys(extension.mcpServers ?? {}),
      );

      for (const serverName of enabledServers) {
        debugLogger.log(
          `MCP server '${serverName}' was disabled - now enabled.`,
        );
      }
      // Note: No restartServer() - CLI exits immediately, servers load on next session
    }

    if (args.scope) {
      debugLogger.log(
        `Extension "${args.name}" successfully enabled for scope "${args.scope}".`,
      );
    } else {
      debugLogger.log(
        `Extension "${args.name}" successfully enabled in all scopes.`,
      );
    }
  } catch (error) {
    throw new FatalConfigError(getErrorMessage(error));
  }
}

export const enableCommand: CommandModule = {
  command: 'enable [--scope] <name>',
  describe: 'Enables an extension.',
  builder: (yargs) =>
    yargs
      .positional('name', {
        describe: 'The name of the extension to enable.',
        type: 'string',
      })
      .option('scope', {
        describe:
          'The scope to enable the extension in. If not set, will be enabled in all scopes.',
        type: 'string',
      })
      .check((argv) => {
        if (
          argv.scope &&
          !Object.values(SettingScope)
            .map((s) => s.toLowerCase())
            .includes(argv.scope.toLowerCase())
        ) {
          throw new Error(
            `Invalid scope: ${argv.scope}. Please use one of ${Object.values(
              SettingScope,
            )
              .map((s) => s.toLowerCase())
              .join(', ')}.`,
          );
        }
        return true;
      }),
  handler: async (argv) => {
    await handleEnable({
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
      name: argv['name'] as string,
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
      scope: argv['scope'] as string,
    });
    await exitCli();
  },
};
