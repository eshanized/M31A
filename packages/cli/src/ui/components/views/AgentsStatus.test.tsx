import { describe, it, expect } from 'vitest';
import { renderWithProviders } from '../../../test-utils/render.js';
import { AgentsStatus } from './AgentsStatus.js';
import type { AgentDefinitionJson } from '../../types.js';

describe('<AgentsStatus />', () => {
  it('renders empty state when no agents are available', async () => {
    const renderResult = await renderWithProviders(
      <AgentsStatus agents={[]} terminalWidth={80} />,
      { width: 80 },
    );

    expect(renderResult.lastFrame()).toContain('No agents available.');
    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('renders local and remote agents with descriptions', async () => {
    const agents: AgentDefinitionJson[] = [
      {
        name: 'codebase_investigator',
        displayName: 'Codebase Investigator',
        description: 'Analyzes repository architecture and **dependencies**.',
        kind: 'local',
      },
      {
        name: 'generalist',
        displayName: 'Generalist',
        description: 'Handles broad research and editing tasks.',
        kind: 'local',
      },
      {
        name: 'ci_reviewer',
        displayName: 'CI Reviewer',
        description: 'Reviews remote pull requests and CI status.',
        kind: 'remote',
      },
    ];

    const renderResult = await renderWithProviders(
      <AgentsStatus agents={agents} terminalWidth={80} />,
      { width: 80 },
    );

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('renders local agents only when no remote agents exist at narrow width', async () => {
    const agents: AgentDefinitionJson[] = [
      {
        name: 'browser_agent',
        displayName: 'browser_agent',
        description:
          'Interactive web automation agent for verifying pages and flows in a constrained terminal viewport.',
        kind: 'local',
      },
    ];

    const renderResult = await renderWithProviders(
      <AgentsStatus agents={agents} terminalWidth={48} />,
      { width: 48 },
    );

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });
});
