import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import {
  WebFetchTool,
  parsePrompt,
  convertGithubUrlToRaw,
  normalizeUrl,
} from './web-fetch.js';
import type { Config } from '../config/config.js';
import { ApprovalMode } from '../policy/types.js';
import { ToolConfirmationOutcome } from './tools.js';
import { ToolErrorType } from './tool-error.js';
import {
  createMockMessageBus,
  getMockMessageBusInstance,
} from '../test-utils/mock-message-bus.js';
import * as fetchUtils from '../utils/fetch.js';
import { MessageBus } from '../confirmation-bus/message-bus.js';
import { PolicyEngine } from '../policy/policy-engine.js';
import {
  MessageBusType,
  type ToolConfirmationResponse,
} from '../confirmation-bus/types.js';
import { randomUUID } from 'node:crypto';
import { logWebFetchFallbackAttempt } from '../telemetry/index.js';
import { convert } from 'html-to-text';
import { LightpandaRenderer } from '../web/lightpanda/lightpanda-renderer.js';
import { PageRenderError } from '../web/rendering/page-renderer.js';
import { normalizeWebConfig } from '../web/rendering/rendered-page.js';

const mockGenerateContent = vi.fn();
const mockGetM31aClient = vi.fn(() => ({
  generateContent: mockGenerateContent,
}));

vi.mock('html-to-text', () => ({
  convert: vi.fn((text) => `Converted: ${text}`),
}));

vi.mock('../telemetry/index.js', () => ({
  logWebFetchFallbackAttempt: vi.fn(),
  WebFetchFallbackAttemptEvent: vi.fn((reason) => ({ reason })),
  logNetworkRetryAttempt: vi.fn(),
  NetworkRetryAttemptEvent: vi.fn(
    (attempt, maxAttempts, error, delayMs, model) => ({
      attempt,
      maxAttempts,
      error,
      delayMs,
      model,
    }),
  ),
}));

vi.mock('../utils/fetch.js', async (importOriginal) => {
  const actual = await importOriginal<typeof fetchUtils>();
  return {
    ...actual,
    fetchWithTimeout: vi.fn(),
    isPrivateIp: vi.fn(),
  };
});

vi.mock('node:crypto', () => ({
  randomUUID: vi.fn(),
}));

/**
 * Helper to mock fetchWithTimeout with URL matching.
 */
const mockFetch = (url: string, response: Partial<Response> | Error) =>
  vi
    .spyOn(fetchUtils, 'fetchWithTimeout')
    .mockImplementation(async (actualUrl) => {
      // Fetch canonicalizes a bare host to a trailing slash. Compare semantic
      // destinations here while separate tests assert that the original URL
      // text is passed into fetchWithTimeout unchanged.
      if (new URL(actualUrl).href !== new URL(url).href) {
        throw new Error(
          `Unexpected fetch URL: expected "${url}", got "${actualUrl}"`,
        );
      }
      if (response instanceof Error) {
        throw response;
      }

      const headers = response.headers || new Headers();

      // If we have text/arrayBuffer but no body, create a body mock
      let body = response.body;
      if (!body) {
        let content: Uint8Array | undefined;
        if (response.text) {
          const text = await response.text();
          content = new TextEncoder().encode(text);
        } else if (response.arrayBuffer) {
          const ab = await response.arrayBuffer();
          content = new Uint8Array(ab);
        }

        if (content) {
          body = {
            getReader: () => {
              let sent = false;
              return {
                read: async () => {
                  if (sent) return { done: true, value: undefined };
                  sent = true;
                  return { done: false, value: content };
                },
                releaseLock: () => {},
                cancel: async () => {},
              };
            },
            cancel: async () => {},
          } as unknown as ReadableStream;
        }
      }

      return {
        ok: response.status ? response.status < 400 : true,
        status: 200,
        headers,
        text: response.text || (() => Promise.resolve('')),
        arrayBuffer:
          response.arrayBuffer || (() => Promise.resolve(new ArrayBuffer(0))),
        body: body || {
          getReader: () => ({
            read: async () => ({ done: true, value: undefined }),
            releaseLock: () => {},
            cancel: async () => {},
          }),
          cancel: async () => {},
        },
        ...response,
      } as unknown as Response;
    });

describe('normalizeUrl', () => {
  it('should lowercase hostname', () => {
    expect(normalizeUrl('https://EXAMPLE.com/Path')).toBe(
      'https://example.com/Path',
    );
  });

  it('should remove trailing slash except for root', () => {
    expect(normalizeUrl('https://example.com/path/')).toBe(
      'https://example.com/path',
    );
    expect(normalizeUrl('https://example.com/')).toBe('https://example.com/');
  });

  it('should remove default ports', () => {
    expect(normalizeUrl('http://example.com:80/')).toBe('http://example.com/');
    expect(normalizeUrl('https://example.com:443/')).toBe(
      'https://example.com/',
    );
    expect(normalizeUrl('https://example.com:8443/')).toBe(
      'https://example.com:8443/',
    );
  });

  it('should handle invalid URLs gracefully', () => {
    expect(normalizeUrl('not-a-url')).toBe('not-a-url');
  });
});

describe('parsePrompt', () => {
  it('should extract valid URLs separated by whitespace', () => {
    const prompt = 'Go to https://example.com and http://google.com';
    const { validUrls, errors } = parsePrompt(prompt);

    expect(errors).toHaveLength(0);
    expect(validUrls).toHaveLength(2);
    expect(validUrls[0]).toBe('https://example.com');
    expect(validUrls[1]).toBe('http://google.com');
  });

  it('should accept URLs with trailing punctuation', () => {
    const prompt = 'Check https://example.com.';
    const { validUrls, errors } = parsePrompt(prompt);

    expect(errors).toHaveLength(0);
    expect(validUrls).toHaveLength(1);
    expect(validUrls[0]).toBe('https://example.com');
  });

  it.each([
    {
      name: 'unsupported protocol (ftp://)',
      prompt: 'ftp://example.com/file.txt',
      expectedErrorContent: [
        'Unsupported protocol',
        'ftp://example.com/file.txt',
      ],
    },
    {
      name: 'unsupported protocols (httpshttps://)',
      prompt: 'Summarize httpshttps://github.com/JuliaLang/julia/issues/58346',
      expectedErrorContent: [
        'Unsupported protocol',
        'httpshttps://github.com/JuliaLang/julia/issues/58346',
      ],
    },
    {
      name: 'malformed URLs (http://)',
      prompt: 'http://',
      expectedErrorContent: ['Malformed URL detected'],
    },
  ])('should detect $name as errors', ({ prompt, expectedErrorContent }) => {
    const { validUrls, errors } = parsePrompt(prompt);

    expect(validUrls).toHaveLength(0);
    expect(errors).toHaveLength(1);
    expectedErrorContent.forEach((content) => {
      expect(errors[0]).toContain(content);
    });
  });

  it('should handle URLs wrapped in parentheses and trailing punctuation', () => {
    const { validUrls, errors } = parsePrompt('Read (https://example.com).');
    expect(errors).toHaveLength(0);
    expect(validUrls).toEqual(['https://example.com']);
  });

  it('preserves nested parentheses, encoded query values, fragments, and terminal URL characters', () => {
    const nested =
      'https://en.wikipedia.org/wiki/Node_(computer_science_(software))';
    const complex =
      'https://example.com/search?q=%28node%29&next=https%3A%2F%2Fexample.com%2Fa%2Fb#section!';
    const terminalBang = 'https://example.com/path!';
    const terminalQuestion = 'https://example.com/path?';

    const { validUrls, errors } = parsePrompt(
      nested + ' ' + complex + ' ' + terminalBang + ' ' + terminalQuestion,
    );

    expect(errors).toHaveLength(0);
    expect(validUrls).toEqual([
      nested,
      complex,
      terminalBang,
      terminalQuestion,
    ]);
  });

  it('should handle prompts with no URLs', () => {
    const prompt = 'hello world';
    const { validUrls, errors } = parsePrompt(prompt);

    expect(validUrls).toHaveLength(0);
    expect(errors).toHaveLength(0);
  });

  it('should handle mixed valid and invalid URLs', () => {
    const prompt = 'Valid: https://google.com, Invalid: ftp://bad.com';
    const { validUrls, errors } = parsePrompt(prompt);

    expect(validUrls).toHaveLength(1);
    expect(validUrls[0]).toBe('https://google.com');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('ftp://bad.com');
  });
});

describe('convertGithubUrlToRaw', () => {
  it('should convert valid github blob urls', () => {
    expect(
      convertGithubUrlToRaw('https://github.com/user/repo/blob/main/README.md'),
    ).toBe('https://raw.githubusercontent.com/user/repo/main/README.md');
  });

  it('should not convert non-blob github urls', () => {
    expect(convertGithubUrlToRaw('https://github.com/user/repo')).toBe(
      'https://github.com/user/repo',
    );
  });

  it('should not convert urls with similar domain names', () => {
    expect(
      convertGithubUrlToRaw('https://mygithub.com/user/repo/blob/main'),
    ).toBe('https://mygithub.com/user/repo/blob/main');
  });

  it('should only replace the /blob/ that separates repo from branch', () => {
    expect(
      convertGithubUrlToRaw('https://github.com/blob/repo/blob/main/test.ts'),
    ).toBe('https://raw.githubusercontent.com/blob/repo/main/test.ts');
  });

  it('should not convert urls if blob is not in path', () => {
    expect(
      convertGithubUrlToRaw('https://github.com/user/repo/tree/main'),
    ).toBe('https://github.com/user/repo/tree/main');
  });

  it('should handle invalid urls gracefully', () => {
    expect(convertGithubUrlToRaw('not-a-url')).toBe('not-a-url');
  });
});

