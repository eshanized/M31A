import { describe, it, expect } from 'vitest';
import { PerfTestHarness, type PerfSnapshot } from '@m31a/test-utils';

function snapshot(wallClockMs: number): PerfSnapshot {
  return {
    timestamp: 0,
    label: 'sample',
    wallClockMs,
    cpuUserUs: 0,
    cpuSystemUs: 0,
    cpuTotalUs: 0,
    eventLoopDelayP50Ms: 0,
    eventLoopDelayP95Ms: 0,
    eventLoopDelayMaxMs: 0,
  };
}

describe('PerfTestHarness statistics', () => {
  const harness = new PerfTestHarness({
    baselinesPath: '/tmp/m31a-perf-harness-test-nonexistent.json',
  });
  const internals = harness as unknown as {
    computeDistribution: (s: PerfSnapshot[]) => {
      p50Ms: number;
      p95Ms: number;
    };
    getMedianSnapshot: (s: PerfSnapshot[]) => PerfSnapshot;
    filterOutliers: (
      s: PerfSnapshot[],
      metric: keyof PerfSnapshot,
    ) => PerfSnapshot[];
  };

  it('computes p50 and p95 with linear interpolation rather than index flooring', () => {
    const samples = Array.from({ length: 10 }, (_, i) =>
      snapshot((i + 1) * 10),
    );
    const distribution = internals.computeDistribution(samples);
    expect(distribution.p50Ms).toBe(55);
    expect(distribution.p95Ms).toBeCloseTo(95.5, 10);
  });

  it('reports p95 below the sample maximum for small n where possible', () => {
    const two = [snapshot(10), snapshot(20)];
    const distribution = internals.computeDistribution(two);
    expect(distribution.p50Ms).toBe(15);
    expect(distribution.p95Ms).toBeCloseTo(19.5, 10);
  });

  it('uses the lower middle sample for the median snapshot', () => {
    const median = internals.getMedianSnapshot([
      snapshot(40),
      snapshot(10),
      snapshot(30),
      snapshot(20),
    ]);
    expect(median.wallClockMs).toBe(20);
  });

  it('filters IQR outliers using interpolated quartiles', () => {
    const samples = [10, 20, 30, 40, 50, 60, 70, 80].map(snapshot);
    const kept = internals.filterOutliers(samples, 'wallClockMs');
    expect(kept.map((s) => s.wallClockMs)).toEqual([
      10, 20, 30, 40, 50, 60, 70, 80,
    ]);
    const withOutlier = [...samples, snapshot(1000)];
    const filtered = internals.filterOutliers(withOutlier, 'wallClockMs');
    expect(filtered.some((s) => s.wallClockMs === 1000)).toBe(false);
  });
});
