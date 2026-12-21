import { z } from 'zod';
import type { BaseLlmClient } from '../../core/baseLlmClient.js';
import { getPromptIdWithFallback } from '../../utils/promptIdContext.js';
import type {
  RoutingContext,
  RoutingDecision,
  RoutingStrategy,
} from '../routingStrategy.js';
import { resolveClassifierModel, isM31a3Model } from '../../config/models.js';
import { createUserContent, Type } from '@m31a/genai';
import type { Config } from '../../config/config.js';
import {
  isFunctionCall,
  isFunctionResponse,
} from '../../utils/messageInspectors.js';
import { debugLogger } from '../../utils/debugLogger.js';
import { normalizeModelId } from '../../utils/modelUtils.js';
import { LlmRole } from '../../telemetry/types.js';
import { renderTaskRoutingPrompt } from '../../prompts/utilities/task-routing.js';

// The number of recent history turns to provide to the router for context.
const HISTORY_TURNS_FOR_CONTEXT = 4;
const HISTORY_SEARCH_WINDOW = 20;
const CLASSIFIER_MAX_ATTEMPTS = 2;

const FLASH_MODEL = 'flash';
const PRO_MODEL = 'pro';

const CLASSIFIER_SYSTEM_PROMPT = `${renderTaskRoutingPrompt(FLASH_MODEL, PRO_MODEL)}

**Output Format:**
Respond only in JSON according to this schema.
{
  "type": "object",
  "properties": {
    "reasoning": {
      "type": "string",
      "description": "A concise evidence-based justification for the routing decision."
    },
    "model_choice": {
      "type": "string",
      "enum": ["${FLASH_MODEL}", "${PRO_MODEL}"]
    }
  },
  "required": ["reasoning", "model_choice"]
}
`;

const RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    reasoning: {
      type: Type.STRING,
      description:
        'A concise evidence-based justification for the routing decision.',
    },
    model_choice: {
      type: Type.STRING,
      enum: [FLASH_MODEL, PRO_MODEL],
    },
  },
  required: ['reasoning', 'model_choice'],
};

const ClassifierResponseSchema = z.object({
  reasoning: z.string(),
  model_choice: z.enum([FLASH_MODEL, PRO_MODEL]),
});

export class ClassifierStrategy implements RoutingStrategy {
  readonly name = 'classifier';

  async route(
    context: RoutingContext,
    config: Config,
    baseLlmClient: BaseLlmClient,
  ): Promise<RoutingDecision | null> {
    const startTime = Date.now();
    try {
      const model = context.requestedModel ?? config.getModel();
      if (
        (await config.getNumericalRoutingEnabled()) &&
        isM31a3Model(model, config)
      ) {
        return null;
      }

      // TODO - Consider using function req/res if they help accuracy.
      // Bypass the classifier if the request is a function response.
      // Since we prune all tool turns from history, sending a function response
      // request would result in an invalid payload (missing the preceding function call).
      if (isFunctionResponse(createUserContent(context.request))) {
        debugLogger.log(
          '[Routing] Bypassing Classifier: request is FunctionResponse.',
        );
        return null;
      }

      const promptId = getPromptIdWithFallback('classifier-router');

      const historySlice = context.history.slice(-HISTORY_SEARCH_WINDOW);

      // Filter out tool-related turns.
      const cleanHistory = historySlice.filter(
        (content) => !isFunctionCall(content) && !isFunctionResponse(content),
      );

      // Take the last N turns from the *cleaned* history.
      const finalHistory = cleanHistory.slice(-HISTORY_TURNS_FOR_CONTEXT);

      const jsonResponse = await baseLlmClient.generateJson({
        modelConfigKey: { model: 'classifier' },
        contents: [...finalHistory, createUserContent(context.request)],
        schema: RESPONSE_SCHEMA,
        systemInstruction: CLASSIFIER_SYSTEM_PROMPT,
        abortSignal: context.signal,
        promptId,
        role: LlmRole.UTILITY_ROUTER,
        maxAttempts: CLASSIFIER_MAX_ATTEMPTS,
      });

      const routerResponse = ClassifierResponseSchema.parse(jsonResponse);

      const reasoning = routerResponse.reasoning;
      const latencyMs = Date.now() - startTime;
      const selectedModel = normalizeModelId(
        resolveClassifierModel(
          normalizeModelId(model),
          routerResponse.model_choice,
          config,
        ),
      );

      const service = config.getModelAvailabilityService();
      const snapshot = service.snapshot(selectedModel);

      if (!snapshot.available) {
        debugLogger.warn(
          `[Routing] Classifier selected unavailable model ${selectedModel} (${snapshot.reason}). Bypassing.`,
        );
        return null;
      }

      return {
        model: selectedModel,
        metadata: {
          source: 'Classifier',
          latencyMs,
          reasoning,
          modelChoice: routerResponse.model_choice,
        },
      };
    } catch (error) {
      // If the classifier fails for any reason (API error, parsing error, etc.),
      // we log it and return null to allow the composite strategy to proceed.
      debugLogger.warn(`[Routing] ClassifierStrategy failed:`, error);
      return null;
    }
  }
}
