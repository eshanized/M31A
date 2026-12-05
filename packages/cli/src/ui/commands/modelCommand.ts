import {
  DEFAULT_M31A_MODEL_AUTO,
  DEFAULT_MODEL_CONFIGS,
  M31A_MODEL_ALIAS_AUTO,
  M31A_MODEL_ALIAS_FLASH,
  M31A_MODEL_ALIAS_FLASH_LITE,
  M31A_MODEL_ALIAS_PRO,
  ModelSlashCommandEvent,
  NVIDIA_NIM_PROVIDER_ID,
  VALID_M31A_MODELS,
  logModelSlashCommand,
  normalizeProviderId,
} from '@m31a/core';
import {
  type CommandContext,
  CommandKind,
  type SlashCommand,
} from './types.js';
import { MessageType } from '../types.js';

function getValidModelNames(
  context: CommandContext,
  providerId?: string,
): Set<string> {
  const targetProvider = normalizeProviderId(
    providerId ??
      context.services.agentContext?.config?.getActiveProvider?.() ??
      NVIDIA_NIM_PROVIDER_ID,
  );
  const validModels = new Set<string>();

  if (targetProvider === NVIDIA_NIM_PROVIDER_ID) {
    for (const model of VALID_M31A_MODELS) {
      if (model !== 'none') validModels.add(model);
    }
    for (const key of Object.keys(
      DEFAULT_MODEL_CONFIGS.modelDefinitions ?? {},
    )) {
      validModels.add(key);
    }
    validModels.add(M31A_MODEL_ALIAS_AUTO);
    validModels.add(M31A_MODEL_ALIAS_PRO);
    validModels.add(M31A_MODEL_ALIAS_FLASH);
    validModels.add(M31A_MODEL_ALIAS_FLASH_LITE);
    validModels.add(DEFAULT_M31A_MODEL_AUTO);
  }

  const config = context.services.agentContext?.config;
  const serviceDefinitions = config
    ?.getModelConfigService?.()
    ?.getModelDefinitions?.();
  if (serviceDefinitions && targetProvider === NVIDIA_NIM_PROVIDER_ID) {
    for (const model of Object.keys(serviceDefinitions)) {
      validModels.add(model);
    }
  }

  const snapshot = config
    ?.getModelCatalogueService?.()
    ?.getSnapshotSync(targetProvider);
  if (snapshot) {
    for (const model of snapshot.models) {
      if (model.status !== 'deprecated') {
        validModels.add(model.id);
      }
    }
  }

  const modelConfigs = context.services.settings?.merged?.modelConfigs;
  if (modelConfigs?.customAliases) {
    for (const alias of Object.keys(modelConfigs.customAliases)) {
      validModels.add(alias);
    }
  }
  if (modelConfigs?.modelDefinitions) {
    for (const model of Object.keys(modelConfigs.modelDefinitions)) {
      validModels.add(model);
    }
  }

  return validModels;
}

const setModelCommand: SlashCommand = {
  name: 'set',
  description:
    'Set the model to use. Usage: /model set <model-name> [--provider <id>] [--persist]',
  kind: CommandKind.BUILT_IN,
  autoExecute: false,
  requiresArgs: true,
  action: async (context: CommandContext, args: string) => {
    const parts = args.trim().split(/\s+/).filter(Boolean);
    const persist = parts.includes('--persist');
    let explicitProvider: string | undefined;
    const nonFlagParts: string[] = [];

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (!part) {
        continue;
      }
      if (part === '--persist') {
        continue;
      }
      if (part === '--provider' && i + 1 < parts.length) {
        explicitProvider = parts[++i];
        continue;
      }
      if (part.startsWith('--provider=')) {
        explicitProvider = part.slice('--provider='.length);
        continue;
      }
      nonFlagParts.push(part);
    }

    const modelName = nonFlagParts[0];
    if (!modelName) {
      context.ui.addItem({
        type: MessageType.ERROR,
        text: 'Usage: /model set <model-name> [--provider <id>] [--persist]',
      });
      return;
    }
    const agentConfig = context.services.agentContext?.config;
    const targetProvider = normalizeProviderId(
      explicitProvider ??
        agentConfig?.getActiveProvider?.() ??
        NVIDIA_NIM_PROVIDER_ID,
    );

    if (!explicitProvider && targetProvider === NVIDIA_NIM_PROVIDER_ID) {
      const validModels = getValidModelNames(context, targetProvider);
      if (!validModels.has(modelName)) {
        context.ui.addItem({
          type: MessageType.ERROR,
          text: `Invalid model "${modelName}". Run /model to view and select from available models.`,
        });
        return;
      }
    }

    if (agentConfig) {
      if (
        typeof agentConfig.selectModel === 'function' &&
        (explicitProvider || targetProvider !== NVIDIA_NIM_PROVIDER_ID)
      ) {
        try {
          await agentConfig.selectModel(
            { providerId: targetProvider, modelId: modelName },
            { isTemporary: !persist },
          );
        } catch (err) {
          context.ui.addItem({
            type: MessageType.ERROR,
            text: `Failed to switch model: ${
              err instanceof Error ? err.message : String(err)
            }`,
          });
          return;
        }
      } else {
        agentConfig.setModel(modelName, !persist);
      }

      const event = new ModelSlashCommandEvent(modelName);
      logModelSlashCommand(agentConfig, event);

      context.ui.addItem({
        type: MessageType.INFO,
        text: `Model set to ${modelName}${
          explicitProvider ? ` (${targetProvider})` : ''
        }${persist ? ' (persisted)' : ''}`,
      });
    }
  },
  completion: async (context: CommandContext, partialArg: string) => {
    const validModels = Array.from(getValidModelNames(context));
    return validModels.filter((model) => model.startsWith(partialArg));
  },
};

const manageModelCommand: SlashCommand = {
  name: 'manage',
  description: 'Opens a dialog to configure the model',
  kind: CommandKind.BUILT_IN,
  autoExecute: true,
  action: async (_context: CommandContext) => ({
    type: 'dialog',
    dialog: 'model',
  }),
};

export const modelCommand: SlashCommand = {
  name: 'model',
  description: 'Manage model configuration',
  kind: CommandKind.BUILT_IN,
  autoExecute: false,
  subCommands: [manageModelCommand, setModelCommand],
  action: async (context: CommandContext, args: string) => {
    if (args.trim().length > 0) {
      return setModelCommand.action?.(context, args);
    }
    return manageModelCommand.action?.(context, args);
  },
};
