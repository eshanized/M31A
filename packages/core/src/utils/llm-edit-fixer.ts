import { createHash } from 'node:crypto';
import { type Content, Type } from '@m31a/genai';
import { type BaseLlmClient } from '../core/baseLlmClient.js';
import { LRUCache } from 'mnemonist';
import { getPromptIdWithFallback } from './promptIdContext.js';
import { debugLogger } from './debugLogger.js';
import { safeTemplateReplace } from './textUtils.js';
import { LlmRole } from '../telemetry/types.js';
import { renderSearchReplaceCorrectionPrompt } from '../prompts/utilities/edit-correction.js';

const MAX_CACHE_SIZE = 50;
const GENERATE_JSON_TIMEOUT_MS = 40000; // 40 seconds

const EDIT_SYS_PROMPT = renderSearchReplaceCorrectionPrompt();

const EDIT_USER_PROMPT = `
# Goal of the Original Edit
<instruction>
{{instruction}}
</instruction>

# Failed Attempt Details
- **Original \`search\` parameter (failed):**
<search>
{{old_string}}
</search>
- **Original \`replace\` parameter:**
<replace>
{{new_string}}
</replace>
- **Error Encountered:**
<error>
{{error}}
</error>

# Full File Content
<file_content>
{{current_content}}
</file_content>

# Your Task
Based on the error and the file content, provide a corrected \`search\` string that will succeed. Remember to keep your correction minimal and explain the precise reason for the failure in your \`explanation\`.
`;

export interface SearchReplaceEdit {
  search: string;
  replace: string;
  noChangesRequired: boolean;
  explanation: string;
}

const SearchReplaceEditSchema = {
  type: Type.OBJECT,
  properties: {
    explanation: { type: Type.STRING },
    search: { type: Type.STRING },
    replace: { type: Type.STRING },
    noChangesRequired: { type: Type.BOOLEAN },
  },
  required: ['search', 'replace', 'explanation'],
};

const editCorrectionWithInstructionCache = new LRUCache<
  string,
  SearchReplaceEdit
>(MAX_CACHE_SIZE);

async function generateJsonWithTimeout<T>(
  client: BaseLlmClient,
  params: Parameters<BaseLlmClient['generateJson']>[0],
  timeoutMs: number,
): Promise<T | null> {
  try {
    // Create a signal that aborts automatically after the specified timeout.
    const timeoutSignal = AbortSignal.timeout(timeoutMs);

    const result = await client.generateJson({
      ...params,
      // The operation will be aborted if either the original signal is aborted
      // or if the timeout is reached.
      /* eslint-disable @typescript-eslint/no-unsafe-type-assertion */
      abortSignal: (
        AbortSignal as unknown as {
          any: (signals: Array<AbortSignal | undefined>) => AbortSignal;
        }
      ).any([
        params.abortSignal ?? new AbortController().signal,
        timeoutSignal,
      ]),
      /* eslint-enable @typescript-eslint/no-unsafe-type-assertion */
    });
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    return result as T;
  } catch (err) {
    debugLogger.debug(
      '[LLM Edit Fixer] Timeout or error during generateJson',
      err,
    );
    // An AbortError will be thrown on timeout.
    // We catch it and return null to signal that the operation timed out.
    return null;
  }
}

/**
 * Attempts to fix a failed edit by using an LLM to generate a new search and replace pair.
 * @param instruction The instruction for what needs to be done.
 * @param old_string The original string to be replaced.
 * @param new_string The original replacement string.
 * @param error The error that occurred during the initial edit.
 * @param current_content The current content of the file.
 * @param baseLlmClient The BaseLlmClient to use for the LLM call.
 * @param abortSignal An abort signal to cancel the operation.
 * @param promptId A unique ID for the prompt.
 * @returns A new search and replace pair.
 */
export async function FixLLMEditWithInstruction(
  instruction: string,
  old_string: string,
  new_string: string,
  error: string,
  current_content: string,
  baseLlmClient: BaseLlmClient,
  abortSignal: AbortSignal,
): Promise<SearchReplaceEdit | null> {
  const promptId = getPromptIdWithFallback('llm-fixer');

  const cacheKey = createHash('sha256')
    .update(
      JSON.stringify([
        current_content,
        old_string,
        new_string,
        instruction,
        error,
      ]),
    )
    .digest('hex');
  const cachedResult = editCorrectionWithInstructionCache.get(cacheKey);
  if (cachedResult) {
    return cachedResult;
  }
  const userPrompt = safeTemplateReplace(EDIT_USER_PROMPT, {
    instruction,
    old_string,
    new_string,
    error,
    current_content,
  });

  const contents: Content[] = [
    {
      role: 'user',
      parts: [{ text: userPrompt }],
    },
  ];

  const result = await generateJsonWithTimeout<SearchReplaceEdit>(
    baseLlmClient,
    {
      modelConfigKey: { model: 'llm-edit-fixer' },
      contents,
      schema: SearchReplaceEditSchema,
      abortSignal,
      systemInstruction: EDIT_SYS_PROMPT,
      promptId,
      maxAttempts: 1,
      role: LlmRole.UTILITY_EDIT_CORRECTOR,
    },
    GENERATE_JSON_TIMEOUT_MS,
  );

  if (result) {
    editCorrectionWithInstructionCache.set(cacheKey, result);
  }
  return result;
}

export function resetLlmEditFixerCaches_TEST_ONLY() {
  editCorrectionWithInstructionCache.clear();
}
