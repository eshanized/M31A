/**
 * Environment configuration for the QA bot.
 *
 * AI review is optional: without QA_BOT_LLM_API_KEY / QA_BOT_LLM_MODEL
 * the bot still posts its deterministic QA checks.
 */

function normalizePrivateKey(raw) {
  if (!raw) return '';
  const trimmed = raw.trim().replace(/^"|"$/g, '');
  // Support the common deployment form where newlines are escaped as \n.
  return trimmed.includes('\\n') ? trimmed.replace(/\\n/g, '\n') : trimmed;
}

/**
 * @param {Record<string, string | undefined>} [env]
 */
export function loadConfig(env = process.env) {
  const webhookSecret = env.QA_BOT_WEBHOOK_SECRET ?? '';
  const llmApiKey = env.QA_BOT_LLM_API_KEY ?? '';
  const llmModel = env.QA_BOT_LLM_MODEL ?? '';
  const maxDiffChars = Number(env.QA_BOT_MAX_DIFF_CHARS ?? 100000);

  return {
    appId: env.QA_BOT_APP_ID ?? '',
    privateKey: normalizePrivateKey(env.QA_BOT_PRIVATE_KEY ?? ''),
    webhookSecret,
    llm: {
      apiKey: llmApiKey,
      baseUrl: (env.QA_BOT_LLM_BASE_URL ?? 'https://api.openai.com/v1').replace(
        /\/+$/,
        '',
      ),
      model: llmModel,
      enabled: Boolean(llmApiKey && llmModel),
    },
    maxDiffChars:
      Number.isFinite(maxDiffChars) && maxDiffChars > 0 ? maxDiffChars : 100000,
  };
}

/**
 * Validates required configuration, returning a list of problems
 * (empty when the bot can run).
 *
 * @param {ReturnType<typeof loadConfig>} config
 * @returns {string[]}
 */
export function validateConfig(config) {
  const problems = [];
  if (!config.appId) problems.push('QA_BOT_APP_ID is not set');
  if (!config.privateKey) problems.push('QA_BOT_PRIVATE_KEY is not set');
  if (!config.webhookSecret) {
    problems.push(
      'QA_BOT_WEBHOOK_SECRET is not set (required for webhook signature verification)',
    );
  }
  return problems;
}
