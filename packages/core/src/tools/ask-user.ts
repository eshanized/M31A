import {
  BaseDeclarativeTool,
  BaseToolInvocation,
  type ToolResult,
  Kind,
  type ToolAskUserConfirmationDetails,
  type ToolConfirmationPayload,
  ToolConfirmationOutcome,
  type ExecuteOptions,
} from './tools.js';
import { ToolErrorType } from './tool-error.js';
import type { MessageBus } from '../confirmation-bus/message-bus.js';
import { QuestionType, type Question } from '../confirmation-bus/types.js';
import { ASK_USER_TOOL_NAME, ASK_USER_DISPLAY_NAME } from './tool-names.js';
import { ASK_USER_DEFINITION } from './definitions/coreTools.js';
import { resolveToolDeclaration } from './definitions/resolver.js';
import { normalizeEscapedNewlines } from '../utils/textUtils.js';

export interface AskUserParams {
  questions: Question[];
}

export class AskUserTool extends BaseDeclarativeTool<
  AskUserParams,
  ToolResult
> {
  static readonly Name = ASK_USER_TOOL_NAME;

  constructor(messageBus: MessageBus) {
    super(
      AskUserTool.Name,
      ASK_USER_DISPLAY_NAME,
      ASK_USER_DEFINITION.base.description!,
      Kind.Communicate,
      ASK_USER_DEFINITION.base.parametersJsonSchema,
      messageBus,
    );
  }

  protected override validateToolParamValues(
    params: AskUserParams,
  ): string | null {
    if (!params.questions || params.questions.length === 0) {
      return 'At least one question is required.';
    }

    if (!Array.isArray(params.questions)) {
      return "'questions' must be an array of questions.";
    }

    for (let i = 0; i < params.questions.length; i++) {
      const q = params.questions[i];
      if (!q || typeof q !== 'object') {
        return `Question ${i + 1}: must be an object with 'question' and 'header'.`;
      }
      const questionType = q.type;

      if (!q.question || typeof q.question !== 'string' || !q.question.trim()) {
        return `Question ${i + 1}: 'question' is required and must be a non-empty string.`;
      }
      if (!q.header || typeof q.header !== 'string' || !q.header.trim()) {
        return `Question ${i + 1}: 'header' is required and must be a non-empty string.`;
      }
      if (
        questionType !== QuestionType.CHOICE &&
        questionType !== QuestionType.TEXT &&
        questionType !== QuestionType.YESNO
      ) {
        return `Question ${i + 1}: 'type' must be one of 'choice', 'text', or 'yesno'.`;
      }
      if (q.multiSelect === true && questionType !== QuestionType.CHOICE) {
        return `Question ${i + 1}: 'multiSelect' is only supported for type='choice'.`;
      }

      // Validate that 'choice' type has options
      if (questionType === QuestionType.CHOICE) {
        if (!q.options || q.options.length < 2) {
          return `Question ${i + 1}: type='choice' requires 'options' array with 2-4 items.`;
        }
        if (q.options.length > 4) {
          return `Question ${i + 1}: 'options' array must have at most 4 items.`;
        }
      }

      // Validate option structure if provided
      if (q.options) {
        for (let j = 0; j < q.options.length; j++) {
          const opt = q.options[j];
          if (
            !opt.label ||
            typeof opt.label !== 'string' ||
            !opt.label.trim()
          ) {
            return `Question ${i + 1}, option ${j + 1}: 'label' is required and must be a non-empty string.`;
          }
          if (
            opt.description === undefined ||
            typeof opt.description !== 'string' ||
            !opt.description.trim()
          ) {
            return `Question ${i + 1}, option ${j + 1}: 'description' is required and must be a non-empty string explaining the option's consequences or trade-offs.`;
          }
        }
        const seenLabels = new Set<string>();
        for (let j = 0; j < q.options.length; j++) {
          const normalized = q.options[j].label.trim().toLowerCase();
          if (seenLabels.has(normalized)) {
            return `Question ${i + 1}, option ${j + 1}: duplicate option label '${q.options[j].label}'. Options must be meaningfully distinct.`;
          }
          seenLabels.add(normalized);
        }
      }
    }

    return null;
  }

  protected createInvocation(
    params: AskUserParams,
    messageBus: MessageBus,
    toolName: string,
    toolDisplayName: string,
  ): AskUserInvocation {
    const unescape = normalizeEscapedNewlines;

    const normalizedParams: AskUserParams = {
      questions: params.questions.map((q) => {
        const normalizedQ: Question = {
          ...q,
          type: q.type,
          question: unescape(q.question),
        };
        if (q.header) normalizedQ.header = unescape(q.header);
        if (q.placeholder) normalizedQ.placeholder = unescape(q.placeholder);

        if (q.options) {
          normalizedQ.options = q.options.map((opt) => ({
            ...opt,
            label: unescape(opt.label),
            description: opt.description?.trim()
              ? unescape(opt.description.trim())
              : '',
          }));
        }
        return normalizedQ;
      }),
    };

    return new AskUserInvocation(
      normalizedParams,
      messageBus,
      toolName,
      toolDisplayName,
    );
  }

  override async validateBuildAndExecute(
    params: AskUserParams,
    abortSignal: AbortSignal,
  ): Promise<ToolResult> {
    const result = await super.validateBuildAndExecute(params, abortSignal);
    if (
      result.error &&
      result.error.type === ToolErrorType.INVALID_TOOL_PARAMS
    ) {
      return {
        ...result,
        returnDisplay: '',
      };
    }
    return result;
  }

  override getSchema(modelId?: string) {
    return resolveToolDeclaration(ASK_USER_DEFINITION, modelId);
  }
}

