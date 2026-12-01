import type { AgentDefinition } from './types.js';
import { M31A_MODEL_ALIAS_FLASH } from '../config/models.js';
import { z } from 'zod';
import { GetInternalDocsTool } from '../tools/get-internal-docs.js';
import type { AgentLoopContext } from '../config/agent-loop-context.js';
import { buildCliHelpPrompt } from '../prompts/specialists/cli-help.js';

const CliHelpReportSchema = z.object({
  answer: z
    .string()
    .describe('The detailed answer to the user question about M31A.'),
  sources: z
    .array(z.string())
    .describe('The documentation files used to answer the question.'),
});

/**
 * An agent specialized in answering questions about M31A itself,
 * using its own documentation and runtime state.
 */
export const CliHelpAgent = (
  context: AgentLoopContext,
): AgentDefinition<typeof CliHelpReportSchema> => ({
  name: 'cli_help',
  kind: 'local',
  promptInheritance: 'shared-core',
  displayName: 'CLI Help Agent',
  description:
    'Specialized agent for answering questions about the M31A application. Invoke this agent for questions regarding CLI features, configuration schemas (e.g., policies), or instructions on how to create custom subagents. It queries internal documentation to provide accurate usage guidance.',
  inputConfig: {
    inputSchema: {
      type: 'object',
      properties: {
        question: {
          type: 'string',
          description: 'The specific question about M31A.',
        },
      },
      required: ['question'],
    },
  },
  outputConfig: {
    outputName: 'report',
    description: 'The final answer and sources as a JSON object.',
    schema: CliHelpReportSchema,
  },

  processOutput: (output) => {
    if (!output) {
      return '';
    }
    const answer = output.answer?.trim() ?? '';
    const uniqueSources = Array.from(
      new Set(
        (output.sources ?? [])
          .map((s) => s?.trim())
          .filter((s) => s && s.length > 0),
      ),
    );

    if (uniqueSources.length > 0) {
      return `${answer}\n\n**Sources:**\n${uniqueSources.map((s) => `- ${s}`).join('\n')}`;
    }
    return answer;
  },

  modelConfig: {
    model: M31A_MODEL_ALIAS_FLASH,
    generateContentConfig: {
      temperature: 0.1,
      topP: 0.95,
      thinkingConfig: {
        thinkingBudget: -1,
      },
    },
  },

  runConfig: {
    maxTimeMinutes: 3,
    maxTurns: 10,
  },

  toolConfig: {
    tools: [new GetInternalDocsTool(context.messageBus)],
  },

  promptConfig: {
    query:
      'Your task is to answer the following question about M31A:\n' +
      '<question>\n' +
      '${question}\n' +
      '</question>',
    systemPrompt: buildCliHelpPrompt(),
  },
});
