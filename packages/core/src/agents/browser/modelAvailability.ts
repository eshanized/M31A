/**
 * @fileoverview Model configuration for browser agent.
 *
 * Provides the default visual agent model and utilities for resolving
 * the configured model.
 */

import type { Config } from '../../config/config.js';
import { DEFAULT_M31A_MODEL } from '../../config/models.js';
import { resolveInheritedAgentModel } from '../utils.js';
import { debugLogger } from '../../utils/debugLogger.js';

/**
 * Legacy visual-agent default (NVIDIA NIM model). Retained for backward
 * compatibility with existing imports; new resolution is provider-aware via
 * {@link getVisualAgentModel}.
 */
export const VISUAL_AGENT_MODEL = DEFAULT_M31A_MODEL;

/**
 * Pattern matching legacy computer-use model identifiers.
 */
const COMPUTER_USE_MODEL_PATTERN = /^nvidia\/.*-computer-use-/;

/**
 * Returns true if the model name belongs to the computer-use family
 * (matches nvidia/*-computer-use-*).
 */
export function isComputerUseModel(model: string): boolean {
  return COMPUTER_USE_MODEL_PATTERN.test(model);
}

/**
 * Gets the visual agent model from config.
 *
 * Precedence: explicit `visualModel` browser config > a vision-capable model
 * from the active provider's catalogue (preferring the inherited active
 * model when it is vision-capable) > the inherited active provider model.
 * When catalogue data is available and no vision-capable model exists on the
 * active provider, this fails explicitly instead of routing to another
 * provider's model.
 *
 * @param config Runtime configuration
 * @returns The model to use for visual agent
 */
export function getVisualAgentModel(config: Config): string {
  const browserConfig = config.getBrowserAgentConfig();
  const inheritedModel = resolveInheritedAgentModel(config);
  let model = browserConfig.customConfig.visualModel ?? inheritedModel;

  if (!browserConfig.customConfig.visualModel) {
    try {
      const providerId = config.getActiveProvider?.() ?? '';
      const snapshot = providerId
        ? config.getModelCatalogueService?.()?.getSnapshotSync(providerId)
        : undefined;
      if (snapshot && snapshot.models.length > 0) {
        const usable = snapshot.models.filter((m) => m.status !== 'deprecated');
        const activeEntry = usable.find((m) => m.id === inheritedModel);
        if (activeEntry?.capabilities.vision === true) {
          model = inheritedModel;
        } else {
          const visionModel = usable.find(
            (m) => m.capabilities.vision === true,
          );
          if (visionModel) {
            model = visionModel.id;
          } else if (usable.some((m) => m.capabilities.vision !== undefined)) {
            throw new Error(
              `No vision-capable model is available on provider "${providerId}" for screenshot analysis. Configure browser_agent visualModel or select a vision-capable model for this provider.`,
            );
          }
        }
      }
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.startsWith('No vision-capable')
      ) {
        throw error;
      }
      // Catalogue unavailable (e.g. mocked configs): fall back to inherited.
    }
  }

  debugLogger.log(`Visual agent model: ${model}`);
  return model;
}
