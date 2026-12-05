import { describe, it, expect } from 'vitest';
import { performance } from 'node:perf_hooks';
import {
  IncrementalThoughtParser,
  ThoughtStreamAccumulator,
  allocateThoughtTokenCounts,
  appendThoughtSummary,
  parseThought,
  type ThoughtSummary,
} from './thoughtUtils.js';

describe('thoughtUtils performance regressions', () => {
  it('handles split **Subject** delimiters, escaped newlines, and Unicode incrementally', () => {
    const parser = new IncrementalThoughtParser();
    const acc = new ThoughtStreamAccumulator();

    const chunks = [
      '*',
      '*Anal',
      'yzing 日本語**',
      'First line\\n',
      'Second line with trailing*',
      '*Next Subject**',
      'Continuing ',
      'with 🚀',
    ];

    for (const chunk of chunks) {
      for (const parsed of parser.push(chunk)) {
        acc.append(parsed);
      }
    }
    const flushed = parser.flush();
    if (flushed) {
      acc.append(flushed);
    }

    const entries = acc.getEntries();
    expect(entries.length).toBeGreaterThanOrEqual(2);
    expect(entries[0]?.subject).toBe('Analyzing 日本語');
    expect(entries[0]?.description).toContain('First line\\n Second line');
    expect(entries[1]?.subject).toBe('Next Subject');
    expect(entries[1]?.description).toBe('Continuing with 🚀');
  });

  it('matches reference appendThoughtSummary/allocateThoughtTokenCounts and preserves completed entry references', () => {
    const acc = new ThoughtStreamAccumulator();
    let reference: ThoughtSummary[] = [];

    for (let i = 0; i < 60; i++) {
      const subject = i % 15 === 0 ? `Phase ${Math.floor(i / 15)}` : '';
      const raw = subject
        ? `**${subject}** step ${i} 日本語 detail`
        : `detail chunk ${i}, `;
      const parsed = parseThought(raw);
      acc.append(parsed);
      reference = appendThoughtSummary(reference, parsed);
    }

    const entries = acc.getEntries();
    expect(entries).toEqual(reference);
    expect(acc.getTokenCounts()).toEqual(allocateThoughtTokenCounts(reference));

    const firstPhaseRef = entries[0];
    // Appending a new subject must not mutate or reallocate earlier entries.
    acc.append({ subject: 'Final Phase', description: 'wrap up' });
    const updatedEntries = acc.getEntries();
    expect(updatedEntries[0]).toBe(firstPhaseRef);
  });

  it('scales linearly for 2,000 streamed chunks across multiple subjects', () => {
    const acc = new ThoughtStreamAccumulator();
    const start = performance.now();

    for (let i = 0; i < 2000; i++) {
      const parsed =
        i % 200 === 0
          ? parseThought(`**Subject ${Math.floor(i / 200)}** start ${i}`)
          : { subject: '', description: `token_${i} ` };
      acc.append(parsed);
      if (i % 10 === 0) {
        // Simulates UI polling entries & counts during streaming.
        acc.getLatestEntry();
        acc.getTokenCounts();
      }
    }

    const elapsedMs = performance.now() - start;
    const entries = acc.getEntries();
    expect(entries).toHaveLength(10);
    expect(acc.getTokenCounts().reduce((a, b) => a + b, 0)).toBeGreaterThan(
      3000,
    );
    // Previously O(N^2) took >1500ms; incremental O(N) completes in a few milliseconds.
    expect(elapsedMs).toBeLessThan(250);
  });
});
