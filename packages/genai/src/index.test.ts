import { describe, it, expect } from 'vitest';
import {
  ApiError,
  GenerateContentResponse,
  createPartFromText,
  createUserContent,
} from './index.js';

describe('@m31a/genai', () => {
  it('constructs user content and text parts cleanly', () => {
    expect(createPartFromText('hello')).toEqual({ text: 'hello' });
    expect(createUserContent('hello')).toEqual({
      role: 'user',
      parts: [{ text: 'hello' }],
    });
    expect(createUserContent(['a', { text: 'b' }])).toEqual({
      role: 'user',
      parts: [{ text: 'a' }, { text: 'b' }],
    });
  });

  it('derives text, data, and functionCalls from first candidate parts with overrides', () => {
    const res = new GenerateContentResponse();
    res.candidates = [
      {
        content: {
          role: 'model',
          parts: [
            { text: 'internal', thought: true },
            { text: 'hello ' },
            { text: 'world' },
            { inlineData: { data: 'abc', mimeType: 'text/plain' } },
            { functionCall: { name: 'read_file', args: { path: 'a.txt' } } },
          ],
        },
      },
    ];
    expect(res.text).toBe('hello world');
    expect(res.data).toBe('abc');
    expect(res.functionCalls).toEqual([
      { name: 'read_file', args: { path: 'a.txt' } },
    ]);

    res.text = 'override';
    expect(res.text).toBe('override');
  });

  it('constructs ApiError with message and status', () => {
    const err = new ApiError({ message: 'Rate limited', status: 429 });
    expect(err.name).toBe('ApiError');
    expect(err.message).toBe('Rate limited');
    expect(err.status).toBe(429);

    const strErr = new ApiError('Generic failure');
    expect(strErr.status).toBe(0);
    expect(strErr.message).toBe('Generic failure');
  });
});
