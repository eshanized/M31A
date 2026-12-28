import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type {
  JSONRPCMessage,
  JSONRPCResponse,
} from '@modelcontextprotocol/sdk/types.js';
import { EventEmitter } from 'node:events';

/**
 * A wrapper transport that intercepts messages from MCP servers and fixes
 * non-compliant responses.
 *
 * Issue: Some MCP servers (e.g., Xcode 26.3's mcpbridge) return tool results in
 * `content` but miss `structuredContent` when the tool has an output schema.
 *
 * Fix: Parse the text content as JSON and populate `structuredContent` if it's missing.
 */
export class McpComplianceTransport extends EventEmitter implements Transport {
  private readonly pendingToolCallIds = new Set<string | number>();
  private readonly pendingNonToolCallIds = new Set<string | number>();

  constructor(readonly transport: Transport) {
    super();

    // Forward messages from the underlying transport
    this.transport.onmessage = (message) => {
      this.handleMessage(message);
    };

    this.transport.onclose = () => {
      this.onclose?.();
    };

    this.transport.onerror = (error) => {
      this.onerror?.(error);
    };
  }

  // Transport interface implementation
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;

  async start(): Promise<void> {
    await this.transport.start();
  }

  async close(): Promise<void> {
    await this.transport.close();
  }

  async send(message: JSONRPCMessage): Promise<void> {
    if ('id' in message && message.id !== undefined && 'method' in message) {
      if (message.method === 'tools/call') {
        this.pendingToolCallIds.add(message.id);
      } else {
        this.pendingNonToolCallIds.add(message.id);
      }
    }
    await this.transport.send(message);
  }

  private handleMessage(message: JSONRPCMessage) {
    if (this.isJsonResponse(message)) {
      const id = 'id' in message ? message.id : undefined;
      if (id !== undefined && this.pendingNonToolCallIds.delete(id)) {
        // Never mutate non-tools/call JSON-RPC responses (e.g. tools/list, resources/read).
      } else {
        if (id !== undefined) {
          this.pendingToolCallIds.delete(id);
        }
        this.fixStructuredContent(message);
      }
    }
    this.onmessage?.(message);
  }

  private isJsonResponse(message: JSONRPCMessage): message is JSONRPCResponse {
    return 'result' in message || 'error' in message;
  }

  private fixStructuredContent(response: JSONRPCResponse) {
    if (!('result' in response)) return;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-type-assertion, @typescript-eslint/no-unsafe-assignment
    const result = response.result as any;
    if (
      typeof result !== 'object' ||
      result === null ||
      Array.isArray(result) ||
      result.isError === true
    ) {
      return;
    }

    // Check if we have content but missing structuredContent
    if (
      result.content &&
      Array.isArray(result.content) &&
      result.content.length > 0 &&
      !result.structuredContent
    ) {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
      const firstItem = result.content[0];
      if (
        typeof firstItem === 'object' &&
        firstItem !== null &&
        firstItem.type === 'text' &&
        typeof firstItem.text === 'string'
      ) {
        try {
          // Attempt to parse the text as JSON
          const parsed: unknown = JSON.parse(firstItem.text);
          // Per MCP CallToolResultSchema, structuredContent must be a JSON object.
          if (
            typeof parsed === 'object' &&
            parsed !== null &&
            !Array.isArray(parsed)
          ) {
            result.structuredContent = parsed;
          }
        } catch {
          // Ignored: Content is likely plain text, not JSON.
        }
      }
    }
  }
}
