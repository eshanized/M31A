import { z } from 'zod';
import type { AgentLoopContext } from '../config/agent-loop-context.js';
import { getCoreSystemPrompt } from '../core/prompts.js';
import type { LocalAgentDefinition } from './types.js';

import { ApprovalMode } from '../policy/types.js';

const GeneralistAgentSchema = z.object({
  response: z.string().describe('The final response from the agent.'),
});

/**
 * A general-purpose AI agent with access to all tools.
 * It reuses the main agent's core prompt body (`full-primary` inheritance,
 * non-interactive settings), but it always runs as a delegated child: the
 * executor strips the primary clarification protocol from that prompt and
 * renders the specialist escalation protocol instead, withholds `ask_user`,
 * and treats a clarification escalation as NEEDS_CLARIFICATION — so the
 * Generalist never questions the user directly and never reports blocked
 * work as complete.
 */
export const GeneralistAgent = (
  context: AgentLoopContext,
): LocalAgentDefinition<typeof GeneralistAgentSchema> => ({
  kind: 'local',
  promptInheritance: 'full-primary',
  allowSubagents: true,
  name: 'generalist',
  displayName: 'Generalist Agent',
  get description() {
    const baseDescription =
      'A general-purpose AI agent with access to all tools. Highly recommended for tasks that are turn-intensive or involve processing large amounts of data. Use this to keep the main session history lean and efficient. Excellent for: ';
    if (context.config.getApprovalMode() === ApprovalMode.PLAN) {
      return `${baseDescription}large-scale investigation and batch planning across multiple files.`;
    }
    return `${baseDescription}batch refactoring/error fixing across multiple files, running commands with high-volume output, and speculative investigations.`;
  },
  inputConfig: {
    inputSchema: {
      type: 'object',
      properties: {
        request: {
          type: 'string',
          description: 'The task or question for the generalist agent.',
        },
      },
      required: ['request'],
    },
  },
  outputConfig: {
    outputName: 'result',
    description: 'The final answer or results of the task.',
    schema: GeneralistAgentSchema,
  },
  modelConfig: {
    model: 'inherit',
  },
  get toolConfig() {
    const tools = context.toolRegistry.getAllToolNames();
    return {
      tools,
    };
  },
  get promptConfig() {
    return {
      systemPrompt: getCoreSystemPrompt(
        context.config,
        /*userMemory=*/ undefined,
        /*interactiveOverride=*/ false,
        /*topicUpdateNarrationOverride=*/ false,
      ),
      query: '${request}',
    };
  },
  runConfig: {
    maxTimeMinutes: 10,
    maxTurns: 20,
  },
});
