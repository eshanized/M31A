import { fetchWithTimeout, isPrivateIp } from '../utils/fetch.js';

const EXA_SEARCH_ENDPOINT = 'https://api.exa.ai/search';
const EXA_SEARCH_TIMEOUT_MS = 15000;
const MAX_SEARCH_RESPONSE_BYTES = 2 * 1024 * 1024;

export interface ExaSearchResult {
  title: string;
  url: string;
  publishedDate?: string;
  highlights: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

async function readResponseTextWithLimit(
  response: Response,
  limit: number,
): Promise<string> {
  const contentLength = response.headers.get('content-length');
  if (contentLength && Number(contentLength) > limit) {
    throw new Error('Exa Search API response exceeded the 2 MB size limit.');
  }
  if (!response.body) return '';

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalLength = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalLength += value.byteLength;
      if (totalLength > limit) {
        await reader.cancel().catch(() => {});
        throw new Error(
          'Exa Search API response exceeded the 2 MB size limit.',
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Search the public web through Exa. Results are returned only when the
 * provider supplies real URLs; model-generated prose is never treated as
 * search evidence.
 */
export async function searchWithExa(
  query: string,
  signal?: AbortSignal,
): Promise<ExaSearchResult[]> {
  const apiKey = process.env['EXA_API_KEY']?.trim();
  if (!apiKey) {
    throw new Error(
      'Web search is not configured. Set EXA_API_KEY to an Exa API key and restart M31A.',
    );
  }

  const response = await fetchWithTimeout(
    EXA_SEARCH_ENDPOINT,
    EXA_SEARCH_TIMEOUT_MS,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        Accept: 'application/json',
      },
      body: JSON.stringify({
        query,
        type: 'auto',
        numResults: 8,
        contents: { highlights: true },
      }),
      ...(signal ? { signal } : {}),
    },
  );

  const responseText = await readResponseTextWithLimit(
    response,
    MAX_SEARCH_RESPONSE_BYTES,
  );

  if (!response.ok) {
    let detail = responseText.slice(0, 500);
    try {
      const errorBody: unknown = JSON.parse(responseText);
      if (isRecord(errorBody)) {
        const errorValue = errorBody['error'];
        if (typeof errorValue === 'string') {
          detail = errorValue;
        } else if (
          isRecord(errorValue) &&
          typeof errorValue['message'] === 'string'
        ) {
          detail = errorValue['message'];
        } else if (typeof errorBody['message'] === 'string') {
          detail = errorBody['message'];
        }
      }
    } catch {
      // Preserve the bounded response text when the provider does not return JSON.
    }
    throw new Error(
      'Exa Search API returned HTTP ' +
        response.status +
        ': ' +
        (detail || response.statusText),
    );
  }

  let payload: unknown;
  try {
    payload = JSON.parse(responseText);
  } catch (error) {
    throw new Error('Exa Search API returned invalid JSON.', { cause: error });
  }

  if (!isRecord(payload) || !isUnknownArray(payload['results'])) {
    throw new Error('Exa Search API response did not contain a results array.');
  }

  const results: ExaSearchResult[] = [];
  for (const item of payload['results']) {
    if (!isRecord(item) || typeof item['url'] !== 'string') continue;

    let resultUrl: URL;
    try {
      resultUrl = new URL(item['url']);
    } catch {
      continue;
    }

    if (
      !['http:', 'https:'].includes(resultUrl.protocol) ||
      resultUrl.username ||
      resultUrl.password ||
      (await isPrivateIp(resultUrl.href))
    ) {
      continue;
    }

    const highlights = Array.isArray(item['highlights'])
      ? item['highlights'].filter(
          (highlight): highlight is string =>
            typeof highlight === 'string' && highlight.trim().length > 0,
        )
      : [];

    results.push({
      title:
        typeof item['title'] === 'string' && item['title'].trim()
          ? item['title'].trim()
          : resultUrl.href,
      url: resultUrl.href,
      ...(typeof item['publishedDate'] === 'string'
        ? { publishedDate: item['publishedDate'] }
        : {}),
      highlights,
    });
  }

  return results;
}
