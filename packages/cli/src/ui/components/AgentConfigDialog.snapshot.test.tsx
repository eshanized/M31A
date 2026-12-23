import { describe, it, expect, vi } from 'vitest';
import { act } from 'react';
import type { AgentDefinition } from '@m31a/core';
import { renderWithProviders } from '../../test-utils/render.js';
import { waitFor } from '../../test-utils/async.js';
import { LoadedSettings } from '../../config/settings.js';
import { AgentConfigDialog } from './AgentConfigDialog.js';

function makeSettings(
  userOverrides = {},
  workspaceOverrides = {},
): LoadedSettings {
  const settings = new LoadedSettings(
    {
      settings: { ui: { customThemes: {} }, mcpServers: {}, agents: {} },
      originalSettings: {
        ui: { customThemes: {} },
        mcpServers: {},
        agents: {},
      },
      path: '/system/settings.json',
    },
    { settings: {}, originalSettings: {}, path: '/system/defaults.json' },
    {
      settings: {
        ui: { customThemes: {} },
        mcpServers: {},
        agents: { overrides: userOverrides },
      },
      originalSettings: {
        ui: { customThemes: {} },
        mcpServers: {},
        agents: { overrides: userOverrides },
      },
      path: '/user/settings.json',
    },
    {
      settings: {
        ui: { customThemes: {} },
        mcpServers: {},
        agents: { overrides: workspaceOverrides },
      },
      originalSettings: {
        ui: { customThemes: {} },
        mcpServers: {},
        agents: { overrides: workspaceOverrides },
      },
      path: '/workspace/settings.json',
    },
    true,
    [],
  );
  settings.setValue = vi.fn();
  return settings;
}

function makeAgent(overrides: Partial<AgentDefinition> = {}): AgentDefinition {
  return {
    name: 'codebase_investigator',
    displayName: 'Codebase Investigator',
    description: 'Investigates repository architecture and dependencies.',
    kind: 'local',
    modelConfig: {
      model: 'inherit',
      generateContentConfig: { temperature: 0.7 },
    },
    runConfig: { maxTimeMinutes: 5, maxTurns: 12 },
    experimental: false,
    ...overrides,
  } as AgentDefinition;
}

describe('<AgentConfigDialog /> visual snapshots', () => {
  it('matches default enabled agent snapshot', async () => {
    const settings = makeSettings();
    const renderResult = await renderWithProviders(
      <AgentConfigDialog
        agentName="codebase_investigator"
        displayName="Codebase Investigator"
        definition={makeAgent()}
        settings={settings}
        onClose={vi.fn()}
        onSave={vi.fn()}
      />,
      { settings, width: 90, uiState: { mainAreaWidth: 90 } },
    );

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches experimental disabled agent with overrides and scope focus', async () => {
    const settings = makeSettings({
      codebase_investigator: {
        enabled: false,
        modelConfig: { model: 'nvidia/nemotron-3-ultra-550b-a55b' },
      },
    });
    const renderResult = await renderWithProviders(
      <AgentConfigDialog
        agentName="codebase_investigator"
        displayName="Codebase Investigator"
        definition={makeAgent({ experimental: true })}
        settings={settings}
        onClose={vi.fn()}
        onSave={vi.fn()}
      />,
      { settings, width: 90, uiState: { mainAreaWidth: 90 } },
    );

    await act(async () => {
      renderResult.stdin.write('\t');
    });
    await waitFor(() => {
      expect(renderResult.lastFrame()).toContain('> Apply To');
    });
    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches constrained terminal height snapshot', async () => {
    const settings = makeSettings();
    const renderResult = await renderWithProviders(
      <AgentConfigDialog
        agentName="codebase_investigator"
        displayName="Codebase Investigator"
        definition={makeAgent()}
        settings={settings}
        onClose={vi.fn()}
        onSave={vi.fn()}
        availableTerminalHeight={18}
      />,
      { settings, width: 80, uiState: { mainAreaWidth: 80 } },
    );

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });
});