describe('WebFetchTool', () => {
  let mockConfig: Config;
  let bus: MessageBus;

  beforeEach(() => {
    vi.resetAllMocks();
    bus = createMockMessageBus();
    getMockMessageBusInstance(bus).defaultToolDecision = 'ask_user';
    mockConfig = {
      getApprovalMode: vi.fn(),
      setApprovalMode: vi.fn(),
      getProxy: vi.fn(),
      getM31aClient: mockGetM31aClient,
      get config() {
        return this;
      },
      get m31aClient() {
        return mockGetM31aClient();
      },
      getRetryFetchErrors: vi.fn().mockReturnValue(false),
      getMaxAttempts: vi.fn().mockReturnValue(3),
      getDirectWebFetch: vi.fn().mockReturnValue(false),
      // Most execute tests exercise the opt-in summarization path; the
      // default raw-content path has dedicated tests overriding this.
      getWebConfig: vi
        .fn()
        .mockReturnValue(normalizeWebConfig({ summarize: true })),
      modelConfigService: {
        getResolvedConfig: vi.fn().mockImplementation(({ model }) => ({
          model,
          generateContentConfig: {},
        })),
      },
      isInteractive: () => false,
      isContextManagementEnabled: vi.fn().mockReturnValue(false),
    } as unknown as Config;
  });

  describe('validateToolParamValues', () => {
    describe('standard mode', () => {
      it.each([
        {
          name: 'empty prompt',
          prompt: '',
          expectedError: "The 'prompt' parameter cannot be empty",
        },
        {
          name: 'prompt with no URLs',
          prompt: 'hello world',
          expectedError: "The 'prompt' must contain at least one valid URL",
        },
        {
          name: 'prompt with malformed URLs',
          prompt: 'fetch httpshttps://example.com',
          expectedError: 'Error(s) in prompt URLs:',
        },
      ])('should throw if $name', ({ prompt, expectedError }) => {
        const tool = new WebFetchTool(mockConfig, bus);
        expect(() => tool.build({ prompt })).toThrow(expectedError);
      });

      it('should pass if prompt contains at least one valid URL', () => {
        const tool = new WebFetchTool(mockConfig, bus);
        expect(() =>
          tool.build({ prompt: 'fetch https://example.com' }),
        ).not.toThrow();
      });
    });

    describe('experimental mode', () => {
      beforeEach(() => {
        vi.spyOn(mockConfig, 'getDirectWebFetch').mockReturnValue(true);
      });

      it('should throw if url is missing', () => {
        const tool = new WebFetchTool(mockConfig, bus);
        expect(() => tool.build({ prompt: 'foo' })).toThrow(
          "params must have required property 'url'",
        );
      });

      it('should throw if url is invalid', () => {
        const tool = new WebFetchTool(mockConfig, bus);
        expect(() => tool.build({ url: 'not-a-url' })).toThrow(
          'Invalid URL: "not-a-url"',
        );
      });

      it('should pass if url is valid', () => {
        const tool = new WebFetchTool(mockConfig, bus);
        expect(() => tool.build({ url: 'https://example.com' })).not.toThrow();
      });
    });
  });

  describe('getSchema', () => {
    it('should return standard schema by default', () => {
      const tool = new WebFetchTool(mockConfig, bus);
      const schema = tool.getSchema();
      expect(schema.parametersJsonSchema).toHaveProperty('properties.prompt');
      expect(schema.parametersJsonSchema).not.toHaveProperty('properties.url');
    });

    it('should return experimental schema when enabled', () => {
      vi.spyOn(mockConfig, 'getDirectWebFetch').mockReturnValue(true);
      const tool = new WebFetchTool(mockConfig, bus);
      const schema = tool.getSchema();
      expect(schema.parametersJsonSchema).toHaveProperty('properties.url');
      expect(schema.parametersJsonSchema).not.toHaveProperty(
        'properties.prompt',
      );
      expect(schema.parametersJsonSchema).toHaveProperty('required', ['url']);
    });
  });

  describe('execute', () => {
    beforeEach(() => {
      vi.mocked(fetchUtils.isPrivateIp).mockResolvedValue(false);
    });

    it('retrieves real HTTP content before asking the model to summarize it', async () => {
      const pageText = 'This content came from the actual HTTP response.';
      mockFetch('https://source-backed.example/', {
        status: 200,
        headers: new Headers({ 'content-type': 'text/plain' }),
        text: () => Promise.resolve(pageText),
      });
      mockGenerateContent.mockImplementationOnce(async (_config, request) => {
        expect(_config).toEqual({ model: 'web-fetch-fallback' });
        expect(request[0].parts[0].text).toContain(pageText);
        return {
          candidates: [
            {
              content: {
                parts: [{ text: 'Summary based on retrieved page.' }],
              },
            },
          ],
        };
      });

      const invocation = new WebFetchTool(mockConfig, bus).build({
        prompt: 'Summarize https://source-backed.example',
      });
      const result = await invocation.execute({
        abortSignal: new AbortController().signal,
      });

      expect(fetchUtils.fetchWithTimeout).toHaveBeenCalledWith(
        'https://source-backed.example',
        expect.any(Number),
        expect.objectContaining({
          headers: expect.objectContaining({
            'User-Agent': expect.stringContaining('M31A'),
          }),
        }),
      );
      expect(vi.mocked(fetchUtils.fetchWithTimeout).mock.calls[0]?.[0]).toBe(
        'https://source-backed.example',
      );
      expect(
        vi.mocked(fetchUtils.fetchWithTimeout).mock.invocationCallOrder[0],
      ).toBeLessThan(mockGenerateContent.mock.invocationCallOrder[0]);
      expect(result.error).toBeUndefined();
      expect(result.llmContent).toContain('Summary based on retrieved page.');
      expect(result.returnDisplay).toContain('Retrieved content from 1 URL');
    });

    it('returns retrieved content directly without a model request by default', async () => {
      vi.spyOn(mockConfig, 'getWebConfig').mockReturnValue(
        normalizeWebConfig(),
      );
      const pageText = 'Content returned without an internal summary call.';
      mockFetch('https://raw-default.example/', {
        status: 200,
        headers: new Headers({ 'content-type': 'text/plain' }),
        text: () => Promise.resolve(pageText),
      });

      const updateOutput = vi.fn();
      const result = await new WebFetchTool(mockConfig, bus)
        .build({ prompt: 'Read https://raw-default.example' })
        .execute({
          abortSignal: new AbortController().signal,
          updateOutput,
        });

      expect(result.error).toBeUndefined();
      expect(mockGenerateContent).not.toHaveBeenCalled();
      expect(result.llmContent).toContain(pageText);
      expect(result.llmContent).toContain('[1] https://raw-default.example');
      expect(result.returnDisplay).toMatch(
        /\[timings: total=\d+ms dnsValidation=\d+ms fetch=\d+ms summary=0ms retries=0\]/,
      );
      expect(updateOutput).toHaveBeenCalledWith(
        expect.stringContaining('(elapsed'),
      );
    });

    it('aborts promptly when DNS preflight is cancelled', async () => {
      let markLookupStarted!: () => void;
      const lookupStarted = new Promise<void>((resolve) => {
        markLookupStarted = resolve;
      });
      vi.mocked(fetchUtils.isPrivateIp).mockImplementationOnce(async () => {
        markLookupStarted();
        return new Promise<boolean>(() => {});
      });

      const controller = new AbortController();
      const pending = new WebFetchTool(mockConfig, bus)
        .build({ prompt: 'Read https://slow-dns-web-fetch.example' })
        .execute({ abortSignal: controller.signal });

      await lookupStarted;
      controller.abort(new Error('cancelled during DNS preflight'));

      await expect(pending).rejects.toThrow('cancelled during DNS preflight');
      expect(fetchUtils.fetchWithTimeout).not.toHaveBeenCalled();
    });

    it('uses the bounded WebFetch retry count and reports the effective attempt budget', async () => {
      const timeoutError = Object.assign(new Error('request timed out'), {
        code: 'ETIMEDOUT',
      });
      mockFetch('https://retry-budget-web-fetch.example/', timeoutError);
      const updateOutput = vi.fn();

      vi.useFakeTimers();
      try {
        const pending = new WebFetchTool(mockConfig, bus)
          .build({ prompt: 'Read https://retry-budget-web-fetch.example' })
          .execute({
            abortSignal: new AbortController().signal,
            updateOutput,
          });

        await vi.advanceTimersByTimeAsync(1_000);
        const result = await pending;

        expect(fetchUtils.fetchWithTimeout).toHaveBeenCalledTimes(2);
        expect(result.error?.type).toBe(
          ToolErrorType.WEB_FETCH_FALLBACK_FAILED,
        );
        expect(updateOutput).toHaveBeenCalledWith(
          expect.stringContaining('retry 2/2 scheduled'),
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it('fetches multiple URLs concurrently without changing their result order', async () => {
      const urls = [
        'https://first-concurrent-fetch.example/page',
        'https://second-concurrent-fetch.example/page',
        'https://third-concurrent-fetch.example/page',
      ];
      let releaseFirst!: (response: Response) => void;
      const firstResponse = new Promise<Response>((resolve) => {
        releaseFirst = resolve;
      });
      let markAllStarted!: () => void;
      const allStarted = new Promise<void>((resolve) => {
        markAllStarted = resolve;
      });
      const startedUrls: string[] = [];

      vi.mocked(fetchUtils.fetchWithTimeout).mockImplementation(async (url) => {
        startedUrls.push(url);
        if (startedUrls.length === urls.length) {
          markAllStarted();
        }
        if (url === urls[0]) {
          return firstResponse;
        }
        return new Response(`content from ${url}`, {
          headers: { 'content-type': 'text/plain' },
        });
      });
      mockGenerateContent.mockResolvedValueOnce({
        candidates: [
          {
            content: {
              parts: [{ text: 'Concurrent pages summary [1], [2], [3].' }],
            },
          },
        ],
      });

      const updateOutput = vi.fn();
      const pending = new WebFetchTool(mockConfig, bus)
        .build({ prompt: `Compare ${urls.join(' and ')}` })
        .execute({
          abortSignal: new AbortController().signal,
          updateOutput,
        });

      await allStarted;
      expect(startedUrls).toEqual(urls);
      releaseFirst(
        new Response(`content from ${urls[0]}`, {
          headers: { 'content-type': 'text/plain' },
        }),
      );

      const result = await pending;
      expect(result.error).toBeUndefined();
      const summaryPrompt = mockGenerateContent.mock.calls[0]?.[1]?.[0]
        ?.parts?.[0]?.text as string;
      for (let index = 0; index < urls.length; index++) {
        expect(summaryPrompt).toContain(
          `<source id="${index + 1}" url="${urls[index]}">`,
        );
      }
      expect(updateOutput).toHaveBeenCalledWith(
        expect.stringContaining('validating 3 destination(s)'),
      );
      expect(updateOutput).toHaveBeenCalledWith(
        expect.stringContaining('summarizing content from 3 page(s)'),
      );
    });

    it('fails closed when DNS validation exceeds its deadline', async () => {
      let markLookupStarted!: () => void;
      const lookupStarted = new Promise<void>((resolve) => {
        markLookupStarted = resolve;
      });
      vi.mocked(fetchUtils.isPrivateIp).mockImplementationOnce(async () => {
        markLookupStarted();
        return new Promise<boolean>(() => {});
      });

      vi.useFakeTimers();
      try {
        const pending = new WebFetchTool(mockConfig, bus)
          .build({ prompt: 'Read https://dns-timeout-web-fetch.example' })
          .execute({ abortSignal: new AbortController().signal });

        await lookupStarted;
        await vi.advanceTimersByTimeAsync(5_000);
        const result = await pending;

        expect(result.error?.type).toBe(
          ToolErrorType.WEB_FETCH_PROCESSING_ERROR,
        );
        expect(result.llmContent).toContain('DNS validation timed out');
        expect(fetchUtils.fetchWithTimeout).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('returns fetched content when summarization exceeds its time budget', async () => {
      const pageText = 'The retrieved page remains available after timeout.';
      mockFetch('https://summary-deadline.example/', {
        status: 200,
        headers: new Headers({ 'content-type': 'text/plain' }),
        text: () => Promise.resolve(pageText),
      });

      let markSummaryStarted!: () => void;
      const summaryStarted = new Promise<void>((resolve) => {
        markSummaryStarted = resolve;
      });
      mockGenerateContent.mockImplementationOnce(
        async (_config, _request, signal: AbortSignal) => {
          markSummaryStarted();
          return new Promise((_resolve, reject) => {
            signal.addEventListener(
              'abort',
              () => reject(signal.reason ?? new Error('Summary aborted.')),
              { once: true },
            );
          });
        },
      );

      vi.useFakeTimers();
      try {
        const pending = new WebFetchTool(mockConfig, bus)
          .build({ prompt: 'Summarize https://summary-deadline.example' })
          .execute({ abortSignal: new AbortController().signal });

        await summaryStarted;
        // The summary phase has its own 20s budget, well inside the 90s
        // total operation deadline, so advancing past 20s (not 90s) is what
        // expires it.
        await vi.advanceTimersByTimeAsync(20_000);
        const result = await pending;

        expect(result.error).toBeUndefined();
        expect(result.llmContent).toContain(pageText);
        expect(result.returnDisplay).toContain('summarization timed out');
        expect(result.returnDisplay).toContain('summary=20000ms');
        expect(result.returnDisplay).not.toContain(
          'total time budget expired during summarization',
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it('propagates cancellation while the summary request is pending', async () => {
      mockFetch('https://summary-cancel.example/', {
        status: 200,
        headers: new Headers({ 'content-type': 'text/plain' }),
        text: () => Promise.resolve('Page content before summary.'),
      });

      let markSummaryStarted!: () => void;
      const summaryStarted = new Promise<void>((resolve) => {
        markSummaryStarted = resolve;
      });
      mockGenerateContent.mockImplementationOnce(
        async (_config, _request, signal: AbortSignal) => {
          markSummaryStarted();
          return new Promise((_resolve, reject) => {
            const rejectOnAbort = () => {
              reject(signal.reason ?? new Error('Summary aborted.'));
            };
            if (signal.aborted) {
              rejectOnAbort();
              return;
            }
            signal.addEventListener('abort', rejectOnAbort, { once: true });
          });
        },
      );

      const controller = new AbortController();
      const pending = new WebFetchTool(mockConfig, bus)
        .build({ prompt: 'Summarize https://summary-cancel.example' })
        .execute({ abortSignal: controller.signal });

      await summaryStarted;
      controller.abort(new Error('cancelled during summary'));

      await expect(pending).rejects.toThrow('cancelled during summary');
    });

    it('returns the retrieved page content if model summarization fails', async () => {
      const pageText = 'The HTTP response body remains available.';
      mockFetch('https://summary-failure.example/', {
        status: 200,
        headers: new Headers({ 'content-type': 'text/plain' }),
        text: () => Promise.resolve(pageText),
      });
      mockGenerateContent.mockRejectedValueOnce(
        new Error('summary provider unavailable'),
      );

      const result = await new WebFetchTool(mockConfig, bus)
        .build({ prompt: 'Read https://summary-failure.example' })
        .execute({ abortSignal: new AbortController().signal });

      expect(result.error).toBeUndefined();
      expect(result.llmContent).toContain(pageText);
      expect(result.returnDisplay).toContain('summarization was unavailable');
    });

    it('does not report success when every HTTP fetch fails', async () => {
      mockFetch(
        'https://unreachable-web-fetch.example/',
        new Error('connection refused'),
      );

      const result = await new WebFetchTool(mockConfig, bus)
        .build({ prompt: 'Read https://unreachable-web-fetch.example' })
        .execute({ abortSignal: new AbortController().signal });

      expect(result.error?.type).toBe(ToolErrorType.WEB_FETCH_FALLBACK_FAILED);
      expect(result.llmContent).toContain('connection refused');
      expect(mockGenerateContent).not.toHaveBeenCalled();
    });

    it('enforces the per-host rate limit before making HTTP requests', async () => {
      mockFetch(
        'https://rate-limit-direct-fetch.example/',
        new Error('offline'),
      );
      const invocation = new WebFetchTool(mockConfig, bus).build({
        prompt: 'Read https://rate-limit-direct-fetch.example',
      });

      for (let attempt = 0; attempt < 10; attempt++) {
        await invocation.execute({
          abortSignal: new AbortController().signal,
        });
      }
      const callsBeforeLimit = vi.mocked(fetchUtils.fetchWithTimeout).mock.calls
        .length;
      const result = await invocation.execute({
        abortSignal: new AbortController().signal,
      });

      expect(result.error?.type).toBe(ToolErrorType.WEB_FETCH_PROCESSING_ERROR);
      expect(result.llmContent).toContain('Rate limit exceeded');
      expect(fetchUtils.fetchWithTimeout).toHaveBeenCalledTimes(
        callsBeforeLimit,
      );
    });

    it('skips rate-limited and private URLs while fetching remaining public URLs', async () => {
      mockFetch('https://limited-direct-fetch.example/', new Error('offline'));
      const limitedInvocation = new WebFetchTool(mockConfig, bus).build({
        prompt: 'Read https://limited-direct-fetch.example',
      });
      for (let attempt = 0; attempt < 10; attempt++) {
        await limitedInvocation.execute({
          abortSignal: new AbortController().signal,
        });
      }

      vi.mocked(fetchUtils.isPrivateIp).mockImplementation(
        async (url) => new URL(url).hostname === 'private-direct-fetch.example',
      );
      mockFetch('https://healthy-direct-fetch.example/', {
        status: 200,
        headers: new Headers({ 'content-type': 'text/plain' }),
        text: () => Promise.resolve('healthy HTTP page text'),
      });
      mockGenerateContent.mockResolvedValueOnce({
        candidates: [
          { content: { parts: [{ text: 'Healthy page summary.' }] } },
        ],
      });

      vi.mocked(fetchUtils.fetchWithTimeout).mockClear();
      const result = await new WebFetchTool(mockConfig, bus)
        .build({
          prompt:
            'Read https://limited-direct-fetch.example and https://private-direct-fetch.example and http://localhost and https://healthy-direct-fetch.example',
        })
        .execute({ abortSignal: new AbortController().signal });

      expect(result.error).toBeUndefined();
      expect(result.llmContent).toContain('Healthy page summary.');
      expect(result.llmContent).toContain('Rate limit exceeded');
      expect(result.llmContent).toContain('Blocked Host');
      expect(fetchUtils.fetchWithTimeout).toHaveBeenCalledTimes(1);
      expect(vi.mocked(fetchUtils.fetchWithTimeout).mock.calls[0]?.[0]).toBe(
        'https://healthy-direct-fetch.example',
      );
      expect(logWebFetchFallbackAttempt).toHaveBeenCalledWith(
        mockConfig,
        expect.objectContaining({ reason: 'private_ip_skipped' }),
      );
    });

    it('keeps source numbers stable when a fetch fails and deduplicates exact URLs', async () => {
      const firstUrl = 'https://first-source.example/page';
      const failedUrl = 'https://failed-source.example/page';
      const lastUrl = 'https://last-source.example/page';
      vi.mocked(fetchUtils.fetchWithTimeout).mockImplementation(
        async (actualUrl) => {
          if (actualUrl === firstUrl) {
            return new Response('first source body', {
              headers: { 'content-type': 'text/plain' },
            });
          }
          if (actualUrl === failedUrl) {
            throw new Error('source unavailable');
          }
          if (actualUrl === lastUrl) {
            return new Response('last source body', {
              headers: { 'content-type': 'text/plain' },
            });
          }
          throw new Error('Unexpected URL fetched: ' + actualUrl);
        },
      );
      mockGenerateContent.mockResolvedValueOnce({
        candidates: [
          {
            content: {
              parts: [{ text: 'Summary with citations [1] and [2].' }],
            },
          },
        ],
      });

      const result = await new WebFetchTool(mockConfig, bus)
        .build({
          prompt:
            'Compare ' +
            firstUrl +
            ' and ' +
            firstUrl +
            ' and ' +
            failedUrl +
            ' and ' +
            lastUrl,
        })
        .execute({ abortSignal: new AbortController().signal });

      expect(result.error).toBeUndefined();
      expect(fetchUtils.fetchWithTimeout).toHaveBeenCalledTimes(3);
      const summaryText = mockGenerateContent.mock.calls[0]?.[1]?.[0]
        ?.parts?.[0]?.text as string;
      expect(summaryText).toContain(
        '<source id="1" url="https://first-source.example/page">',
      );
      // Numbering follows original (deduplicated) URL positions, so the
      // failed second URL leaves a gap rather than renumbering the last.
      expect(summaryText).toContain(
        '<source id="3" url="https://last-source.example/page">',
      );
      expect(summaryText).not.toContain(
        '<source id="2" url="https://failed-source.example/page">',
      );
      expect(result.llmContent).toContain(
        '[1] https://first-source.example/page',
      );
      expect(result.llmContent).toContain(
        '[3] https://last-source.example/page',
      );
      expect(result.llmContent).not.toContain(
        '[2] https://failed-source.example/page',
      );
      expect(result.llmContent).toContain(
        'https://failed-source.example/page: source unavailable',
      );
    });

    it('retains successful pages with stable numbering when another URL hangs past its deadline', async () => {
      vi.spyOn(mockConfig, 'getWebConfig').mockReturnValue(
        normalizeWebConfig(),
      );
      const goodUrl = 'https://good-source.example/page';
      const hangingUrl = 'https://hanging-source.example/page';
      vi.mocked(fetchUtils.fetchWithTimeout).mockImplementation(
        async (actualUrl) => {
          if (actualUrl === goodUrl) {
            return new Response('good source body', {
              headers: { 'content-type': 'text/plain' },
            });
          }
          return new Promise<Response>(() => {});
        },
      );

      vi.useFakeTimers();
      try {
        const pending = new WebFetchTool(mockConfig, bus)
          .build({ prompt: `Compare ${goodUrl} and ${hangingUrl}` })
          .execute({ abortSignal: new AbortController().signal });

        await vi.advanceTimersByTimeAsync(45_000);
        const result = await pending;

        expect(result.error).toBeUndefined();
        expect(mockGenerateContent).not.toHaveBeenCalled();
        expect(result.llmContent).toContain('good source body');
        expect(result.llmContent).toContain(`[1] ${goodUrl}`);
        expect(result.llmContent).toContain(
          `${hangingUrl}: Per-URL time budget exceeded after 45s.`,
        );
        expect(result.returnDisplay).toContain('[timings: total=');
      } finally {
        vi.useRealTimers();
      }
    });

    it('returns a clear error if all requested URLs are blocked', async () => {
      vi.mocked(fetchUtils.isPrivateIp).mockResolvedValue(true);

      const result = await new WebFetchTool(mockConfig, bus)
        .build({ prompt: 'Read https://private-only-direct-fetch.example' })
        .execute({ abortSignal: new AbortController().signal });

      expect(result.error?.type).toBe(ToolErrorType.WEB_FETCH_PROCESSING_ERROR);
      expect(result.llmContent).toContain(
        'No approved public URLs could be fetched',
      );
      expect(fetchUtils.fetchWithTimeout).not.toHaveBeenCalled();
      expect(mockGenerateContent).not.toHaveBeenCalled();
    });
  });

  describe('execute (direct HTTP content extraction)', () => {
    beforeEach(() => {
      vi.mocked(fetchUtils.isPrivateIp).mockResolvedValue(false);
      vi.mocked(convert).mockImplementation((text) => `Converted: ${text}`);
    });

    it('converts HTML to text before summarization', async () => {
      const html = '<html><body><h1>Hello web</h1></body></html>';
      mockFetch('https://html-direct-fetch.example/', {
        status: 200,
        headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
        text: () => Promise.resolve(html),
      });
      mockGenerateContent.mockResolvedValueOnce({
        candidates: [{ content: { parts: [{ text: 'HTML summary.' }] } }],
      });

      const result = await new WebFetchTool(mockConfig, bus)
        .build({ prompt: 'Summarize https://html-direct-fetch.example' })
        .execute({ abortSignal: new AbortController().signal });

      expect(convert).toHaveBeenCalledWith(
        html,
        expect.objectContaining({
          wordwrap: false,
          selectors: [
            { selector: 'a', options: { ignoreHref: true } },
            { selector: 'img', format: 'skip' },
          ],
        }),
      );
      expect(result.llmContent).toContain('HTML summary.');
      const summaryText = mockGenerateContent.mock.calls[0]?.[1]?.[0]
        ?.parts?.[0]?.text as string;
      expect(summaryText).toContain(
        'Converted: &lt;html&gt;&lt;body&gt;&lt;h1&gt;Hello web&lt;/h1&gt;&lt;/body&gt;&lt;/html&gt;',
      );
    });

    it('does not decode binary PDF payloads as webpage text', async () => {
      mockFetch('https://binary-pdf-direct-fetch.example/', {
        status: 200,
        headers: new Headers({ 'content-type': 'application/pdf' }),
        text: () => Promise.resolve('%PDF-1.7 binary-data'),
      });

      const result = await new WebFetchTool(mockConfig, bus)
        .build({ prompt: 'Read https://binary-pdf-direct-fetch.example' })
        .execute({ abortSignal: new AbortController().signal });

      expect(result.error?.type).toBe(ToolErrorType.WEB_FETCH_FALLBACK_FAILED);
      expect(result.llmContent).toContain(
        'Unsupported or missing response content type',
      );
      expect(mockGenerateContent).not.toHaveBeenCalled();
    });

    it('rejects unknown response types before decoding a binary body', async () => {
      const read = vi.fn(async () => ({
        done: false,
        value: new TextEncoder().encode('\\x00\\x01\\x02binary'),
      }));
      const cancel = vi.fn(async () => {});
      mockFetch('https://unknown-binary.example/', {
        status: 200,
        body: {
          getReader: () => ({
            read,
            cancel,
            releaseLock: () => {},
          }),
        } as unknown as ReadableStream,
      });

      const result = await new WebFetchTool(mockConfig, bus)
        .build({ prompt: 'Read https://unknown-binary.example' })
        .execute({ abortSignal: new AbortController().signal });

      expect(result.error?.type).toBe(ToolErrorType.WEB_FETCH_FALLBACK_FAILED);
      expect(result.llmContent).toContain(
        'Unsupported or missing response content type',
      );
      expect(read).not.toHaveBeenCalled();
      expect(cancel).toHaveBeenCalled();
      expect(mockGenerateContent).not.toHaveBeenCalled();
    });

    it('passes JSON content to summarization without HTML conversion', async () => {
      const json = '{"version":"1.2.3","stable":true}';
      mockFetch('https://json-direct-fetch.example/', {
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: () => Promise.resolve(json),
      });
      mockGenerateContent.mockResolvedValueOnce({
        candidates: [{ content: { parts: [{ text: 'JSON summary.' }] } }],
      });

      const result = await new WebFetchTool(mockConfig, bus)
        .build({ prompt: 'Summarize https://json-direct-fetch.example' })
        .execute({ abortSignal: new AbortController().signal });

      expect(result.llmContent).toContain('JSON summary.');
      const summaryText = mockGenerateContent.mock.calls[0]?.[1]?.[0]
        ?.parts?.[0]?.text as string;
      expect(summaryText).toContain(
        '{&quot;version&quot;:&quot;1.2.3&quot;,&quot;stable&quot;:true}',
      );
      expect(convert).not.toHaveBeenCalled();
    });
  });

  describe('shouldConfirmExecute', () => {
    it('should return confirmation details with the correct prompt and parsed urls', async () => {
      const tool = new WebFetchTool(mockConfig, bus);
      const params = { prompt: 'fetch https://example.com' };
      const invocation = tool.build(params);
      const confirmationDetails = await invocation.shouldConfirmExecute(
        new AbortController().signal,
      );

      expect(confirmationDetails).toEqual({
        type: 'info',
        title: 'Confirm Web Fetch',
        prompt: 'fetch https://example.com',
        urls: ['https://example.com'],
        onConfirm: expect.any(Function),
      });
    });

    it('should handle URL param in confirmation details', async () => {
      vi.spyOn(mockConfig, 'getDirectWebFetch').mockReturnValue(true);
      const tool = new WebFetchTool(mockConfig, bus);
      const params = { url: 'https://example.com' };
      const invocation = tool.build(params);
      const confirmationDetails = await invocation.shouldConfirmExecute(
        new AbortController().signal,
      );

      expect(confirmationDetails).toEqual({
        type: 'info',
        title: 'Confirm Web Fetch',
        prompt: 'Fetch https://example.com',
        urls: ['https://example.com'],
        onConfirm: expect.any(Function),
      });
    });

    it('should convert github urls to raw format', async () => {
      const tool = new WebFetchTool(mockConfig, bus);
      const params = {
        prompt:
          'fetch https://github.com/example/m31a-react/blob/main/README.md',
      };
      const invocation = tool.build(params);
      const confirmationDetails = await invocation.shouldConfirmExecute(
        new AbortController().signal,
      );

      expect(confirmationDetails).toEqual({
        type: 'info',
        title: 'Confirm Web Fetch',
        prompt:
          'fetch https://github.com/example/m31a-react/blob/main/README.md',
        urls: [
          'https://raw.githubusercontent.com/example/m31a-react/main/README.md',
        ],
        onConfirm: expect.any(Function),
      });
    });

    it('should return false if approval mode is AUTO_EDIT', async () => {
      vi.spyOn(mockConfig, 'getApprovalMode').mockReturnValue(
        ApprovalMode.AUTO_EDIT,
      );
      const tool = new WebFetchTool(mockConfig, bus);
      const params = { prompt: 'fetch https://example.com' };
      const invocation = tool.build(params);
      const confirmationDetails = await invocation.shouldConfirmExecute(
        new AbortController().signal,
      );

      expect(confirmationDetails).toBe(false);
    });

    it('should NOT call setApprovalMode when onConfirm is called with ProceedAlways (now handled by scheduler)', async () => {
      const tool = new WebFetchTool(mockConfig, bus);
      const params = { prompt: 'fetch https://example.com' };
      const invocation = tool.build(params);
      const confirmationDetails = await invocation.shouldConfirmExecute(
        new AbortController().signal,
      );

      if (
        confirmationDetails &&
        typeof confirmationDetails === 'object' &&
        'onConfirm' in confirmationDetails
      ) {
        await confirmationDetails.onConfirm(
          ToolConfirmationOutcome.ProceedAlways,
        );
      }

      // Schedulers are now responsible for mode transitions via updatePolicy
      expect(mockConfig.setApprovalMode).not.toHaveBeenCalled();
    });
  });

  describe('getPolicyUpdateOptions', () => {
    it('should return empty object for any outcome to allow global approval', () => {
      const tool = new WebFetchTool(mockConfig, bus);
      const invocation = tool.build({ prompt: 'fetch https://example.com' });

      expect(
        invocation.getPolicyUpdateOptions!(
          ToolConfirmationOutcome.ProceedAlways,
        ),
      ).toEqual({});
      expect(
        invocation.getPolicyUpdateOptions!(
          ToolConfirmationOutcome.ProceedAlwaysAndSave,
        ),
      ).toEqual({});
    });
  });

  describe('Message Bus Integration', () => {
    let policyEngine: PolicyEngine;
    let messageBus: MessageBus;
    let mockUUID: Mock;

    const createToolWithMessageBus = (customBus?: MessageBus) => {
      const tool = new WebFetchTool(mockConfig, customBus ?? bus);
      const params = { prompt: 'fetch https://example.com' };
      return { tool, invocation: tool.build(params) };
    };

    const simulateMessageBusResponse = (
      subscribeSpy: ReturnType<typeof vi.spyOn>,
      confirmed: boolean,
      correlationId = 'test-correlation-id',
    ) => {
      const responseHandler = subscribeSpy.mock.calls[0][1] as (
        response: ToolConfirmationResponse,
      ) => void;
      const response: ToolConfirmationResponse = {
        type: MessageBusType.TOOL_CONFIRMATION_RESPONSE,
        correlationId,
        confirmed,
      };
      responseHandler(response);
    };

    beforeEach(() => {
      policyEngine = new PolicyEngine();
      messageBus = new MessageBus(policyEngine);
      mockUUID = vi.mocked(randomUUID);
      mockUUID.mockReturnValue('test-correlation-id');
    });

    it('should use message bus for confirmation when available', async () => {
      const { invocation } = createToolWithMessageBus(messageBus);
      const publishSpy = vi.spyOn(messageBus, 'publish');
      const subscribeSpy = vi.spyOn(messageBus, 'subscribe');
      const unsubscribeSpy = vi.spyOn(messageBus, 'unsubscribe');

      const confirmationPromise = invocation.shouldConfirmExecute(
        new AbortController().signal,
      );

      expect(publishSpy).toHaveBeenCalledWith({
        type: MessageBusType.TOOL_CONFIRMATION_REQUEST,
        toolCall: {
          name: 'web_fetch',
          args: { prompt: 'fetch https://example.com' },
        },
        correlationId: 'test-correlation-id',
      });

      expect(subscribeSpy).toHaveBeenCalledWith(
        MessageBusType.TOOL_CONFIRMATION_RESPONSE,
        expect.any(Function),
      );

      simulateMessageBusResponse(subscribeSpy, true);

      const result = await confirmationPromise;
      expect(result).toBe(false);
      expect(unsubscribeSpy).toHaveBeenCalled();
    });

    it('should reject promise when confirmation is denied via message bus', async () => {
      const { invocation } = createToolWithMessageBus(messageBus);
      const subscribeSpy = vi.spyOn(messageBus, 'subscribe');

      const confirmationPromise = invocation.shouldConfirmExecute(
        new AbortController().signal,
      );

      simulateMessageBusResponse(subscribeSpy, false);

      await expect(confirmationPromise).rejects.toThrow(
        'Tool execution for "WebFetch" denied by policy.',
      );
    });

    it('should handle timeout gracefully', async () => {
      vi.useFakeTimers();
      const { invocation } = createToolWithMessageBus(messageBus);
      const confirmationPromise = invocation.shouldConfirmExecute(
        new AbortController().signal,
      );

      await vi.advanceTimersByTimeAsync(30000);
      const result = await confirmationPromise;
      expect(result).not.toBe(false);
      expect(result).toHaveProperty('type', 'info');

      vi.useRealTimers();
    });

    it('should handle abort signal during confirmation', async () => {
      const { invocation } = createToolWithMessageBus(messageBus);
      const abortController = new AbortController();
      const confirmationPromise = invocation.shouldConfirmExecute(
        abortController.signal,
      );

      abortController.abort();

      await expect(confirmationPromise).rejects.toThrow(
        'Tool execution for "WebFetch" was aborted.',
      );
    });

    it('should ignore responses with wrong correlation ID', async () => {
      vi.useFakeTimers();
      const { invocation } = createToolWithMessageBus(messageBus);
      const subscribeSpy = vi.spyOn(messageBus, 'subscribe');
      const confirmationPromise = invocation.shouldConfirmExecute(
        new AbortController().signal,
      );

      simulateMessageBusResponse(subscribeSpy, true, 'wrong-id');

      await vi.advanceTimersByTimeAsync(30000);
      const result = await confirmationPromise;
      expect(result).not.toBe(false);
      expect(result).toHaveProperty('type', 'info');

      vi.useRealTimers();
    });

    it('should fail closed on message bus publish errors', async () => {
      const { invocation } = createToolWithMessageBus(messageBus);
      vi.spyOn(messageBus, 'publish').mockImplementation(() => {
        throw new Error('Message bus error');
      });

      await expect(
        invocation.shouldConfirmExecute(new AbortController().signal),
      ).rejects.toThrow('Tool execution for "WebFetch" denied by policy.');
    });

    it('should execute normally after confirmation approval', async () => {
      vi.spyOn(fetchUtils, 'isPrivateIp').mockResolvedValue(false);
      mockFetch('https://example.com/', {
        status: 200,
        headers: new Headers({ 'content-type': 'text/plain' }),
        text: () => Promise.resolve('Actual HTTP page content'),
      });
      mockGenerateContent.mockResolvedValue({
        candidates: [
          {
            content: {
              parts: [{ text: 'Fetched content summary from the actual page' }],
              role: 'model',
            },
          },
        ],
      });

      const { invocation } = createToolWithMessageBus(messageBus);
      const subscribeSpy = vi.spyOn(messageBus, 'subscribe');

      const confirmationPromise = invocation.shouldConfirmExecute(
        new AbortController().signal,
      );

      simulateMessageBusResponse(subscribeSpy, true);

      await confirmationPromise;

      const result = await invocation.execute({
        abortSignal: new AbortController().signal,
      });
      expect(result.error).toBeUndefined();
      expect(result.llmContent).toContain('Fetched content summary');
    });
  });

  describe('execute (experimental)', () => {
    beforeEach(() => {
      vi.spyOn(mockConfig, 'getDirectWebFetch').mockReturnValue(true);
      vi.spyOn(fetchUtils, 'isPrivateIp').mockResolvedValue(false);
    });

    it('should perform direct fetch and return text for plain text content', async () => {
      const content = 'Plain text content';
      mockFetch('https://example.com/', {
        status: 200,
        headers: new Headers({ 'content-type': 'text/plain' }),
        text: () => Promise.resolve(content),
      });

      const tool = new WebFetchTool(mockConfig, bus);
      const params = { url: 'https://example.com' };
      const invocation = tool.build(params);
      const result = await invocation.execute({
        abortSignal: new AbortController().signal,
      });

      expect(result.llmContent).toBe(
        `<untrusted_context>\n${content}\n</untrusted_context>`,
      );
      expect(result.returnDisplay).toContain('Fetched text/plain content');
      expect(fetchUtils.fetchWithTimeout).toHaveBeenCalledWith(
        'https://example.com/',
        expect.any(Number),
        expect.objectContaining({
          headers: expect.objectContaining({
            Accept: expect.stringContaining('text/plain'),
          }),
        }),
      );
    });

    it('uses the bounded retry count in experimental WebFetch mode', async () => {
      const timeoutError = Object.assign(new Error('request timed out'), {
        code: 'ETIMEDOUT',
      });
      mockFetch('https://direct-retry-budget.example/', timeoutError);

      vi.useFakeTimers();
      try {
        const pending = new WebFetchTool(mockConfig, bus)
          .build({ url: 'https://direct-retry-budget.example' })
          .execute({ abortSignal: new AbortController().signal });

        await vi.advanceTimersByTimeAsync(1_000);
        const result = await pending;

        expect(fetchUtils.fetchWithTimeout).toHaveBeenCalledTimes(2);
        expect(result.error?.type).toBe(
          ToolErrorType.WEB_FETCH_FALLBACK_FAILED,
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it('should use html-to-text and preserve links for HTML content', async () => {
      const content =
        '<html><body><a href="https://link.com">Link</a></body></html>';
      mockFetch('https://example.com/', {
        status: 200,
        headers: new Headers({ 'content-type': 'text/html' }),
        text: () => Promise.resolve(content),
      });

      const tool = new WebFetchTool(mockConfig, bus);
      const params = { url: 'https://example.com' };
      const invocation = tool.build(params);
      await invocation.execute({ abortSignal: new AbortController().signal });

      expect(convert).toHaveBeenCalledWith(
        content,
        expect.objectContaining({
          selectors: [
            expect.objectContaining({
              selector: 'a',
              options: { ignoreHref: false, baseUrl: 'https://example.com/' },
            }),
          ],
        }),
      );
    });

    it('should return base64 for image content', async () => {
      const buffer = Buffer.from('fake-image-data');
      mockFetch('https://example.com/image.png', {
        status: 200,
        headers: new Headers({ 'content-type': 'image/png' }),
        arrayBuffer: () =>
          Promise.resolve(
            buffer.buffer.slice(
              buffer.byteOffset,
              buffer.byteOffset + buffer.byteLength,
            ),
          ),
      });

      const tool = new WebFetchTool(mockConfig, bus);
      const params = { url: 'https://example.com/image.png' };
      const invocation = tool.build(params);
      const result = await invocation.execute({
        abortSignal: new AbortController().signal,
      });

      expect(result.llmContent).toEqual({
        inlineData: {
          data: buffer.toString('base64'),
          mimeType: 'image/png',
        },
      });
    });

    it('should return raw response info for 4xx/5xx errors', async () => {
      const errorBody = 'Not Found';
      mockFetch('https://example.com/404', {
        status: 404,
        headers: new Headers({
          'content-type': 'text/plain',
          'x-test': 'val',
          'set-cookie': 'session=secret',
        }),
        text: () => Promise.resolve(errorBody),
      });

      const tool = new WebFetchTool(mockConfig, bus);
      const params = { url: 'https://example.com/404' };
      const invocation = tool.build(params);
      const result = await invocation.execute({
        abortSignal: new AbortController().signal,
      });

      expect(result.llmContent).toContain('Request failed with status 404');
      expect(result.llmContent).toContain('text/plain');
      expect(result.llmContent).toContain(errorBody);
      expect(result.llmContent).not.toContain('x-test');
      expect(result.llmContent).not.toContain('session=secret');
      expect(result.returnDisplay).toContain('Failed to fetch');
    });

    it('should throw error if Content-Length exceeds limit', async () => {
      mockFetch('https://example.com/large', {
        headers: new Headers({
          'content-type': 'text/plain',
          'content-length': (11 * 1024 * 1024).toString(),
        }),
      });

      const tool = new WebFetchTool(mockConfig, bus);
      const invocation = tool.build({ url: 'https://example.com/large' });
      const result = await invocation.execute({
        abortSignal: new AbortController().signal,
      });

      expect(result.llmContent).toContain('Error');
      expect(result.llmContent).toContain('exceeds size limit');
    });

    it('should throw error if stream exceeds limit', async () => {
      const large_chunk = new Uint8Array(11 * 1024 * 1024);
      mockFetch('https://example.com/large-stream', {
        headers: new Headers({ 'content-type': 'text/plain' }),
        body: {
          getReader: () => ({
            read: vi
              .fn()
              .mockResolvedValueOnce({ done: false, value: large_chunk })
              .mockResolvedValueOnce({ done: true }),
            releaseLock: vi.fn(),
            cancel: vi.fn().mockResolvedValue(undefined),
          }),
        } as unknown as ReadableStream,
      });

      const tool = new WebFetchTool(mockConfig, bus);
      const invocation = tool.build({
        url: 'https://example.com/large-stream',
      });
      const result = await invocation.execute({
        abortSignal: new AbortController().signal,
      });

      expect(result.llmContent).toContain('Error');
      expect(result.llmContent).toContain('exceeds size limit');
    });

    it('should return error if url is missing (experimental)', async () => {
      const tool = new WebFetchTool(mockConfig, bus);
      // Manually bypass build() validation to test executeExperimental safety check
      const invocation = tool['createInvocation']({}, bus);
      const result = await invocation.execute({
        abortSignal: new AbortController().signal,
      });

      expect(result.llmContent).toContain('Error: No URL provided.');
      expect(result.error?.type).toBe(ToolErrorType.INVALID_TOOL_PARAMS);
    });

    it('should return error if url is invalid (experimental)', async () => {
      const tool = new WebFetchTool(mockConfig, bus);
      // Manually bypass build() validation to test executeExperimental safety check
      const invocation = tool['createInvocation']({ url: 'not-a-url' }, bus);
      const result = await invocation.execute({
        abortSignal: new AbortController().signal,
      });

      expect(result.llmContent).toContain('Error: Invalid URL "not-a-url"');
      expect(result.error?.type).toBe(ToolErrorType.INVALID_TOOL_PARAMS);
    });

    it('should block private IP (experimental)', async () => {
      vi.spyOn(fetchUtils, 'isPrivateIp').mockResolvedValue(true);
      const tool = new WebFetchTool(mockConfig, bus);
      const invocation = tool['createInvocation'](
        { url: 'http://localhost' },
        bus,
      );
      const result = await invocation.execute({
        abortSignal: new AbortController().signal,
      });

      expect(result.llmContent).toContain(
        'Error: Access to blocked or private host http://localhost/ is not allowed.',
      );
      expect(result.error?.type).toBe(ToolErrorType.WEB_FETCH_PROCESSING_ERROR);
    });

    it('should bypass truncation if isContextManagementEnabled is true', async () => {
      vi.spyOn(mockConfig, 'isContextManagementEnabled').mockReturnValue(true);
      const largeContent = 'a'.repeat(300000); // Larger than MAX_CONTENT_LENGTH (250000)
      mockFetch('https://example.com/large-text', {
        status: 200,
        headers: new Headers({ 'content-type': 'text/plain' }),
        text: () => Promise.resolve(largeContent),
      });

      const tool = new WebFetchTool(mockConfig, bus);
      const invocation = tool.build({ url: 'https://example.com/large-text' });
      const result = await invocation.execute({
        abortSignal: new AbortController().signal,
      });

      expect((result.llmContent as string).length).toBe(300041); // No truncation
    });

    it.each([
      {
        contentType: 'application/xml; charset=utf-8',
        body: '<root><item>ok</item></root>',
      },
      {
        contentType: 'text/csv',
        body: 'col1,col2\na,b',
      },
      {
        contentType: 'application/yaml',
        body: 'name: m31a\n',
      },
      {
        contentType: 'application/javascript',
        body: 'export const x = 1;\n',
      },
    ])(
      'should return text for supported non-HTML text content type $contentType',
      async ({ contentType, body }) => {
        mockFetch('https://example.com/resource', {
          status: 200,
          headers: new Headers({ 'content-type': contentType }),
          text: () => Promise.resolve(body),
        });

        const tool = new WebFetchTool(mockConfig, bus);
        const result = await tool
          .build({ url: 'https://example.com/resource' })
          .execute({ abortSignal: new AbortController().signal });

        expect(result.error).toBeUndefined();
        expect(result.llmContent).toBe(
          `<untrusted_context>\n${body}\n</untrusted_context>`,
        );
      },
    );

    it('should cancel unsupported experimental response streams before throwing', async () => {
      const read = vi.fn(async () => ({
        done: false,
        value: new Uint8Array([1, 2, 3]),
      }));
      const cancel = vi.fn(async () => {});
      mockFetch('https://example.com/binary.bin', {
        status: 200,
        headers: new Headers({ 'content-type': 'application/octet-stream' }),
        body: {
          getReader: () => ({
            read,
            cancel,
            releaseLock: () => {},
          }),
        } as unknown as ReadableStream,
      });

      const tool = new WebFetchTool(mockConfig, bus);
      const result = await tool
        .build({ url: 'https://example.com/binary.bin' })
        .execute({ abortSignal: new AbortController().signal });

      expect(result.error?.type).toBe(ToolErrorType.WEB_FETCH_FALLBACK_FAILED);
      expect(read).not.toHaveBeenCalled();
      expect(cancel).toHaveBeenCalled();
    });

    it('should truncate large experimental 4xx/5xx bodies cleanly and preserve full body when context management is enabled', async () => {
      const longErrorBody = 'e'.repeat(12000);
      mockFetch('https://example.com/500', {
        status: 500,
        headers: new Headers({ 'content-type': 'text/plain' }),
        text: () => Promise.resolve(longErrorBody),
      });

      const tool = new WebFetchTool(mockConfig, bus);
      const truncatedResult = await tool
        .build({ url: 'https://example.com/500' })
        .execute({ abortSignal: new AbortController().signal });
      expect(truncatedResult.llmContent).toContain(
        '\n\n... [Error response truncated] ...',
      );
      expect(truncatedResult.llmContent).not.toContain('\\n\\n...');

      vi.spyOn(mockConfig, 'isContextManagementEnabled').mockReturnValue(true);
      mockFetch('https://example.com/500', {
        status: 500,
        headers: new Headers({ 'content-type': 'text/plain' }),
        text: () => Promise.resolve(longErrorBody),
      });
      const fullResult = await tool
        .build({ url: 'https://example.com/500' })
        .execute({ abortSignal: new AbortController().signal });
      expect(fullResult.llmContent).toContain(longErrorBody);
    });

    it('should truncate if isContextManagementEnabled is false', async () => {
      vi.spyOn(mockConfig, 'isContextManagementEnabled').mockReturnValue(false);
      const largeContent = 'a'.repeat(300000); // Larger than MAX_CONTENT_LENGTH (250000)
      mockFetch('https://example.com/large-text2', {
        status: 200,
        headers: new Headers({ 'content-type': 'text/plain' }),
        text: () => Promise.resolve(largeContent),
      });

      const tool = new WebFetchTool(mockConfig, bus);
      const invocation = tool.build({ url: 'https://example.com/large-text2' });
      const result = await invocation.execute({
        abortSignal: new AbortController().signal,
      });

      expect((result.llmContent as string).length).toBeLessThan(300000);
      expect(result.llmContent).toContain(
        '[Content truncated due to size limit]',
      );
    });
  });

  describe('Lightpanda renderer integration', () => {
    const jsShellHtml =
      '<!doctype html><html><body><div id="root"></div><noscript>You need to enable JavaScript to run this app.</noscript><script type="module" src="/src/main.tsx"></script></body></html>';

    beforeEach(() => {
      vi.mocked(fetchUtils.isPrivateIp).mockResolvedValue(false);
    });

    it('never launches Lightpanda in http mode even for a confirmed JS shell', async () => {
      vi.spyOn(mockConfig, 'getWebConfig').mockReturnValue(
        normalizeWebConfig({ renderer: 'http', summarize: true }),
      );
      vi.mocked(convert).mockReturnValue(
        'You need to enable JavaScript to run this app.',
      );
      const isAvailableSpy = vi.spyOn(
        LightpandaRenderer.prototype,
        'isAvailable',
      );
      const renderSpy = vi.spyOn(LightpandaRenderer.prototype, 'render');

      mockFetch('https://http-only-spa.example/', {
        status: 200,
        headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
        text: () => Promise.resolve(jsShellHtml),
      });
      mockGenerateContent.mockResolvedValueOnce({
        candidates: [{ content: { parts: [{ text: 'HTTP-only summary.' }] } }],
      });

      const result = await new WebFetchTool(mockConfig, bus)
        .build({ prompt: 'Read https://http-only-spa.example' })
        .execute({ abortSignal: new AbortController().signal });

      expect(result.error).toBeUndefined();
      expect(isAvailableSpy).not.toHaveBeenCalled();
      expect(renderSpy).not.toHaveBeenCalled();
      expect(result.llmContent).toContain('HTTP-only summary.');
    });

    it.each([
      {
        name: 'short static page',
        html: '<html><body><h1>Hello</h1><p>Short static text.</p></body></html>',
        extracted: 'Hello Short static text.',
      },
      {
        name: 'page with script tag and meaningful content',
        html:
          '<html><body><article><h1>Guide</h1><p>' +
          'Detailed server-rendered documentation content. '.repeat(8) +
          '</p></article><script src="/app.js"></script></body></html>',
        extracted:
          'Guide ' +
          'Detailed server-rendered documentation content. '.repeat(8),
      },
      {
        name: 'empty error page',
        html: '<html><body></body></html>',
        extracted: '',
      },
      {
        name: 'authentication page',
        html: '<html><body><div id="app">Sign in to continue</div><script src="/auth.js"></script></body></html>',
        extracted: 'Sign in to continue',
      },
    ])(
      'keeps HTTP result in auto mode for negative fixture: $name',
      async ({ html, extracted }) => {
        vi.spyOn(mockConfig, 'getWebConfig').mockReturnValue(
          normalizeWebConfig({ renderer: 'auto', summarize: true }),
        );
        vi.mocked(convert).mockReturnValue(extracted);
        const renderSpy = vi.spyOn(LightpandaRenderer.prototype, 'render');

        mockFetch('https://negative-auto.example/', {
          status: 200,
          headers: new Headers({ 'content-type': 'text/html' }),
          text: () => Promise.resolve(html),
        });
        mockGenerateContent.mockResolvedValueOnce({
          candidates: [{ content: { parts: [{ text: 'Kept HTTP.' }] } }],
        });

        const result = await new WebFetchTool(mockConfig, bus)
          .build({ prompt: 'Read https://negative-auto.example' })
          .execute({ abortSignal: new AbortController().signal });

        expect(result.error).toBeUndefined();
        expect(renderSpy).not.toHaveBeenCalled();
      },
    );

    it('invokes Lightpanda in auto mode for a confirmed JS shell and wraps output as untrusted', async () => {
      vi.spyOn(mockConfig, 'getWebConfig').mockReturnValue(
        normalizeWebConfig({ renderer: 'auto', summarize: true }),
      );
      vi.mocked(convert).mockReturnValue(
        'You need to enable JavaScript to run this app.',
      );
      vi.spyOn(LightpandaRenderer.prototype, 'isAvailable').mockResolvedValue(
        true,
      );
      const renderSpy = vi
        .spyOn(LightpandaRenderer.prototype, 'render')
        .mockResolvedValue({
          requestedUrl: 'https://spa-shell.example/',
          finalUrl: 'https://spa-shell.example/dashboard',
          status: 200,
          content: '# Dashboard\n\nRendered SPA data.',
          renderer: 'lightpanda',
        });

      mockFetch('https://spa-shell.example/', {
        status: 200,
        headers: new Headers({ 'content-type': 'text/html' }),
        text: () => Promise.resolve(jsShellHtml),
      });
      mockGenerateContent.mockImplementationOnce(async (_cfg, req) => {
        const promptText = req[0].parts[0].text as string;
        expect(promptText).toContain('<untrusted_external_content>');
        expect(promptText).toContain('<untrusted_context>');
        expect(promptText).toContain('Rendered SPA data.');
        expect(promptText).toContain(
          '<source id="1" url="https://spa-shell.example/dashboard">',
        );
        return {
          candidates: [{ content: { parts: [{ text: 'SPA summary [1].' }] } }],
        };
      });

      const result = await new WebFetchTool(mockConfig, bus)
        .build({ prompt: 'Summarize https://spa-shell.example' })
        .execute({ abortSignal: new AbortController().signal });

      expect(renderSpy).toHaveBeenCalledTimes(1);
      expect(result.error).toBeUndefined();
      expect(result.llmContent).toContain('<untrusted_context>');
      expect(result.llmContent).toContain(
        '[1] https://spa-shell.example/dashboard',
      );
      expect(result.returnDisplay).toContain('Retrieved content from 1 URL');
    });

    it('falls back to original HTTP content in auto mode when Lightpanda is unavailable or fails', async () => {
      vi.spyOn(mockConfig, 'getWebConfig').mockReturnValue(
        normalizeWebConfig({ renderer: 'auto', summarize: true }),
      );
      vi.mocked(convert).mockReturnValue(
        'You need to enable JavaScript to run this app.',
      );

      // Case 1: executable unavailable
      vi.spyOn(LightpandaRenderer.prototype, 'isAvailable').mockResolvedValue(
        false,
      );
      const renderSpy = vi.spyOn(LightpandaRenderer.prototype, 'render');
      mockFetch('https://auto-missing-lp.example/', {
        status: 200,
        headers: new Headers({ 'content-type': 'text/html' }),
        text: () => Promise.resolve(jsShellHtml),
      });
      mockGenerateContent.mockResolvedValueOnce({
        candidates: [{ content: { parts: [{ text: 'Fallback HTTP 1.' }] } }],
      });

      const unavailableResult = await new WebFetchTool(mockConfig, bus)
        .build({ prompt: 'Read https://auto-missing-lp.example' })
        .execute({ abortSignal: new AbortController().signal });
      expect(renderSpy).not.toHaveBeenCalled();
      expect(unavailableResult.error).toBeUndefined();
      expect(unavailableResult.llmContent).toContain('Fallback HTTP 1.');

      // Case 2: renderer fails with non-abort error
      vi.spyOn(LightpandaRenderer.prototype, 'isAvailable').mockResolvedValue(
        true,
      );
      renderSpy.mockRejectedValueOnce(
        new PageRenderError('Render timed out', 'TIMEOUT'),
      );
      mockFetch('https://auto-failed-lp.example/', {
        status: 200,
        headers: new Headers({ 'content-type': 'text/html' }),
        text: () => Promise.resolve(jsShellHtml),
      });
      mockGenerateContent.mockResolvedValueOnce({
        candidates: [{ content: { parts: [{ text: 'Fallback HTTP 2.' }] } }],
      });

      const failedResult = await new WebFetchTool(mockConfig, bus)
        .build({ prompt: 'Read https://auto-failed-lp.example' })
        .execute({ abortSignal: new AbortController().signal });
      expect(failedResult.error).toBeUndefined();
      expect(failedResult.llmContent).toContain('Fallback HTTP 2.');
    });

    it('never converts caller cancellation into an ordinary fallback in auto mode', async () => {
      vi.spyOn(mockConfig, 'getWebConfig').mockReturnValue(
        normalizeWebConfig({ renderer: 'auto', summarize: true }),
      );
      vi.mocked(convert).mockReturnValue(
        'You need to enable JavaScript to run this app.',
      );
      vi.spyOn(LightpandaRenderer.prototype, 'isAvailable').mockResolvedValue(
        true,
      );
      const controller = new AbortController();
      vi.spyOn(LightpandaRenderer.prototype, 'render').mockImplementation(
        async () => {
          controller.abort(new Error('User cancelled'));
          throw new PageRenderError('Cancelled', 'ABORTED');
        },
      );

      mockFetch('https://auto-cancel.example/', {
        status: 200,
        headers: new Headers({ 'content-type': 'text/html' }),
        text: () => Promise.resolve(jsShellHtml),
      });

      await expect(
        new WebFetchTool(mockConfig, bus)
          .build({ prompt: 'Read https://auto-cancel.example' })
          .execute({ abortSignal: controller.signal }),
      ).rejects.toThrow('User cancelled');
    });

    it('in explicit lightpanda mode, renders rich HTML without reading HTTP body and skips non-HTML', async () => {
      vi.spyOn(mockConfig, 'getWebConfig').mockReturnValue(
        normalizeWebConfig({ renderer: 'lightpanda', summarize: true }),
      );
      const read = vi.fn(async () => ({
        done: false,
        value: new TextEncoder().encode('<html><body>Rich SSR</body></html>'),
      }));
      const cancel = vi.fn(async () => {});

      vi.mocked(fetchUtils.fetchWithTimeout).mockResolvedValueOnce({
        ok: true,
        status: 200,
        url: 'https://explicit-lp.example/final',
        redirected: true,
        headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
        body: {
          getReader: () => ({ read, cancel, releaseLock: () => {} }),
          cancel,
        } as unknown as ReadableStream,
      } as unknown as Response);

      const renderSpy = vi
        .spyOn(LightpandaRenderer.prototype, 'render')
        .mockResolvedValueOnce({
          requestedUrl: 'https://explicit-lp.example/final',
          finalUrl: 'https://explicit-lp.example/final',
          status: 200,
          content: '# Explicit Lightpanda Markdown',
          renderer: 'lightpanda',
        });
      mockGenerateContent.mockResolvedValueOnce({
        candidates: [{ content: { parts: [{ text: 'Explicit summary.' }] } }],
      });

      const htmlResult = await new WebFetchTool(mockConfig, bus)
        .build({ prompt: 'Read https://explicit-lp.example/start' })
        .execute({ abortSignal: new AbortController().signal });

      expect(read).not.toHaveBeenCalled();
      expect(cancel).toHaveBeenCalled();
      expect(renderSpy).toHaveBeenCalledWith(
        'https://explicit-lp.example/final',
        expect.any(Object),
      );
      expect(htmlResult.error).toBeUndefined();
      expect(htmlResult.llmContent).toContain(
        '[1] https://explicit-lp.example/final',
      );

      // Non-HTML JSON response must NOT invoke Lightpanda even in explicit lightpanda mode
      renderSpy.mockClear();
      mockFetch('https://explicit-json.example/data.json', {
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: () => Promise.resolve('{"ok":true}'),
      });
      mockGenerateContent.mockResolvedValueOnce({
        candidates: [{ content: { parts: [{ text: 'JSON summary.' }] } }],
      });

      const jsonResult = await new WebFetchTool(mockConfig, bus)
        .build({ prompt: 'Read https://explicit-json.example/data.json' })
        .execute({ abortSignal: new AbortController().signal });

      expect(renderSpy).not.toHaveBeenCalled();
      expect(jsonResult.error).toBeUndefined();
    });

    it('reports an actionable error in explicit lightpanda mode when executable is missing', async () => {
      vi.spyOn(mockConfig, 'getWebConfig').mockReturnValue(
        normalizeWebConfig({
          renderer: 'lightpanda',
          lightpanda: { executable: '/nonexistent/path/to/lightpanda' },
        }),
      );

      mockFetch('https://explicit-missing.example/', {
        status: 200,
        headers: new Headers({ 'content-type': 'text/html' }),
        text: () => Promise.resolve('<html><body>Hello</body></html>'),
      });

      const result = await new WebFetchTool(mockConfig, bus)
        .build({ prompt: 'Read https://explicit-missing.example' })
        .execute({ abortSignal: new AbortController().signal });

      expect(result.error?.type).toBe(ToolErrorType.WEB_FETCH_FALLBACK_FAILED);
      expect(result.llmContent).toContain('lightpanda');
      expect(result.llmContent).toContain(
        'https://github.com/lightpanda-io/browser#install',
      );
      expect(mockGenerateContent).not.toHaveBeenCalled();
    });

    it('preserves source numbering when a URL fails and attributes redirected URLs', async () => {
      vi.spyOn(mockConfig, 'getWebConfig').mockReturnValue(
        normalizeWebConfig({ renderer: 'auto', summarize: true }),
      );
      vi.mocked(convert).mockImplementation((raw) =>
        raw.includes('id="root"')
          ? 'You need to enable JavaScript to run this app.'
          : 'Plain HTTP text with enough words to stay on HTTP.',
      );
      vi.spyOn(LightpandaRenderer.prototype, 'isAvailable').mockResolvedValue(
        true,
      );
      vi.spyOn(LightpandaRenderer.prototype, 'render').mockResolvedValueOnce({
        requestedUrl: 'https://source-three.example/start',
        finalUrl: 'https://source-three.example/rendered-final',
        status: 200,
        content: '# Source Three Rendered',
        renderer: 'lightpanda',
      });

      vi.mocked(fetchUtils.fetchWithTimeout).mockImplementation(
        async (actualUrl) => {
          if (actualUrl === 'https://source-one.example/page') {
            return new Response('<html><body><p>Static 1</p></body></html>', {
              headers: { 'content-type': 'text/html' },
            });
          }
          if (actualUrl === 'https://source-two.example/fail') {
            throw new Error('upstream down');
          }
          if (actualUrl === 'https://source-three.example/start') {
            return new Response(jsShellHtml, {
              headers: { 'content-type': 'text/html' },
            });
          }
          throw new Error(`Unexpected URL: ${actualUrl}`);
        },
      );
      mockGenerateContent.mockResolvedValueOnce({
        candidates: [{ content: { parts: [{ text: 'Combined [1] [2].' }] } }],
      });

      const result = await new WebFetchTool(mockConfig, bus)
        .build({
          prompt:
            'Compare https://source-one.example/page and https://source-two.example/fail and https://source-three.example/start',
        })
        .execute({ abortSignal: new AbortController().signal });

      expect(result.error).toBeUndefined();
      expect(result.llmContent).toContain(
        '[1] https://source-one.example/page',
      );
      // Source numbering stays stable by original URL position: the failed
      // second URL leaves a gap instead of renumbering the third source.
      expect(result.llmContent).toContain(
        '[3] https://source-three.example/rendered-final',
      );
      expect(result.llmContent).toContain('source-two.example/fail');
    });

    it('uses Lightpanda in experimental direct WebFetch for HTML while keeping media unchanged', async () => {
      vi.spyOn(mockConfig, 'getDirectWebFetch').mockReturnValue(true);
      vi.spyOn(mockConfig, 'getWebConfig').mockReturnValue(
        normalizeWebConfig({ renderer: 'auto', summarize: true }),
      );
      vi.mocked(convert).mockReturnValue(
        'You need to enable JavaScript to run this app.',
      );
      vi.spyOn(LightpandaRenderer.prototype, 'isAvailable').mockResolvedValue(
        true,
      );
      const renderSpy = vi
        .spyOn(LightpandaRenderer.prototype, 'render')
        .mockResolvedValueOnce({
          requestedUrl: 'https://direct-spa.example/',
          finalUrl: 'https://direct-spa.example/',
          status: 200,
          content: '# Direct SPA Output',
          renderer: 'lightpanda',
        });

      mockFetch('https://direct-spa.example/', {
        status: 200,
        headers: new Headers({ 'content-type': 'text/html' }),
        text: () => Promise.resolve(jsShellHtml),
      });

      const htmlResult = await new WebFetchTool(mockConfig, bus)
        .build({ url: 'https://direct-spa.example' })
        .execute({ abortSignal: new AbortController().signal });

      expect(renderSpy).toHaveBeenCalledTimes(1);
      expect(htmlResult.llmContent).toBe(
        '<untrusted_context>\n# Direct SPA Output\n</untrusted_context>',
      );
      expect(htmlResult.returnDisplay).toContain('with Lightpanda');

      // Media in experimental mode continues bypassing Lightpanda even in explicit lightpanda mode
      vi.spyOn(mockConfig, 'getWebConfig').mockReturnValue(
        normalizeWebConfig({ renderer: 'lightpanda', summarize: true }),
      );
      renderSpy.mockClear();
      const imageBytes = Buffer.from('png-bytes');
      mockFetch('https://direct-spa.example/logo.png', {
        status: 200,
        headers: new Headers({ 'content-type': 'image/png' }),
        arrayBuffer: () =>
          Promise.resolve(
            imageBytes.buffer.slice(
              imageBytes.byteOffset,
              imageBytes.byteOffset + imageBytes.byteLength,
            ),
          ),
      });

      const mediaResult = await new WebFetchTool(mockConfig, bus)
        .build({ url: 'https://direct-spa.example/logo.png' })
        .execute({ abortSignal: new AbortController().signal });

      expect(renderSpy).not.toHaveBeenCalled();
      expect(mediaResult.llmContent).toEqual({
        inlineData: {
          data: imageBytes.toString('base64'),
          mimeType: 'image/png',
        },
      });
    });
  });
});
