import { withRetry } from './retry.js';

const SYSTEM_PROMPT = [
  'You are a senior code reviewer for the M31A repository (TypeScript monorepo).',
  'Review the pull request diff below for correctness bugs, security issues,',
  'error-handling gaps, and missing tests. Be concrete: cite file names and',
  'functions. Ignore pure style preferences. Be concise.',
  'Structure your review exactly as:',
  '## Summary',
  '## Blocking issues',
  '## Suggestions',
  '## Test coverage notes',
  'Write "None found." under a heading when nothing applies.',
].join('\n');

/**
 * Truncates a diff for the prompt budget, keeping head and tail visible
 * with an explicit elision marker.
 */
export function truncateDiff(diff, maxChars) {
  if (diff.length <= maxChars) return diff;
  const head = Math.floor(maxChars * 0.7);
  const tail = maxChars - head;
  return `${diff.slice(0, head)}\n[... ${diff.length - maxChars} chars elided ...]\n${diff.slice(diff.length - tail)}`;
}

/**
 * Calls an OpenAI-compatible Chat Completions endpoint. Returns null
 * when AI review is not configured or the call ultimately fails (the
 * deterministic checks still stand on their own).
 *
 * @param {{ apiKey: string, baseUrl: string, model: string }} llmConfig
 * @param {{ title: string, body?: string | null, diff: string, maxDiffChars: number }} input
 * @param {{ fetchImpl?: typeof fetch, sleep?: (ms: number) => Promise<void> }} [deps]
 * @returns {Promise<string | null>}
 */
export async function requestAiReview(
  llmConfig,
  { title, body, diff, maxDiffChars },
  deps = {},
) {
  if (!llmConfig.enabled) return null;
  const fetchImpl = deps.fetchImpl ?? fetch;
  try {
    return await withRetry(
      async () => {
        const response = await fetchImpl(
          `${llmConfig.baseUrl}/chat/completions`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${llmConfig.apiKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              model: llmConfig.model,
              messages: [
                { role: 'system', content: SYSTEM_PROMPT },
                {
                  role: 'user',
                  content: `Pull request title: ${title}\n\nDescription:\n${body ?? '(empty)'}\n\nDiff:\n${truncateDiff(diff, maxDiffChars)}`,
                },
              ],
              temperature: 0.2,
            }),
            signal: AbortSignal.timeout(45_000),
          },
        );
        if (!response.ok) {
          const text = await response.text().catch(() => '');
          const error = new Error(
            `LLM request failed with ${response.status}: ${text.slice(0, 200)}`,
          );
          error.status = response.status;
          throw error;
        }
        const data = await response.json();
        const content = data?.choices?.[0]?.message?.content;
        return typeof content === 'string' && content.trim() ? content : null;
      },
      {
        attempts: 2,
        ...(deps.sleep ? { sleep: deps.sleep } : {}),
        onRetry: (error, attempt) => {
          console.warn(
            JSON.stringify({
              stage: 'llm.retry',
              attempt,
              error: String(error?.message ?? error),
            }),
          );
        },
      },
    );
  } catch (error) {
    console.error(
      JSON.stringify({
        stage: 'llm.failed',
        error: String(error?.message ?? error),
      }),
    );
    return null;
  }
}
