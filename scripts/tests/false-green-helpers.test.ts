import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  TestRig,
  MemoryTestHarness,
  PerfTestHarness,
  checkModelOutputContent,
  type MemoryTestResult,
  type PerfSnapshot,
  type PerfTestResult,
} from '../../packages/test-utils/src/index.js';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function emptyRig(): TestRig {
  const rig = new TestRig();
  rig.testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'false-green-'));
  rig.homeDir = rig.testDir;
  return rig;
}

function runNodeScript(args: string[]): { status: number; output: string } {
  try {
    const output = execFileSync('node', args, {
      cwd: REPO_ROOT,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { status: 0, output };
  } catch (error) {
    const e = error as { status?: number; stdout?: unknown; stderr?: unknown };
    return {
      status: e.status ?? 1,
      output: `${String(e.stdout ?? '')}${String(e.stderr ?? '')}`,
    };
  }
}

describe('missing memory telemetry fails closed (#169)', () => {
  it('readMemoryMetrics throws when no telemetry snapshots exist', () => {
    const rig = emptyRig();
    expect(() => rig.readMemoryMetrics()).toThrow(
      /memory telemetry|No memory telemetry/i,
    );
  });

  it('readMemoryMetrics falls back to a heap-carrying bucket when the last bucket is partial', () => {
    const rig = emptyRig();
    const dp = (memoryType: string, max: number, nanos: number) => ({
      attributes: {
        'session.id': 's',
        component: 'c',
        memory_type: memoryType,
      },
      value: { max },
      startTime: [1700000000, nanos],
    });
    const telemetry = {
      scopeMetrics: [
        {
          metrics: [
            {
              descriptor: { name: 'm31a_cli.memory.usage' },
              dataPoints: [
                dp('heap_used', 1048576, 0),
                dp('rss', 2097152, 1000),
              ],
            },
          ],
        },
      ],
    };
    fs.writeFileSync(
      path.join(rig.testDir!, 'telemetry.log'),
      JSON.stringify(telemetry),
    );

    // The rss-only bucket sorts last; naive 'last' would report heapUsed=0
    // even though the child did report heap usage in the adjacent bucket.
    expect(rig.readMemoryMetrics('last').heapUsed).toBe(1048576);
    expect(rig.readMemoryMetrics('peak').heapUsed).toBe(1048576);
  });

  it('MemoryTestHarness.takeSnapshot propagates missing telemetry', async () => {
    const rig = emptyRig();
    const harness = new MemoryTestHarness({
      baselinesPath: path.join(rig.testDir!, 'baselines.json'),
    });
    await expect(harness.takeSnapshot(rig, 'after')).rejects.toThrow(
      /memory telemetry/i,
    );
  });

  it('assertWithinBaseline rejects a zero heap measurement', () => {
    const rig = emptyRig();
    const harness = new MemoryTestHarness({
      baselinesPath: path.join(rig.testDir!, 'baselines.json'),
    });
    const result: MemoryTestResult = {
      scenarioName: 'idle-session-startup',
      snapshots: [],
      peakHeapUsed: 0,
      peakRss: 0,
      peakExternal: 0,
      finalHeapUsed: 0,
      finalRss: 0,
      finalExternal: 0,
      baseline: {
        heapUsedMB: 69.8,
        heapTotalMB: 92.4,
        rssMB: 217.4,
        externalMB: 93.8,
        timestamp: '2026-01-01T00:00:00.000Z',
      },
      withinTolerance: true,
      deltaPercent: -100,
    };
    expect(() => harness.assertWithinBaseline(result)).toThrow(
      /unavailable|no heap/i,
    );
  });

  it('assertWithinBaseline rejects a missing baseline when required', () => {
    const rig = emptyRig();
    const harness = new MemoryTestHarness({
      baselinesPath: path.join(rig.testDir!, 'baselines.json'),
      requireBaselines: true,
    });
    const result: MemoryTestResult = {
      scenarioName: 'unknown-scenario',
      snapshots: [],
      peakHeapUsed: 1024,
      peakRss: 1024,
      peakExternal: 0,
      finalHeapUsed: 1024 * 1024,
      finalRss: 1024,
      finalExternal: 0,
      baseline: undefined,
      withinTolerance: true,
      deltaPercent: 0,
    };
    expect(() => harness.assertWithinBaseline(result)).toThrow(
      /No baseline found/,
    );
  });

  it('assertMemoryReturnsToBaseline throws when every snapshot is zero', () => {
    const rig = emptyRig();
    const harness = new MemoryTestHarness({
      baselinesPath: path.join(rig.testDir!, 'baselines.json'),
    });
    const zero = {
      timestamp: 0,
      heapUsed: 0,
      heapTotal: 0,
      rss: 0,
      external: 0,
    };
    expect(() =>
      harness.assertMemoryReturnsToBaseline([
        { ...zero, label: 'a' },
        { ...zero, label: 'b' },
        { ...zero, label: 'c' },
      ]),
    ).toThrow(/unavailable/);
  });

  it('updateScenarioBaseline refuses a zero measurement', () => {
    const rig = emptyRig();
    const harness = new MemoryTestHarness({
      baselinesPath: path.join(rig.testDir!, 'baselines.json'),
    });
    const result = {
      scenarioName: 'x',
      snapshots: [],
      finalHeapUsed: 0,
      finalRss: 0,
      finalExternal: 0,
    } as unknown as MemoryTestResult;
    expect(() => harness.updateScenarioBaseline(result)).toThrow(
      /zero heap|unavailable/,
    );
  });
});

describe('model output content assertions fail closed (#169)', () => {
  it('throws when expected content is missing', () => {
    expect(() =>
      checkModelOutputContent('hello world', {
        expectedContent: [/L2: world/],
      }),
    ).toThrow(/did not include expected content/);
  });

  it('throws when forbidden content is present', () => {
    expect(() =>
      checkModelOutputContent('file.ts exists', {
        forbiddenContent: [/file\.ts/],
      }),
    ).toThrow(/forbidden content/);
  });

  it('returns true when expected/forbidden content checks pass', () => {
    expect(
      checkModelOutputContent('L2: world', {
        expectedContent: [/L2: world/],
        forbiddenContent: [/file\.ts/],
      }),
    ).toBe(true);
  });
});

describe('Podman telemetry fallback fails closed (#169)', () => {
  function podmanStdout(attributesJson: string): string {
    return [
      '{',
      '  "body": "Tool call: read_file. something",',
      `  "attributes": { "function_args": "{}", ${attributesJson} }`,
      '}',
    ].join(os.EOL);
  }

  function parsePodman(rig: TestRig, stdout: string) {
    const parser = (
      rig as unknown as {
        _parseToolLogsFromStdout: (
          s: string,
        ) => Array<{ toolRequest: { success: boolean } }>;
      }
    )._parseToolLogsFromStdout.bind(rig);
    return parser(stdout);
  }

  it('missing success attribute is not a successful tool call', () => {
    const logs = parsePodman(emptyRig(), podmanStdout('"x": 1'));
    expect(logs).toHaveLength(1);
    expect(logs[0].toolRequest.success).toBe(false);
  });

  it('explicit success=true is a successful tool call', () => {
    const logs = parsePodman(emptyRig(), podmanStdout('"success": true'));
    expect(logs).toHaveLength(1);
    expect(logs[0].toolRequest.success).toBe(true);
  });

  it('explicit success=false stays false', () => {
    const logs = parsePodman(emptyRig(), podmanStdout('"success": false'));
    expect(logs).toHaveLength(1);
    expect(logs[0].toolRequest.success).toBe(false);
  });
});

describe('perf harness fails closed (#169)', () => {
  function perfHarness(dir: string): PerfTestHarness {
    return new PerfTestHarness({
      baselinesPath: path.join(dir, 'baselines.json'),
      requireBaselines: true,
    });
  }

  function probeSnapshot(): PerfSnapshot {
    return {
      timestamp: 0,
      label: 'probe',
      wallClockMs: 1,
      cpuUserUs: 5,
      cpuSystemUs: 0,
      cpuTotalUs: 5,
      eventLoopDelayP50Ms: 0,
      eventLoopDelayP95Ms: 0,
      eventLoopDelayMaxMs: 0,
    };
  }

  it('applyChildTelemetry rejects zero/missing child CPU', () => {
    const harness = perfHarness(emptyRig().testDir!);
    const snapshot = probeSnapshot();
    expect(() =>
      harness.applyChildTelemetry(snapshot, { cpuTotalUs: 0 }),
    ).toThrow(/Child CPU telemetry/);
    expect(() =>
      harness.applyChildTelemetry(snapshot, { cpuTotalUs: Number.NaN }),
    ).toThrow(/Child CPU telemetry/);
  });

  it('applyChildTelemetry overwrites runner CPU with child CPU', () => {
    const harness = perfHarness(emptyRig().testDir!);
    const snapshot = probeSnapshot();
    harness.applyChildTelemetry(snapshot, {
      cpuTotalUs: 1234,
      memoryRssBytes: 2048,
      memoryHeapUsedBytes: 1024,
    });
    expect(snapshot.cpuTotalUs).toBe(1234);
    expect(snapshot.cpuUserUs).toBe(1234);
    expect(snapshot.memoryRssBytes).toBe(2048);
  });

  it('assertWithinBaseline rejects a zero wall-clock measurement', () => {
    const harness = perfHarness(emptyRig().testDir!);
    const result = {
      scenarioName: 'scrolling',
      median: { wallClockMs: 0, cpuTotalUs: 10 },
      baseline: {
        wallClockMs: 100,
        cpuTotalUs: 100,
        timestamp: '2026-01-01T00:00:00.000Z',
      },
      cpuDeltaPercent: 0,
      distribution: { minMs: 0, p50Ms: 0, p95Ms: 0, maxMs: 0, meanMs: 0 },
      samples: [],
      filteredSamples: [],
    } as unknown as PerfTestResult;
    expect(() => harness.assertWithinBaseline(result)).toThrow(
      /unavailable|wall-clock was 0/,
    );
  });

  it('assertWithinBaseline rejects a missing baseline when required', () => {
    const harness = perfHarness(emptyRig().testDir!);
    const result = {
      scenarioName: 'unknown',
      median: { wallClockMs: 10, cpuTotalUs: 10 },
      baseline: undefined,
      cpuDeltaPercent: 0,
      distribution: { minMs: 0, p50Ms: 0, p95Ms: 0, maxMs: 0, meanMs: 0 },
      samples: [],
      filteredSamples: [],
    } as unknown as PerfTestResult;
    expect(() => harness.assertWithinBaseline(result)).toThrow(
      /No baseline found/,
    );
  });
});

describe('regression scripts fail closed on empty evidence (#169)', () => {
  it('run_regression_check exits non-zero when no trustworthy pattern is selected', () => {
    const { status, output } = runNodeScript([
      'scripts/run_regression_check.js',
      'some-model',
      ' --test-pattern ',
    ]);
    expect(status).not.toBe(0);
    expect(output).toMatch(/No trustworthy tests/);
  });

  it('compare_evals exits non-zero when the PR report is missing or empty', () => {
    const reportPath = path.join(
      REPO_ROOT,
      'tests/evals/logs/pr_final_report.json',
    );
    const backupPath = `${reportPath}.false-green-test-backup`;
    const hadReport = fs.existsSync(reportPath);
    if (hadReport) fs.renameSync(reportPath, backupPath);
    try {
      const missing = runNodeScript(['scripts/compare_evals.js', 'some-model']);
      expect(missing.status).not.toBe(0);
      expect(missing.output).toMatch(/No PR report/);

      fs.mkdirSync(path.dirname(reportPath), { recursive: true });
      fs.writeFileSync(reportPath, JSON.stringify({ results: {} }));
      const empty = runNodeScript(['scripts/compare_evals.js', 'some-model']);
      expect(empty.status).not.toBe(0);
      expect(empty.output).toMatch(/no test results/);
    } finally {
      fs.rmSync(reportPath, { force: true });
      if (hadReport) fs.renameSync(backupPath, reportPath);
    }
  });
});
