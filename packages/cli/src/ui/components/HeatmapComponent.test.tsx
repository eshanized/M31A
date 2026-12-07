import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DailyUsageSummary, HeatmapDataset } from '@m31a/core';
import { renderWithProviders } from '../../test-utils/render.js';
import { theme } from '../semantic-colors.js';
import {
  DEFAULT_HEATMAP_WEEKS,
  HeatmapComponent,
  computeVisibleWeeks,
  createIntensityClassifier,
  getHeatmapLevelColor,
} from './HeatmapComponent.js';

function makeSummary(
  date: string,
  overrides: Partial<DailyUsageSummary> = {},
): DailyUsageSummary {
  return {
    date,
    totalTokens: 1000,
    inputTokens: 600,
    outputTokens: 400,
    cachedTokens: 100,
    turns: 2,
    sessions: 1,
    modelBreakdown: { 'm31a-2.5-pro': 1000 },
    toolCalls: 0,
    successfulToolCalls: 0,
    failedToolCalls: 0,
    cancelledToolCalls: 0,
    fileEdits: 0,
    shellCommands: 0,
    ...overrides,
  };
}

describe('<HeatmapComponent />', () => {
  beforeEach(() => {
    vi.stubEnv('TZ', 'UTC');
    vi.spyOn(Number.prototype, 'toLocaleString').mockImplementation(function (
      this: number,
    ) {
      return new Intl.NumberFormat('en-US').format(this);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  describe('intensity & layout helpers', () => {
    it('classifies daily action counts across quartiles and maps semantic theme colors', () => {
      const emptyClassify = createIntensityClassifier([]);
      expect(emptyClassify(0)).toBe(0);
      expect(emptyClassify(500)).toBe(0);

      const singleClassify = createIntensityClassifier([250]);
      expect(singleClassify(0)).toBe(0);
      expect(singleClassify(250)).toBe(4);

      const quartileClassify = createIntensityClassifier([100, 200, 300, 400]);
      expect(quartileClassify(0)).toBe(0);
      expect(quartileClassify(100)).toBe(1);
      expect(quartileClassify(200)).toBe(2);
      expect(quartileClassify(300)).toBe(3);
      expect(quartileClassify(400)).toBe(4);

      expect(getHeatmapLevelColor(0)).toBe(theme.ui.dark);
      expect(getHeatmapLevelColor(1)).toBe(theme.ui.comment);
      expect(getHeatmapLevelColor(2)).toBe(theme.status.warning);
      expect(getHeatmapLevelColor(3)).toBe(theme.text.accent);
      expect(getHeatmapLevelColor(4)).toBe(theme.status.success);
    });

    it('caps default view at 28 weeks and clamps dynamically on narrow terminals', () => {
      expect(computeVisibleWeeks(120)).toBe(DEFAULT_HEATMAP_WEEKS);
      expect(computeVisibleWeeks(80)).toBe(28);
      expect(computeVisibleWeeks(65)).toBe(28);
      expect(computeVisibleWeeks(50)).toBe(20);
      expect(computeVisibleWeeks(12)).toBe(1);
    });
  });

  it('renders a 28-week engineering activity grid and outcome summary', async () => {
    const dailyUsage = new Map<string, DailyUsageSummary>([
      [
        '2026-06-15',
        makeSummary('2026-06-15', { totalTokens: 500, toolCalls: 1 }),
      ],
      [
        '2026-08-20',
        makeSummary('2026-08-20', { totalTokens: 2500, toolCalls: 2 }),
      ],
      [
        '2026-11-01',
        makeSummary('2026-11-01', { totalTokens: 5000, toolCalls: 3 }),
      ],
      [
        '2026-11-02',
        makeSummary('2026-11-02', { totalTokens: 8500, toolCalls: 4 }),
      ],
      [
        '2026-11-03',
        makeSummary('2026-11-03', { totalTokens: 12500, toolCalls: 5 }),
      ],
    ]);
    const dataset: HeatmapDataset = {
      dailyUsage,
      totalWindowTokens: 29000,
      totalWindowSessions: 4,
      totalWindowTurns: 10,
      totalWindowToolCalls: 15,
      totalWindowSuccessfulToolCalls: 13,
      totalWindowFailedToolCalls: 1,
      totalWindowCancelledToolCalls: 1,
      totalWindowFileEdits: 5,
      totalWindowShellCommands: 2,
    };

    const renderResult = await renderWithProviders(
      <HeatmapComponent
        dataset={dataset}
        today="2026-11-03"
        terminalWidth={80}
      />,
      { width: 80 },
    );
    await renderResult.waitUntilReady();

    const frame = renderResult.lastFrame();
    expect(frame).toContain('Engineering Activity Heatmap');
    expect(frame).toContain('Mon');
    expect(frame).toContain('Wed');
    expect(frame).toContain('Fri');
    expect(frame).toContain('Less ■ ■ ■ ■ ■ More');
    expect(frame).toContain('Summary (last 28 weeks / 196 days)');
    expect(frame).toContain('Actions: 15 actions');
    expect(frame).toContain('Completed: 13 · Failed: 1 · Cancelled: 1');
    expect(frame).toContain('File edits: 5 · Shell commands: 2');
    expect(frame).toContain('Usage: 29,000 tokens · 4 sessions · 10 turns');
    renderResult.unmount();
  });

  it('clamps visible weeks dynamically on narrow terminals (<65 columns) without wrapping', async () => {
    const dataset = {
      dailyUsage: {
        '2026-11-03': makeSummary('2026-11-03', { totalTokens: 1200 }),
      },
      totalWindowTokens: 1200,
      totalWindowToolCalls: 1,
      totalWindowSuccessfulToolCalls: 1,
    };

    const renderResult = await renderWithProviders(
      <HeatmapComponent
        dataset={dataset}
        today="2026-11-03"
        terminalWidth={50}
      />,
      { width: 50 },
    );
    await renderResult.waitUntilReady();

    const frame = renderResult.lastFrame();
    const lines = frame.split('\n');
    for (const line of lines) {
      expect(line.length).toBeLessThanOrEqual(50);
    }
    expect(frame).toContain('Actions: 1 action');
    renderResult.unmount();
  });

  it('renders detailed day breakdown with token split, activity, and per-model usage', async () => {
    const dataset = {
      dailyUsage: {
        '2026-11-02': makeSummary('2026-11-02', { totalTokens: 4000 }),
        '2026-11-03': makeSummary('2026-11-03', {
          totalTokens: 12500,
          inputTokens: 8000,
          outputTokens: 4500,
          cachedTokens: 2000,
          sessions: 2,
          turns: 5,
          modelBreakdown: {
            'm31a-2.5-flash': 3500,
            'm31a-2.5-pro': 9000,
          },
          toolCalls: 7,
          successfulToolCalls: 5,
          failedToolCalls: 1,
          cancelledToolCalls: 1,
          fileEdits: 2,
          shellCommands: 1,
        }),
      },
      totalWindowTokens: 16500,
      totalWindowToolCalls: 7,
      totalWindowSuccessfulToolCalls: 5,
      totalWindowFailedToolCalls: 1,
      totalWindowCancelledToolCalls: 1,
      totalWindowFileEdits: 2,
      totalWindowShellCommands: 1,
    };

    const renderResult = await renderWithProviders(
      <HeatmapComponent
        dataset={dataset}
        today="2026-11-03"
        selectedDate="2026-11-03"
        terminalWidth={80}
      />,
      { width: 80 },
    );
    await renderResult.waitUntilReady();

    const frame = renderResult.lastFrame();
    expect(frame).toContain('Activity for 2026-11-03');
    expect(frame).toContain(
      'Actions: 7 · Completed: 5 · Failed: 1 · Cancelled: 1',
    );
    expect(frame).toContain('File edits: 2 · Shell commands: 1');
    expect(frame).toContain('Total Tokens: 12,500');
    expect(frame).toContain(
      'Token Split: 8,000 input · 4,500 output · 2,000 cached',
    );
    expect(frame).toContain('Activity: 2 sessions · 5 turns');
    expect(frame).toContain('m31a-2.5-pro: 9,000 tokens');
    expect(frame).toContain('m31a-2.5-flash: 3,500 tokens');

    renderResult.unmount();
  });

  it('renders fallback message when selected date has zero recorded token usage', async () => {
    const dataset = {
      dailyUsage: {
        '2026-11-03': makeSummary('2026-11-03', { totalTokens: 1500 }),
      },
      totalWindowTokens: 1500,
      totalWindowToolCalls: 0,
    };

    const renderResult = await renderWithProviders(
      <HeatmapComponent
        dataset={dataset}
        today="2026-11-03"
        selectedDate="2026-11-01"
        terminalWidth={80}
      />,
      { width: 80 },
    );
    await renderResult.waitUntilReady();

    expect(renderResult.lastFrame()).toContain(
      'No usage or completed tool activity recorded for 2026-11-01',
    );
    renderResult.unmount();
  });

  it('safely renders partially deserialized usage summaries missing modelBreakdown or numeric fields', async () => {
    const partialEntry = {
      date: '2026-11-03',
      totalTokens: 500,
    } as unknown as DailyUsageSummary;

    const dataset = {
      dailyUsage: {
        '2026-11-03': partialEntry,
      },
      totalWindowTokens: 500,
      totalWindowToolCalls: 0,
    };

    const renderResult = await renderWithProviders(
      <HeatmapComponent
        dataset={dataset}
        today="2026-11-03"
        selectedDate="2026-11-03"
        terminalWidth={80}
      />,
      { width: 80 },
    );
    await renderResult.waitUntilReady();

    const frame = renderResult.lastFrame();
    expect(frame).toContain('Activity for 2026-11-03');
    expect(frame).toContain('Total Tokens: 500');
    expect(frame).toContain('Token Split: 0 input · 0 output · 0 cached');
    expect(frame).toContain('Activity: 0 sessions · 0 turns');
    expect(frame).not.toContain('Models');
    renderResult.unmount();
  });
});
