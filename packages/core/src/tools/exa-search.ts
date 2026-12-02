import {
  FetchError,
  fetchWithTimeout,
  isPrivateIp,
  readResponseBodyWithLimit,
} from '../utils/fetch.js';
import type {
  WebSearchProvider,
  WebSearchResult,
} from './web-search-provider.js';

const EXA_SEARCH_ENDPOINT = 'https://api.exa.ai/search';
const EXA_SEARCH_TIMEOUT_MS = 15000;
const MAX_SEARCH_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_PROVIDER_ERROR_LENGTH = 500;

interface ExaErrorObject {
  message?: unknown;
}

interface ExaErrorResponse {
  error?: unknown;
  message?: unknown;
}

interface ExaSearchResultRecord {
  title?: unknown;
  url?: unknown;
  publishedDate?: unknown;
  highlights?: unknown;
}

interface ExaSearchResponse {
  results?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isExaErrorObject(value: unknown): value is ExaErrorObject {
  return isRecord(value);
}

function isExaErrorResponse(value: unknown): value is ExaErrorResponse {
  return isRecord(value);
}

function isExaSearchResultRecord(
  value: unknown,
): value is ExaSearchResultRecord {
  return isRecord(value);
}

function isExaSearchResponse(value: unknown): value is ExaSearchResponse {
  return isRecord(value);
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function hasControlOrWhitespace(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function sanitizeSingleLine(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

/**
 * Exa adapter for the provider-neutral WebSearchProvider contract.
 * EXA_API_KEY is optional for M31A as a whole; it is required only when this
 * provider is selected and a search request is executed.
 */
export class ExaSearchProvider implements WebSearchProvider {
  async search(
    query: string,
    signal?: AbortSignal,
  ): Promise<WebSearchResult[]> {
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

    let responseText: string;
    try {
      const responseBody = await readResponseBodyWithLimit(
        response,
        MAX_SEARCH_RESPONSE_BYTES,
        'Exa Search API response',
      );
      responseText = responseBody.toString('utf8');
    } catch (error) {
      if (
        !response.ok &&
        error instanceof FetchError &&
        error.code === 'ERR_RESPONSE_TOO_LARGE'
      ) {
        throw new Error(
          'Exa Search API returned HTTP ' +
            response.status +
            ' with a response body that exceeded the configured size limit.',
          { cause: error },
        );
      }
      throw error;
    }

    if (!response.ok) {
      let detail = responseText.slice(0, MAX_PROVIDER_ERROR_LENGTH);
      try {
        const errorBody: unknown = JSON.parse(responseText);
        if (isExaErrorResponse(errorBody)) {
          const errorValue = errorBody.error;
          const topMessage = errorBody.message;
          if (isString(errorValue)) {
            detail = errorValue.slice(0, MAX_PROVIDER_ERROR_LENGTH);
          } else if (
            isExaErrorObject(errorValue) &&
            isString(errorValue.message)
          ) {
            detail = errorValue.message.slice(0, MAX_PROVIDER_ERROR_LENGTH);
          } else if (isString(topMessage)) {
            detail = topMessage.slice(0, MAX_PROVIDER_ERROR_LENGTH);
          }
        }
      } catch {
        // Keep the bounded response text when Exa does not return JSON.
      }
      const safeDetail = (detail || response.statusText)
        .replaceAll(apiKey, '[REDACTED]')
        .slice(0, MAX_PROVIDER_ERROR_LENGTH);
      throw new Error(
        'Exa Search API returned HTTP ' + response.status + ': ' + safeDetail,
      );
    }

    let payload: unknown;
    try {
      payload = JSON.parse(responseText);
    } catch (error) {
      throw new Error('Exa Search API returned invalid JSON.', {
        cause: error,
      });
    }

    if (!isExaSearchResponse(payload) || !Array.isArray(payload.results)) {
      throw new Error(
        'Exa Search API response did not contain a results array.',
      );
    }

    const rawResults: unknown[] = payload.results;
    const results: WebSearchResult[] = [];
    for (const item of rawResults.slice(0, 8)) {
      if (!isExaSearchResultRecord(item) || !isString(item.url)) continue;
      const rawUrl = item.url;
      if (rawUrl.length > 2048 || hasControlOrWhitespace(rawUrl)) {
        continue;
      }

      let resultUrl: URL;
      try {
        resultUrl = new URL(rawUrl);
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

      const highlights = Array.isArray(item.highlights)
        ? item.highlights.filter(
            (highlight): highlight is string =>
              isString(highlight) && highlight.trim().length > 0,
          )
        : [];

      const rawTitle = isString(item.title)
        ? sanitizeSingleLine(item.title)
        : '';
      const rawPublishedDate = isString(item.publishedDate)
        ? sanitizeSingleLine(item.publishedDate)
        : '';

      results.push({
        title: rawTitle ? rawTitle.slice(0, 500) : rawUrl.slice(0, 2048),
        // Keep the provider's destination intact; WebFetch validates DNS and
        // private-network access immediately before any outbound request.
        url: rawUrl,
        ...(rawPublishedDate
          ? { publishedDate: rawPublishedDate.slice(0, 100) }
          : {}),
        highlights: highlights
          .slice(0, 5)
          .map((highlight) => highlight.slice(0, 2000)),
      });
    }

    return results;
  }
}
