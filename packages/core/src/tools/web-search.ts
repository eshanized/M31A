import type { MessageBus } from '../confirmation-bus/message-bus.js';
import { WEB_SEARCH_TOOL_NAME, WEB_SEARCH_DISPLAY_NAME } from './tool-names.js';
import {
  BaseDeclarativeTool,
  BaseToolInvocation,
  Kind,
  type ToolInvocation,
  type ToolResult,
  type ExecuteOptions,
} from './tools.js';
import { ToolErrorType } from './tool-error.js';
import { getErrorMessage, isAbortError } from '../utils/errors.js';
import { debugLogger } from '../utils/debugLogger.js';
import { WEB_SEARCH_DEFINITION } from './definitions/coreTools.js';
import { resolveToolDeclaration } from './definitions/resolver.js';
import type { AgentLoopContext } from '../config/agent-loop-context.js';
import { wrapUntrusted } from '../utils/textUtils.js';
import { searchWithExa, type ExaSearchResult } from './exa-search.js';

export interface WebSearchToolParams {
  query: string;
}

export interface WebSearchSource {
  web: {
    uri: string;
    title: string;
  };
}

export interface WebSearchToolResult extends ToolResult {
  sources?: WebSearchSource[];
}

class WebSearchToolInvocation extends BaseToolInvocation<
  WebSearchToolParams,
  WebSearchToolResult
> {
  constructor(
    private readonly context: AgentLoopContext,
    params: WebSearchToolParams,
    messageBus: MessageBus,
    _toolName?: string,
    _toolDisplayName?: string,
  ) {
    super(params, messageBus, _toolName, _toolDisplayName);
  }

  override getDescription(): string {
    return 'Searching the web for: "' + this.params.query + '"';
  }

  private formatResult(result: ExaSearchResult, index: number): string {
    const lines = [
      '[' + (index + 1) + '] ' + result.title,
      'URL: ' + result.url,
    ];
    if (result.publishedDate) {
      lines.push('Published: ' + result.publishedDate);
    }
    if (result.highlights.length > 0) {
      lines.push(
        ...result.highlights.map((highlight) => '  ' + highlight),
      );
    }
    return lines.join('\n');
  }

  async execute({
    abortSignal: signal,
  }: ExecuteOptions): Promise<WebSearchToolResult> {
    try {
      const results = await searchWithExa(this.params.query, signal);

      if (results.length === 0) {
        return {
          llmContent:
            'No search results found for query: "' + this.params.query + '"',
          returnDisplay: 'No search results found.',
          sources: [],
        };
      }

      const sources = results.map((result) => ({
        web: { uri: result.url, title: result.title },
      }));
      const formattedResults = results
        .map((result, index) => this.formatResult(result, index))
        .join('\n\n');

      return {
        llmContent:
          'Web search results for "' +
          this.params.query +
          '":\n\n' +
          wrapUntrusted(formattedResults),
        returnDisplay:
          'Found ' +
          results.length +
          ' web search result' +
          (results.length === 1 ? '' : 's') +
          '.',
        sources,
      };
    } catch (error: unknown) {
      if (isAbortError(error) || signal?.aborted) {
        return {
          llmContent: 'Web search was cancelled.',
          returnDisplay: 'Search cancelled.',
        };
      }
      const errorMessage =
        'Error during web search for query "' +
        this.params.query +
        '": ' +
        getErrorMessage(error);
      debugLogger.warn(errorMessage, error);
      return {
        llmContent: 'Error: ' + errorMessage,
        returnDisplay: 'Error performing web search.',
        error: {
          message: errorMessage,
          type: ToolErrorType.WEB_SEARCH_FAILED,
        },
      };
    }
  }
}

export class WebSearchTool extends BaseDeclarativeTool<
  WebSearchToolParams,
  WebSearchToolResult
> {
  static readonly Name = WEB_SEARCH_TOOL_NAME;

  constructor(
    private readonly context: AgentLoopContext,
    messageBus: MessageBus,
  ) {
    super(
      WebSearchTool.Name,
      WEB_SEARCH_DISPLAY_NAME,
      WEB_SEARCH_DEFINITION.base.description!,
      Kind.Search,
      WEB_SEARCH_DEFINITION.base.parametersJsonSchema,
      messageBus,
      true,
      false,
    );
  }

  protected override validateToolParamValues(
    params: WebSearchToolParams,
  ): string | null {
    if (!params.query || params.query.trim() === '') {
      return "The 'query' parameter cannot be empty.";
    }
    if (params.query.length > 2000) {
      return "The 'query' parameter cannot exceed 2000 characters.";
    }
    return null;
  }

  protected createInvocation(
    params: WebSearchToolParams,
    messageBus: MessageBus,
    _toolName?: string,
    _toolDisplayName?: string,
  ): ToolInvocation<WebSearchToolParams, WebSearchToolResult> {
    return new WebSearchToolInvocation(
      this.context,
      params,
      messageBus ?? this.messageBus,
      _toolName,
      _toolDisplayName,
    );
  }

  override getSchema(modelId?: string) {
    return resolveToolDeclaration(WEB_SEARCH_DEFINITION, modelId);
  }
}
