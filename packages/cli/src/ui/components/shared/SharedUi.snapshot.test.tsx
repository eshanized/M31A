import { describe, it, expect, vi } from 'vitest';
import { Box } from 'ink';
import { WarningPriority } from '@m31a/core';
import { renderWithProviders } from '../../../test-utils/render.js';
import { RadioButtonSelect } from './RadioButtonSelect.js';
import { TabHeader } from './TabHeader.js';
import { SectionHeader } from './SectionHeader.js';
import { DialogFooter } from './DialogFooter.js';
import { ScopeSelector } from './ScopeSelector.js';
import { HorizontalLine } from './HorizontalLine.js';
import { ProgressBar } from '../ProgressBar.js';
import { ToastDisplay } from '../ToastDisplay.js';
import { Notifications } from '../Notifications.js';
import { SettingScope } from '../../../config/settings.js';
import { TransientMessageType } from '../../../utils/events.js';

describe('Shared UI components visual SVG snapshots', () => {
  it('matches RadioButtonSelect states snapshot', async () => {
    const renderResult = await renderWithProviders(
      <RadioButtonSelect
        items={[
          { key: 'a', label: 'Option Alpha', value: 'a' },
          {
            key: 'b',
            label: 'Option Beta (disabled)',
            value: 'b',
            disabled: true,
          },
          { key: 'c', label: 'Option Gamma', value: 'c' },
        ]}
        initialIndex={0}
        onSelect={vi.fn()}
        isFocused
      />,
      { width: 64 },
    );

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches TabHeader, SectionHeader, HorizontalLine, and DialogFooter snapshot', async () => {
    const renderResult = await renderWithProviders(
      <Box flexDirection="column" width={70}>
        <TabHeader
          tabs={[
            { key: 'all', header: 'All' },
            { key: 'free', header: 'Free' },
            { key: 'favorites', header: 'Favorites' },
          ]}
          currentIndex={1}
          completedIndices={new Set([0])}
        />
        <HorizontalLine dim />
        <SectionHeader title="Display Settings" />
        <DialogFooter
          primaryAction="Enter to apply"
          navigationActions="Tab to switch focus"
          extraParts={['Ctrl+F to search']}
        />
      </Box>,
      { width: 70 },
    );

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches ScopeSelector snapshot', async () => {
    const renderResult = await renderWithProviders(
      <ScopeSelector
        initialScope={SettingScope.User}
        isFocused
        onSelect={vi.fn()}
        onHighlight={vi.fn()}
      />,
      { width: 64 },
    );

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches ProgressBar thresholds snapshot', async () => {
    const renderResult = await renderWithProviders(
      <Box flexDirection="column" gap={1}>
        <ProgressBar value={35} width={40} />
        <ProgressBar value={85} width={40} />
        <ProgressBar value={100} width={40} />
      </Box>,
      { width: 50 },
    );

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches ToastDisplay and Notifications snapshots', async () => {
    const toastResult = await renderWithProviders(<ToastDisplay />, {
      width: 64,
      uiState: {
        transientMessage: {
          type: TransientMessageType.Warning,
          text: 'Rate limit approaching — retrying soon.',
        },
      },
    });
    await expect(toastResult).toMatchSvgSnapshot();
    toastResult.unmount();

    const notifResult = await renderWithProviders(<Notifications />, {
      width: 76,
      appState: {
        version: '2.6.3',
        startupWarnings: [
          {
            id: 'w1',
            message: 'Legacy setting detected in user settings.json.',
            priority: WarningPriority.High,
          },
        ],
      },
      uiState: {
        initError: 'Missing NVIDIA_API_KEY',
      },
    });
    await expect(notifResult).toMatchSvgSnapshot();
    notifResult.unmount();
  });
});
