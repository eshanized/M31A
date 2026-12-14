import { render } from '../../../test-utils/render.js';
import { describe, it, expect } from 'vitest';
import { SkillsList } from './SkillsList.js';
import { type SkillDefinition } from '@m31a/core';
import { SKILLS_DOCS_URL } from '../../constants.js';

describe('SkillsList Component', () => {
  const mockSkills: SkillDefinition[] = [
    {
      name: 'skill1',
      description: 'description 1',
      disabled: false,
      location: 'loc1',
      body: 'body1',
    },
    {
      name: 'skill2',
      description: 'description 2',
      disabled: true,
      location: 'loc2',
      body: 'body2',
    },
    {
      name: 'skill3',
      description: 'description 3',
      disabled: false,
      location: 'loc3',
      body: 'body3',
    },
  ];

  it('should render enabled and disabled skills separately', async () => {
    const { lastFrame, unmount } = await render(
      <SkillsList skills={mockSkills} showDescriptions={true} />,
    );
    const output = lastFrame();

    expect(output).toContain('Available Agent Skills:');
    expect(output).toContain('skill1');
    expect(output).toContain('description 1');
    expect(output).toContain('skill3');
    expect(output).toContain('description 3');

    expect(output).toContain('Disabled Skills:');
    expect(output).toContain('skill2');
    expect(output).toContain('description 2');

    unmount();
  });

  it('should not render descriptions when showDescriptions is false', async () => {
    const { lastFrame, unmount } = await render(
      <SkillsList skills={mockSkills} showDescriptions={false} />,
    );
    const output = lastFrame();

    expect(output).toContain('skill1');
    expect(output).not.toContain('description 1');
    expect(output).toContain('skill2');
    expect(output).not.toContain('description 2');
    expect(output).toContain('skill3');
    expect(output).not.toContain('description 3');

    unmount();
  });

  it('should render "No skills available" when skills list is empty', async () => {
    const { lastFrame, unmount } = await render(
      <SkillsList skills={[]} showDescriptions={true} />,
    );
    const output = lastFrame();
    expect(output).toContain('No skills available.');
    expect(output).toContain(`Learn how to add skills: ${SKILLS_DOCS_URL}`);
    unmount();
  });

  it('should only render Available Agent Skills section when all skills are enabled', async () => {
    const enabledOnly = mockSkills.filter((s) => !s.disabled);
    const { lastFrame, unmount } = await render(
      <SkillsList skills={enabledOnly} showDescriptions={true} />,
    );
    const output = lastFrame();

    expect(output).toContain('Available Agent Skills:');
    expect(output).not.toContain('Disabled Skills:');

    unmount();
  });

  it('should only render Disabled Skills section when all skills are disabled', async () => {
    const disabledOnly = mockSkills.filter((s) => s.disabled);
    const { lastFrame, unmount } = await render(
      <SkillsList skills={disabledOnly} showDescriptions={true} />,
    );
    const output = lastFrame();

    expect(output).not.toContain('Available Agent Skills:');
    expect(output).toContain('Disabled Skills:');

    unmount();
  });

  it('should render [Built-in] tag for built-in skills', async () => {
    const builtinSkill: SkillDefinition = {
      name: 'builtin-skill',
      description: 'A built-in skill',
      disabled: false,
      location: 'loc',
      body: 'body',
      isBuiltin: true,
    };

    const { lastFrame, unmount } = await render(
      <SkillsList skills={[builtinSkill]} showDescriptions={true} />,
    );
    const output = lastFrame();

    expect(output).toContain('builtin-skill');
    expect(output).toContain('Built-in');

    unmount();
  });

  it('groups mixed enabled skills by origin (#192)', async () => {
    const mixed: SkillDefinition[] = [
      {
        name: 'bundled-skill',
        description: 'bundled',
        disabled: false,
        location: 'loc',
        body: 'body',
        isBuiltin: true,
      },
      {
        name: 'user-skill',
        description: 'user',
        disabled: false,
        location: 'loc',
        body: 'body',
      },
    ];
    const { lastFrame, unmount } = await render(
      <SkillsList skills={mixed} showDescriptions={true} />,
    );
    const output = lastFrame();
    expect(output).toContain('User / Workspace Skills:');
    expect(output).toContain('Built-in Skills:');
    expect(output).toContain('user-skill');
    expect(output).toContain('bundled-skill');
    unmount();
  });

  it('renders the Matches project badge when flagged (#192)', async () => {
    const matched: Array<SkillDefinition & { matchesProject?: boolean }> = [
      {
        name: 'nextjs',
        description: 'Next guidance',
        disabled: false,
        location: 'loc',
        body: 'body',
        isBuiltin: true,
        matchesProject: true,
      },
    ];
    const { lastFrame, unmount } = await render(
      <SkillsList skills={matched} showDescriptions={true} />,
    );
    expect(lastFrame()).toContain('[Matches project]');
    unmount();
  });

  it('groups mixed disabled skills by origin (#192)', async () => {
    const mixed: SkillDefinition[] = [
      {
        name: 'user-off',
        description: 'user',
        disabled: true,
        location: 'loc',
        body: 'body',
      },
      {
        name: 'bundled-off',
        description: 'bundled',
        disabled: true,
        location: 'loc',
        body: 'body',
        isBuiltin: true,
      },
    ];
    const { lastFrame, unmount } = await render(
      <SkillsList skills={mixed} showDescriptions={true} />,
    );
    const output = lastFrame();
    expect(output).toContain('Disabled Skills:');
    expect(output).toContain('User / Workspace Skills:');
    expect(output).toContain('Built-in Skills:');
    expect(output).toContain('bundled-off');
    unmount();
  });
});
