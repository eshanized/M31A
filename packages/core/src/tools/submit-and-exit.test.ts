import { describe, it, expect } from 'vitest';
import {
  SUBMIT_AND_EXIT_TOOL_NAME,
  SubmitAndExitTool,
} from './submit-and-exit.js';
import { createMockMessageBus } from '../test-utils/mock-message-bus.js';

describe('SubmitAndExitTool', () => {
  const tool = new SubmitAndExitTool(createMockMessageBus());

  it('exposes the canonical completion tool name and completes-run marker', () => {
    expect(SubmitAndExitTool.Name).toBe(SUBMIT_AND_EXIT_TOOL_NAME);
    expect(SubmitAndExitTool.completesRun).toBe(true);
  });

  it('returns a self-contained final answer', async () => {
    const invocation = tool.build({ final_answer: 'Implemented and tested.' });
    const result = await invocation.execute({
      abortSignal: new AbortController().signal,
    });
    expect(result.error).toBeUndefined();
    expect(result.llmContent).toContain('Implemented and tested.');
  });

  it('reports verification when the model marks the outcome verified', async () => {
    const invocation = tool.build({
      final_answer: 'All tests pass.',
      verified: true,
    });
    const result = await invocation.execute({
      abortSignal: new AbortController().signal,
    });
    expect(result.llmContent).toContain('marked verified');
  });

  it('rejects an empty final answer', () => {
    expect(() => tool.build({ final_answer: '   ' })).toThrow(
      /final_answer must not be empty/,
    );
  });
});
