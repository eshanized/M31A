import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSearchTool } from './web-search.js';
import { ToolErrorType } from './tool-error.js';
import { createMockMessageBus } from '../test-utils/mock-message-bus.js';
import * as fetchUtils from '../utils/fetch.js';

vi.mock('../utils/fetch.js', async (importOriginal) => {
  const actual = await importOriginal<typeof fetchUtils>();
  return {
    ...actual,
    fetchWithTimeout: vi.fn(),
    isPrivateIp: vi.fn(),
  };
});

describe('WebSearchTool', () => {
  beforeEach(() => {
    vi.stubEnv('EXA_API_KEY', 'test-exa-key');
    vi.mocked(fetchUtils.fetchWithTimeout).mockReset();
    vi.mocked(fetchUtils.isPrivateIp).mockResolvedValue(false);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  function createTool() {
    return new WebSearchTool({} as never, createMockMessageBus());
  }

  it('validates that a query is present and bounded', () => {
    const tool = createTool();
    expect(() => tool.build({ query: '' })).toThrow(
      "The 'query' parameter cannot be empty.",
    );
    expect(() => tool.build({ query: '   ' })).toThrow(
      "The 'query' parameter cannot be empty.",
    );
    expect(() => tool.build({ query: 'x'.repeat(2001) })).toThrow(
      "The 'query' parameter cannot exceed 2000 characters.",
    );
  });

  it('builds a valid invocation and provides its description', () => {
    const invocation = createTool().build({ query: 'test query' });
    expect(invocation.getDescription()).toBe(
      'Searching the web for: "test query"',
    );
  });

  it('exposes the query schema independently of the selected model provider', () => {
    const schema = createTool().getSchema();
    expect(schema.parametersJsonSchema).toHaveProperty('properties.query');
    expect(schema.parametersJsonSchema).toHaveProperty('required', ['query']);
  });

  it('queries Exa and returns structured, source-backed results', async () => {
    vi.mocked(fetchUtils.fetchWithTimeout).mockResolvedValue(
      new Response(
        JSON.stringify({
          results: [
            {
              title: 'Exa API documentation',
              url: 'https://docs.exa.ai/reference/search',
              publishedDate: '2026-11-20',
              highlights: ['The Search API returns ranked results.'],
            },
            {
              title: 'Example page',
              url: 'https://example.com/guide',
              highlights: [],
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );

    const invocation = createTool().build({ query: 'Exa search API' });
    const result = await invocation.execute({
      abortSignal: new AbortController().signal,
    });

    expect(fetchUtils.fetchWithTimeout).toHaveBeenCalledWith(
      'https://api.exa.ai/search',
      15000,
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          'x-api-key': 'test-exa-key',
        }),
      }),
    );
    const requestOptions = vi.mocked(fetchUtils.fetchWithTimeout).mock
      .calls[0][2];
    expect(JSON.parse(String(requestOptions?.body))).toMatchObject({
      query: 'Exa search API',
      type: 'auto',
      numResults: 8,
      contents: { highlights: true },
    });
    expect(result.llmContent).toContain('Exa API documentation');
    expect(result.llmContent).toContain(
      'The Search API returns ranked results.',
    );
    expect(result.llmContent).toContain(
      'https://docs.exa.ai/reference/search',
    );
    expect(result.sources).toHaveLength(2);
    expect(result.returnDisplay).toBe('Found 2 web search results.');
    expect(result.error).toBeUndefined();
  });

  it('does not claim success when Exa returns no results', async () => {
    vi.mocked(fetchUtils.fetchWithTimeout).mockResolvedValue(
      new Response(JSON.stringify({ results: [] }), { status: 200 }),
    );

    const result = await createTool()
      .build({ query: 'query with no matches' })
      .execute({ abortSignal: new AbortController().signal });

    expect(result.llmContent).toContain('No search results found');
    expect(result.sources).toEqual([]);
    expect(result.error).toBeUndefined();
  });

  it('returns an actionable configuration error when EXA_API_KEY is missing', async () => {
    vi.stubEnv('EXA_API_KEY', '');

    const result = await createTool()
      .build({ query: 'missing key' })
      .execute({ abortSignal: new AbortController().signal });

    expect(result.error?.type).toBe(ToolErrorType.WEB_SEARCH_FAILED);
    expect(result.llmContent).toContain('EXA_API_KEY');
    expect(fetchUtils.fetchWithTimeout).not.toHaveBeenCalled();
  });

  it('surfaces provider errors instead of fabricating a successful result', async () => {
    vi.mocked(fetchUtils.fetchWithTimeout).mockResolvedValue(
      new Response(JSON.stringify({ error: { message: 'Invalid API key' } }), {
        status: 401,
      }),
    );

    const result = await createTool()
      .build({ query: 'provider failure' })
      .execute({ abortSignal: new AbortController().signal });

    expect(result.error?.type).toBe(ToolErrorType.WEB_SEARCH_FAILED);
    expect(result.llmContent).toContain('HTTP 401');
    expect(result.llmContent).toContain('Invalid API key');
  });

  it('ignores malformed and non-HTTP URLs returned by the provider', async () => {
    vi.mocked(fetchUtils.fetchWithTimeout).mockResolvedValue(
      new Response(
        JSON.stringify({
          results: [
            {
              title: 'Private credentials',
              url: 'https://user:pass@example.com',
            },
            { title: 'Unsupported', url: 'file:///etc/passwd' },
            { title: 'Malformed', url: 'not-a-url' },
          ],
        }),
        { status: 200 },
      ),
    );

    const result = await createTool()
      .build({ query: 'invalid provider output' })
      .execute({ abortSignal: new AbortController().signal });

    expect(result.sources).toEqual([]);
    expect(result.llmContent).toContain('No search results found');
  });
});
