import {
  type AnsiOutput,
  type Config,
  type ToolResult,
  type ToolCallConfirmationDetails,
  Kind,
  ApprovalMode,
  DEFAULT_M31A_MODEL,
  NVIDIA_NIM_PROVIDER_ID,
  filterActiveChatModels,
  getDisplayString,
  getProviderMetadata,
  tryResolveModelForProvider,
  ToolConfirmationOutcome,
} from '@m31a/core';
import type * as acp from '@agentclientprotocol/sdk';
import { z } from 'zod';
import type { LoadedSettings } from '../config/settings.js';

export function hasMeta(
  obj: unknown,
): obj is { _meta?: Record<string, unknown> } {
  return typeof obj === 'object' && obj !== null && '_meta' in obj;
}

export const RequestPermissionResponseSchema = z.object({
  outcome: z.discriminatedUnion('outcome', [
    z.object({ outcome: z.literal('cancelled') }),
    z.object({
      outcome: z.literal('selected'),
      optionId: z.string(),
    }),
  ]),
});

/**
 * Returns true if `value` is an {@link AnsiOutput}: an array of lines, where
 * each line is an array of tokens that each carry a `text` string.
 */
function isAnsiOutput(value: unknown): value is AnsiOutput {
  return (
    Array.isArray(value) &&
    value.every(
      (line: unknown) =>
        Array.isArray(line) &&
        line.every(
          (token: unknown) =>
            typeof token === 'object' &&
            token !== null &&
            'text' in token &&
            typeof token.text === 'string',
        ),
    )
  );
}

/**
 * Flattens an {@link AnsiOutput} into plain text by concatenating the token
 * texts of each line, joining the lines with newlines and trimming the result.
 */
function ansiOutputToPlainText(ansiOutput: AnsiOutput): string {
  return ansiOutput
    .map((line) => line.map((token) => token.text).join(''))
    .join('\n')
    .trim();
}

export function toToolCallContent(
  toolResult: ToolResult,
): acp.ToolCallContent | null {
  if (toolResult.returnDisplay) {
    if (typeof toolResult.returnDisplay === 'string') {
      return {
        type: 'content',
        content: { type: 'text', text: toolResult.returnDisplay },
      };
    } else if (isAnsiOutput(toolResult.returnDisplay)) {
      // Shell commands report their terminal output as AnsiOutput. Flatten it
      // to plain text so that the output is not dropped from the update.
      const text = ansiOutputToPlainText(toolResult.returnDisplay);
      if (!text) {
        return null;
      }
      return { type: 'content', content: { type: 'text', text } };
    } else {
      if ('fileName' in toolResult.returnDisplay) {
        return {
          type: 'diff',
          path:
            toolResult.returnDisplay.filePath ??
            toolResult.returnDisplay.fileName,
          oldText: toolResult.returnDisplay.originalContent,
          newText: toolResult.returnDisplay.newContent,
          _meta: {
            kind: !toolResult.returnDisplay.originalContent
              ? 'add'
              : toolResult.returnDisplay.newContent === ''
                ? 'delete'
                : 'modify',
          },
        };
      }
      if (toolResult.error?.message) {
        return {
          type: 'content',
          content: { type: 'text', text: toolResult.error.message },
        };
      }
      return null;
    }
  } else if (toolResult.error?.message) {
    return {
      type: 'content',
      content: { type: 'text', text: toolResult.error.message },
    };
  } else {
    return null;
  }
}

const basicPermissionOptions = [
  {
    optionId: ToolConfirmationOutcome.ProceedOnce,
    name: 'Allow',
    kind: 'allow_once',
  },
  {
    optionId: ToolConfirmationOutcome.Cancel,
    name: 'Reject',
    kind: 'reject_once',
  },
] as const;

