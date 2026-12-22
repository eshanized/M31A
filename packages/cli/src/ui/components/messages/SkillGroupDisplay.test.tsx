import { describe, it, expect } from 'vitest';
import { CoreToolCallStatus } from '@m31a/core';
import { renderWithProviders } from '../../../test-utils/render.js';
import type { IndividualToolCallDisplay } from '../../types.js';
import { SkillGroupDisplay } from './SkillGroupDisplay.js';

function makeSkillCall(
  overrides: Partial<IndividualToolCallDisplay>,
): IndividualToolCallDisplay {
  return {
    callId: 'skill-call-1',
    name: 'activate_skill',
    toolName: 'activate_skill',
    description: '"react-patterns": Modern React hooks and composition rules',
    args: { name: 'react-patterns' },
    status: CoreToolCallStatus.Success,
    resultDisplay: 'Skill activated',
    confirmationDetails: undefined,
    ...overrides,
  };
}

describe('<SkillGroupDisplay />', () => {
  it('renders nothing when toolCalls is empty', async () => {
    const { lastFrame, unmount } = await renderWithProviders(
      <SkillGroupDisplay toolCalls={[]} terminalWidth={70} />,
      { width: 70 },
    );

    expect(lastFrame({ allowEmpty: true })).toBe('');
    unmount();
  });

  it('renders loaded skills group', async () => {
    const toolCalls = [
      makeSkillCall({ callId: 's1' }),
      makeSkillCall({
        callId: 's2',
        description: '"docs-writer": Keep docs concise and accurate',
        args: { name: 'docs-writer' },
      }),
    ];

    const renderResult = await renderWithProviders(
      <SkillGroupDisplay toolCalls={toolCalls} terminalWidth={70} isFirst />,
      { width: 70 },
    );

    expect(renderResult.lastFrame()).toContain('Loaded 2 skills');
    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('renders mixed skill activation outcomes (loaded, failed, cancelled)', async () => {
    const toolCalls = [
      makeSkillCall({ callId: 's1', status: CoreToolCallStatus.Success }),
      makeSkillCall({
        callId: 's2',
        args: { name: 'missing-skill' },
        description: '"missing-skill": Unavailable skill',
        status: CoreToolCallStatus.Error,
        resultDisplay: 'SKILL.md not found',
      }),
      makeSkillCall({
        callId: 's3',
        args: { name: 'slow-skill' },
        description: '"slow-skill": Long setup skill',
        status: CoreToolCallStatus.Cancelled,
      }),
    ];

    const renderResult = await renderWithProviders(
      <SkillGroupDisplay toolCalls={toolCalls} terminalWidth={70} isFirst />,
      { width: 70 },
    );

    expect(renderResult.lastFrame()).toContain(
      'Loaded 1 · 1 failed · 1 cancelled',
    );
    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('renders in-progress skill activation states', async () => {
    const toolCalls = [
      makeSkillCall({
        callId: 's1',
        status: CoreToolCallStatus.Executing,
      }),
      makeSkillCall({
        callId: 's2',
        args: { name: 'security-audit' },
        description: '"security-audit": Defensive review checklist',
        status: CoreToolCallStatus.Scheduled,
      }),
    ];

    const renderResult = await renderWithProviders(
      <SkillGroupDisplay toolCalls={toolCalls} terminalWidth={60} isFirst />,
      { width: 60 },
    );

    expect(renderResult.lastFrame()).toContain('Loading 2 skills');
    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });
});
