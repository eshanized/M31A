import { describe, it, expect } from 'vitest';
import { normalizeToolParams } from './toolParamNormalization.js';
import {
  BaseDeclarativeTool,
  BaseToolInvocation,
  Kind,
  type ToolResult,
} from '../tools/tools.js';
import { createMockMessageBus } from '../test-utils/mock-message-bus.js';

const schema = {
  type: 'object',
  properties: {
    file_path: { type: 'string' },
    start_line: { type: 'number' },
    end_line: { type: 'integer' },
    wait_for_previous: { type: 'boolean' },
    patterns: { type: 'array', items: { type: 'string' } },
  },
  required: ['file_path'],
};

describe('normalizeToolParams', () => {
  it('coerces numeric, boolean and array shapes without changing the advertised schema', () => {
    const result = normalizeToolParams(
      {
        filePath: 'src/a.ts',
        start_line: '12',
        end_line: '20',
        wait_for_previous: 'true',
        patterns: 'src/**/*.ts',
      },
      schema,
    );
    expect(result).toEqual({
      file_path: 'src/a.ts',
      start_line: 12,
      end_line: 20,
      wait_for_previous: true,
      patterns: ['src/**/*.ts'],
    });
    expect(schema.properties.start_line.type).toBe('number');
  });

  it('leaves valid params and unknown fields untouched', () => {
    const params = { file_path: 'a.ts', start_line: 3, extra: 'kept' };
    expect(normalizeToolParams(params, schema)).toEqual(params);
  });

  it('does not guess when a numeric string is not finite', () => {
    expect(normalizeToolParams({ start_line: 'not-a-number' }, schema)).toEqual(
      { start_line: 'not-a-number' },
    );
  });
});

interface Params {
  file_path: string;
  start_line: number;
  patterns: string[];
}

class CapturingInvocation extends BaseToolInvocation<Params, ToolResult> {
  getDescription(): string {
    return 'capture';
  }
  async execute(): Promise<ToolResult> {
    return { llmContent: 'ok', returnDisplay: 'ok' };
  }
}

class CapturingTool extends BaseDeclarativeTool<Params, ToolResult> {
  constructor() {
    super(
      'capture',
      'Capture',
      'capture',
      Kind.Other,
      schema,
      createMockMessageBus(),
    );
  }
  protected createInvocation(
    params: Params,
  ): BaseToolInvocation<Params, ToolResult> {
    return new CapturingInvocation(params, createMockMessageBus());
  }
}

describe('BaseDeclarativeTool.build normalization', () => {
  it('validates and passes normalized params to the invocation', () => {
    const tool = new CapturingTool();
    const invocation = tool.build({
      filePath: 'src/b.ts',
      start_line: '7',
      patterns: 'src/*.ts',
    } as unknown as Params);
    expect(invocation.params).toEqual({
      file_path: 'src/b.ts',
      start_line: 7,
      patterns: ['src/*.ts'],
    });
  });

  it('does not coerce empty or whitespace strings in numeric arrays to 0', () => {
    const schema = {
      type: 'object',
      properties: {
        file_path: { type: 'string' },
        nums: { type: 'array', items: { type: 'integer' } },
      },
    };
    const result = normalizeToolParams(
      { file_path: undefined, filePath: 'src/a.ts', nums: ['', '  ', '42'] },
      schema,
    );
    expect(result).toEqual({
      file_path: 'src/a.ts',
      nums: ['', '  ', 42],
    });
  });
});