export function toPermissionOptions(
  confirmation: ToolCallConfirmationDetails,
  config: Config,
  enablePermanentToolApproval: boolean = false,
): acp.PermissionOption[] {
  const disableAlwaysAllow = config.getDisableAlwaysAllow();
  const options: acp.PermissionOption[] = [];

  if (!disableAlwaysAllow) {
    switch (confirmation.type) {
      case 'edit':
        options.push({
          optionId: ToolConfirmationOutcome.ProceedAlways,
          name: 'Allow for this session',
          kind: 'allow_always',
        });
        if (enablePermanentToolApproval) {
          options.push({
            optionId: ToolConfirmationOutcome.ProceedAlwaysAndSave,
            name: 'Allow for this file in all future sessions',
            kind: 'allow_always',
          });
        }
        break;
      case 'exec':
        options.push({
          optionId: ToolConfirmationOutcome.ProceedAlways,
          name: 'Allow for this session',
          kind: 'allow_always',
        });
        if (enablePermanentToolApproval) {
          options.push({
            optionId: ToolConfirmationOutcome.ProceedAlwaysAndSave,
            name: 'Allow this command for all future sessions',
            kind: 'allow_always',
          });
        }
        break;
      case 'mcp': {
        const serverName = confirmation.serverName?.trim() || 'generic_server';
        const toolName = confirmation.toolName?.trim() || 'generic_tool';
        options.push(
          {
            optionId: ToolConfirmationOutcome.ProceedAlwaysServer,
            name: `Allow all "${serverName}" server tools for this session`,
            kind: 'allow_always',
          },
          {
            optionId: ToolConfirmationOutcome.ProceedAlwaysTool,
            name: `Allow tool "${toolName}" for this session`,
            kind: 'allow_always',
          },
        );
        if (enablePermanentToolApproval) {
          options.push({
            optionId: ToolConfirmationOutcome.ProceedAlwaysAndSave,
            name: `Allow tool "${toolName}" for all future sessions`,
            kind: 'allow_always',
          });
        }
        break;
      }
      case 'info':
        options.push({
          optionId: ToolConfirmationOutcome.ProceedAlways,
          name: 'Allow for this session',
          kind: 'allow_always',
        });
        if (enablePermanentToolApproval) {
          options.push({
            optionId: ToolConfirmationOutcome.ProceedAlwaysAndSave,
            name: 'Allow for all future sessions',
            kind: 'allow_always',
          });
        }
        break;
      case 'ask_user':
      case 'exit_plan_mode':
        // askuser and exit_plan_mode don't need "always allow" options
        break;
      default:
        // No "always allow" options for other types
        break;
    }
  }

  options.push(...basicPermissionOptions);

  // Exhaustive check
  switch (confirmation.type) {
    case 'edit':
    case 'exec':
    case 'mcp':
    case 'info':
    case 'ask_user':
    case 'exit_plan_mode':
    case 'sandbox_expansion':
      break;
    default: {
      const unreachable: never = confirmation;
      throw new Error(`Unexpected: ${unreachable}`);
    }
  }

  return options;
}

export function toAcpToolKind(kind: Kind): acp.ToolKind {
  switch (kind) {
    case Kind.Read:
    case Kind.Edit:
    case Kind.Execute:
    case Kind.Search:
    case Kind.Delete:
    case Kind.Move:
    case Kind.Think:
    case Kind.Fetch:
    case Kind.SwitchMode:
    case Kind.Other:
      return kind as acp.ToolKind;
    case Kind.Agent:
      return 'think';
    case Kind.Plan:
    case Kind.Communicate:
    default:
      return 'other';
  }
}

export function buildAvailableModes(isPlanEnabled: boolean): acp.SessionMode[] {
  const modes: acp.SessionMode[] = [
    {
      id: ApprovalMode.DEFAULT,
      name: 'Default',
      description: 'Prompts for approval',
    },
    {
      id: ApprovalMode.AUTO_EDIT,
      name: 'Auto Edit',
      description: 'Auto-approves edit tools',
    },
    {
      id: ApprovalMode.YOLO,
      name: 'YOLO',
      description: 'Auto-approves all tools',
    },
  ];

  if (isPlanEnabled) {
    modes.push({
      id: ApprovalMode.PLAN,
      name: 'Plan',
      description: 'Read-only mode',
    });
  }

  return modes;
}

export interface AcpAvailableModelInfo {
  modelId: string;
  name: string;
  description?: string;
  _meta?: Record<string, unknown>;
}

