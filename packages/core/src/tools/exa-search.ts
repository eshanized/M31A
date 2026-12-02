import {
  fetchWithTimeout,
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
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
      if (!response.ok) {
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
        if (isRecord(errorBody)) {
          const errorValue = errorBody['error'];
          if (typeof errorValue === 'string') {
            detail = errorValue.slice(0, MAX_PROVIDER_ERROR_LENGTH);
          } else if (
            isRecord(errorValue) &&
            typeof errorValue['message'] === 'string'
          ) {
            detail = errorValue['message'].slice(
              0,
              MAX_PROVIDER_ERROR_LENGTH,
            );
          } else if (typeof errorBody['message'] === 'string') {
            detail = errorBody['message'].slice(
              0,
              MAX_PROVIDER_ERROR_LENGTH,
            );
          }
        }
      } catch {
        // Keep the bounded response text when Exa does not return JSON.
      }
      throw new Error(
        'Exa Search API returned HTTP ' +
          response.status +
          ': ' +
          (detail || response.statusText).slice(0, MAX_PROVIDER_ERROR_LENGTH),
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

    if (!isRecord(payload) || !isUnknownArray(payload['results'])) {
      throw new Error(
        'Exa Search API response did not contain a results array.',
      );
    }

    const results: WebSearchResult[] = [];
    for (const item of payload['results'].slice(0, 8)) {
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
        item['url'].length > 2048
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
            ? item['title'].trim().slice(0, 500)
            : item['url'].slice(0, 2048),
        // Keep the provider's destination intact; WebFetch validates DNS and
        // private-network access immediately before any outbound request.
        url: item['url'],
        ...(typeof item['publishedDate'] === 'string'
          ? { publishedDate: item['publishedDate'].slice(0, 100) }
          : {}),
        highlights: highlights
          .slice(0, 5)
          .map((highlight) => highlight.slice(0, 2000)),
      });
    }

    return results;
  }
}
