import { describe, it, expect, vi } from 'vitest';
import { renderWithProviders } from '../../test-utils/render.js';
import { HooksDialog, type HookEntry } from './HooksDialog.js';

function createHook(
  name: string,
  eventName: string,
  enabled: boolean,
  options?: Partial<HookEntry>,
): HookEntry {
  return {
    config: {
      name,
      command: `run-${name}`,
      type: 'command',
      description: `Hook description for ${name}`,
      ...options?.config,
    },
    source: options?.source ?? '/workspace/M31A/.m31a/settings.json',
    eventName,
    enabled,
    ...options,
  };
}

describe('<HooksDialog /> visual snapshots', () => {
  it('matches empty hooks dialog snapshot', async () => {
    const renderResult = await renderWithProviders(
      <HooksDialog hooks={[]} onClose={vi.fn()} />,
      { width: 84 },
    );

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches grouped enabled and disabled hooks snapshot', async () => {
    const hooks = [
      createHook('format-on-write', 'after-tool', true, {
        matcher: 'write_file',
        sequential: true,
        config: {
          name: 'format-on-write',
          type: 'command',
          description: 'Formats modified TypeScript files',
          timeout: 30,
        },
      }),
      createHook('audit-shell', 'before-tool', false),
      createHook('notify-done', 'after-agent', true),
    ];

    const renderResult = await renderWithProviders(
      <HooksDialog hooks={hooks} onClose={vi.fn()} />,
      { width: 84 },
    );

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });
});