export function buildAvailableModels(
  config: Config,
  _settings: LoadedSettings,
): {
  availableModels: AcpAvailableModelInfo[];
  currentModelId: string;
} {
  const activeProvider =
    config.getActiveProvider?.() ??
    config.getProvider?.() ??
    NVIDIA_NIM_PROVIDER_ID;
  const preferredModel =
    config.getModel() ||
    (activeProvider === NVIDIA_NIM_PROVIDER_ID ? DEFAULT_M31A_MODEL : '');

  // Include cached/discovered provider-aware models when catalogue snapshots are loaded.
  const catalogue = config.getModelCatalogueService?.();
  if (catalogue) {
    const providerIds = catalogue.listKnownProviderIds();
    const discoveredModels: AcpAvailableModelInfo[] = [];
    for (const providerId of providerIds) {
      const snap = catalogue.getSnapshotSync(providerId);
      if (!snap || snap.models.length === 0) {
        continue;
      }
      const activeModels = filterActiveChatModels(snap.models);
      for (const m of activeModels) {
        discoveredModels.push({
          modelId: m.id,
          name:
            m.name && m.name !== m.id
              ? `${m.name} (${snap.displayName})`
              : `${m.id} (${snap.displayName})`,
          description:
            m.description ??
            `${snap.displayName} model${
              m.contextLength
                ? ` · ${m.contextLength.toLocaleString()} ctx`
                : ''
            }`,
          _meta: {
            providerId: m.providerId,
            providerDisplayName: snap.displayName,
            modelId: m.id,
            availability: m.availability ?? 'live',
          },
        });
      }
    }
    if (discoveredModels.length > 0) {
      if (
        preferredModel &&
        !discoveredModels.some(
          (item) =>
            item.modelId === preferredModel &&
            item._meta?.['providerId'] === activeProvider,
        )
      ) {
        const providerDisplay =
          getProviderMetadata(activeProvider)?.displayName ?? activeProvider;
        discoveredModels.unshift({
          modelId: preferredModel,
          name: `${getDisplayString(preferredModel)} (${providerDisplay})`,
          description: `${providerDisplay} active model`,
          _meta: {
            providerId: activeProvider,
            providerDisplayName: providerDisplay,
            modelId: preferredModel,
          },
        });
      }
      return {
        availableModels: discoveredModels,
        currentModelId: preferredModel,
      };
    }
  }

  // --- DYNAMIC PATH ---
  if (
    config.getExperimentalDynamicModelConfiguration?.() === true &&
    config.getModelConfigService
  ) {
    const options = config.getModelConfigService().getAvailableModelOptions({});

    return {
      availableModels: options.map((opt) => ({
        ...opt,
        _meta: {
          providerId: activeProvider,
          modelId: opt.modelId,
        },
      })),
      currentModelId: preferredModel,
    };
  }

  // --- DEFAULT PATH ---
  if (activeProvider !== NVIDIA_NIM_PROVIDER_ID && preferredModel) {
    const providerDisplay =
      getProviderMetadata(activeProvider)?.displayName ?? activeProvider;
    return {
      availableModels: [
        {
          modelId: preferredModel,
          name: `${preferredModel} (${providerDisplay})`,
          description: `${providerDisplay} active model`,
          _meta: {
            providerId: activeProvider,
            providerDisplayName: providerDisplay,
            modelId: preferredModel,
          },
        },
      ],
      currentModelId: preferredModel,
    };
  }

  // NIM fallback (no catalogue/dynamic models): advertise the documented
  // NIM default model. Concrete/discovered NIM models are handled by the
  // catalogue and dynamic paths above; the configured model is still
  // reported as currentModelId. Passing an arbitrary configured string
  // through here would advertise it as the "NIM default model".
  if (activeProvider === NVIDIA_NIM_PROVIDER_ID) {
    return {
      availableModels: [
        {
          modelId: DEFAULT_M31A_MODEL,
          name: getDisplayString(DEFAULT_M31A_MODEL),
          description: 'NVIDIA NIM default model',
        },
      ],
      currentModelId: preferredModel,
    };
  }

  // Non-NIM provider without a catalogue entry or configured model: resolve
  // within the provider (documented defaults only) instead of listing the
  // NIM default model.
  const resolvedFallback =
    tryResolveModelForProvider(preferredModel || undefined, {
      providerId: activeProvider,
      providerConfig: config.getProviderConfig?.(),
      activeModel: config.getModel(),
    })?.modelId ?? preferredModel;
  const providerDisplay =
    getProviderMetadata(activeProvider)?.displayName ?? activeProvider;
  return {
    availableModels: resolvedFallback
      ? [
          {
            modelId: resolvedFallback,
            name: `${resolvedFallback} (${providerDisplay})`,
            description: `${providerDisplay} active model`,
            _meta: {
              providerId: activeProvider,
              providerDisplayName: providerDisplay,
              modelId: resolvedFallback,
            },
          },
        ]
      : [],
    currentModelId: preferredModel,
  };
}

export async function buildAvailableModelsAsync(
  config: Config,
  settings: LoadedSettings,
): Promise<{
  availableModels: AcpAvailableModelInfo[];
  currentModelId: string;
}> {
  const catalogue = config.getModelCatalogueService?.();
  if (catalogue) {
    // First check if we have any cached snapshots
    const providerIds = catalogue.listKnownProviderIds();
    let hasCachedData = false;
    for (const providerId of providerIds) {
      const snap = catalogue.getSnapshotSync(providerId);
      if (snap && snap.models.length > 0) {
        hasCachedData = true;
        break;
      }
    }

    if (!hasCachedData) {
      // No cached data - fetch fresh data from providers
      await catalogue
        .getAllProviderModels({ cacheOnly: false })
        .catch(() => undefined);
    } else {
      // Have cached data - use it but also refresh in background (stale-while-revalidate)
      catalogue
        .getAllProviderModels({ cacheOnly: false })
        .catch(() => undefined);
    }
  }
  return buildAvailableModels(config, settings);
}
