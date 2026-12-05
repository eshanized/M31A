import { describe, it, expect } from 'vitest';
import { performance } from 'node:perf_hooks';
import { renderWithProviders } from '../../../test-utils/render.js';
import { ThinkingMessage } from './ThinkingMessage.js';
import { ThoughtStreamAccumulator, parseThought } from '@m31a/core';

describe('ThinkingMessage streaming performance regressions', () => {
  it('renders progressive multi-subject thinking streams cleanly in full mode without losing lines', async () => {
    const acc = new ThoughtStreamAccumulator();
    for (let i = 0; i < 60; i++) {
      const raw =
        i % 20 === 0
          ? `**Phase ${Math.floor(i / 20)}** Step ${i}\\nUnicode: 日本語`
          : ` line_${i}\\n`;
      acc.append(parseThought(raw));
    }

    const entries = acc.getEntries();
    expect(entries).toHaveLength(3);

    const start = performance.now();
    const renderResult = await renderWithProviders(
      <>
        {entries.map((thought, idx) => (
          <ThinkingMessage
            key={idx}
            thought={thought}
            terminalWidth={80}
            isFirstThinking={idx === 0}
            compact={false}
          />
        ))}
      </>,
    );
    await renderResult.waitUntilReady();

    // Simulate incremental tail updates while completed entries stay referentially stable.
    for (let u = 0; u < 20; u++) {
      acc.append({ subject: '', description: ` tail_${u}` });
      const updated = acc.getEntries();
      renderResult.rerender(
        <>
          {updated.map((thought, idx) => (
            <ThinkingMessage
              key={idx}
              thought={thought}
              terminalWidth={80}
              isFirstThinking={idx === 0}
              compact={false}
            />
          ))}
        </>,
      );
    }
    await renderResult.waitUntilReady();
    const elapsedMs = performance.now() - start;

    const output = renderResult.lastFrame();
    expect(output).toContain('Phase 0');
    expect(output).toContain('Phase 1');
    expect(output).toContain('Phase 2');
    expect(output).toContain('tail_19');
    expect(output).toContain('日本語');
    expect(elapsedMs).toBeLessThan(5000);

    renderResult.unmount();
  });
});
