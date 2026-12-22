import { describe, it, expect } from 'vitest';
import type { SkillDefinition } from '@m31a/core';
import { renderWithProviders } from '../../../test-utils/render.js';
import { SkillsList } from './SkillsList.js';

describe('<SkillsList /> visual snapshots', () => {
  it('matches empty skills list snapshot', async () => {
    const renderResult = await renderWithProviders(
      <SkillsList skills={[]} showDescriptions />,
      { width: 84 },
    );

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches mixed enabled, built-in, project-matched, and disabled skills snapshot', async () => {
    const skills: Array<SkillDefinition & { matchesProject?: boolean }> = [
      {
        name: 'react-patterns',
        description: 'Modern React hooks, reducers, and Ink layout guidelines',
        disabled: false,
        location: '/workspace/M31A/.agents/skills/react-patterns/SKILL.md',
        body: '',
      },
      {
        name: 'nextjs',
        description: 'Next.js App Router and server component guidance',
        disabled: false,
        location: 'builtin:nextjs',
        body: '',
        isBuiltin: true,
        matchesProject: true,
      },
      {
        name: 'legacy-deploy',
        description: 'Deprecated deployment helper',
        disabled: true,
        location: '/workspace/.agents/skills/legacy-deploy/SKILL.md',
        body: '',
      },
    ];

    const renderResult = await renderWithProviders(
      <SkillsList skills={skills} showDescriptions />,
      { width: 84 },
    );

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });
});
