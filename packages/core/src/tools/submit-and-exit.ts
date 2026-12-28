import {
  BaseDeclarativeTool,
  BaseToolInvocation,
  Kind,
  type ToolResult,
} from './tools.js';
import type { MessageBus } from '../confirmation-bus/message-bus.js';

export const SUBMIT_AND_EXIT_TOOL_NAME = 'submit_and_exit';
export const SUBMIT_AND_EXIT_DISPLAY_NAME = 'Submit and Exit';

export interface SubmitAndExitParams {
  final_answer: string;
  verified?: boolean;
}

/**
 * Terminal tool for the explicit completion contract. When enabled, a run is
 * considered complete only after this tool is called, which removes the need
 * for an extra "is the model done?" LLM call at the end of each turn.
 */
export class SubmitAndExitTool extends BaseDeclarativeTool<
  SubmitAndExitParams,
  ToolResult
> {
  static readonly Name = SUBMIT_AND_EXIT_TOOL_NAME;
  /** Marks this tool as ending a run (Cline's `lifecycle.completesRun`). */
  static readonly completesRun = true;

  constructor(messageBus: MessageBus) {
    super(
      SubmitAndExitTool.Name,
      SUBMIT_AND_EXIT_DISPLAY_NAME,
      'Submit your final answer and complete the task. Call this only when the goal has been met; the answer must be self-contained.',
      Kind.Other,
      {
        type: 'object',
        properties: {
          final_answer: {
            type: 'string',
            description: 'The complete final answer for the user.',
          },
          verified: {
            type: 'boolean',
            description:
              'Set true only when you verified the outcome (tests, checks, or inspected results).',
          },
        },
        required: ['final_answer'],
      },
      messageBus,
    );
  }

  protected override validateToolParamValues(
    params: SubmitAndExitParams,
  ): string | null {
    if (!params.final_answer || !params.final_answer.trim()) {
      return 'final_answer must not be empty.';
    }
    return null;
  }

  protected createInvocation(
    params: SubmitAndExitParams,
    messageBus: MessageBus,
  ): BaseToolInvocation<SubmitAndExitParams, ToolResult> {
    return new SubmitAndExitInvocation(
      params,
      messageBus,
      SubmitAndExitTool.Name,
      SUBMIT_AND_EXIT_DISPLAY_NAME,
    );
  }
}

class SubmitAndExitInvocation extends BaseToolInvocation<
  SubmitAndExitParams,
  ToolResult
> {
  getDescription(): string {
    return 'Submit final answer';
  }

  async execute(): Promise<ToolResult> {
    const verification = this.params.verified
      ? ' The outcome was marked verified.'
      : '';
    return {
      llmContent: `Final answer submitted.${verification}\n\n${this.params.final_answer}`,
      returnDisplay: 'Task complete.',
    };
  }
}
