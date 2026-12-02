export interface WebSearchResult {
  title: string;
  url: string;
  publishedDate?: string;
  highlights: string[];
}

/**
 * Provider-neutral contract consumed by WebSearchTool.
 * Adapters own authentication, HTTP details, provider errors, and parsing.
 */
export interface WebSearchProvider {
  search(query: string, signal?: AbortSignal): Promise<WebSearchResult[]>;
}