export class AskUserInvocation extends BaseToolInvocation<
  AskUserParams,
  ToolResult
> {
  private confirmationOutcome: ToolConfirmationOutcome | null = null;
  private userAnswers: { [questionIndex: string]: string } = {};

  override async shouldConfirmExecute(
    _abortSignal: AbortSignal,
  ): Promise<ToolAskUserConfirmationDetails | false> {
    const normalizedQuestions = this.params.questions.map((q) => ({
      ...q,
      type: q.type,
    }));

    return {
      type: 'ask_user',
      title: 'Ask User',
      questions: normalizedQuestions,
      onConfirm: async (
        outcome: ToolConfirmationOutcome,
        payload?: ToolConfirmationPayload,
      ) => {
        this.confirmationOutcome = outcome;
        if (payload && 'answers' in payload) {
          this.userAnswers = payload.answers;
        }
      },
    };
  }

  getDescription(): string {
    return `Asking user: ${this.params.questions.map((q) => q.question).join(', ')}`;
  }

  async execute({ abortSignal: _signal }: ExecuteOptions): Promise<ToolResult> {
    const questionTypes = this.params.questions.map((q) => q.type);

    if (this.confirmationOutcome === ToolConfirmationOutcome.Cancel) {
      return {
        llmContent: 'User dismissed ask_user dialog without answering.',
        returnDisplay: 'User dismissed dialog',
        data: {
          ask_user: {
            question_types: questionTypes,
            dismissed: true,
          },
        },
      };
    }

    const answerEntries = Object.entries(this.userAnswers);
    const hasAnswers = answerEntries.length > 0;

    const metrics: Record<string, unknown> = {
      ask_user: {
        question_types: questionTypes,
        dismissed: false,
        empty_submission: !hasAnswers,
        unresolved: !hasAnswers,
        answer_count: answerEntries.length,
      },
    };

    // The UI hides the tool description once the dialog closes, so this
    // display is the only record of the question the user answered. Keep the
    // full question text (not just the short header chip) for context.
    const returnDisplay = hasAnswers
      ? `**User answered:**\n${answerEntries
          .map(([index, answer]) => {
            const question = this.params.questions[parseInt(index, 10)];
            const header = question?.header?.trim() || `Q${index}`;
            const questionText = question?.question
              ? `${header}: ${question.question}`
              : header;
            const questionIndent = '  ';
            const answerPrefix = '    → ';
            const answerIndent = ' '.repeat(answerPrefix.length);

            const questionLines = questionText.split('\n');
            const answerLines = (answer ?? '').split('\n');
            return (
              questionIndent +
              questionLines.join('\n' + questionIndent) +
              '\n' +
              answerPrefix +
              answerLines.join('\n' + answerIndent)
            );
          })
          .join('\n')}`
      : 'User submitted without answering questions.';

    return {
      // Include the question text with the answers so an answer never becomes
      // an orphaned index after compaction/masking: answers are authoritative
      // requirements and must remain interpretable for the rest of the task.
      // An empty submission is explicitly UNRESOLVED (not an answer): the
      // questions stay open and must not be treated as decided.
      llmContent: JSON.stringify({
        answers: this.userAnswers,
        questions: this.params.questions.map((q) => q.question),
        ...(hasAnswers ? {} : { unresolved: true, empty_submission: true }),
      }),
      returnDisplay,
      data: metrics,
    };
  }
}

/**
 * Returns true if the tool name and status correspond to a completed 'Ask User' tool call.
 */
export function isCompletedAskUserTool(name: string, status: string): boolean {
  return (
    name === ASK_USER_DISPLAY_NAME &&
    ['Success', 'Error', 'Canceled'].includes(status)
  );
}
