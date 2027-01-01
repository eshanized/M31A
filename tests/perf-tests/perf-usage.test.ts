import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { TestRig, PerfTestHarness, type PerfSnapshot } from '@m31a/test-utils';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  existsSync,
  readFileSync,
  mkdirSync,
  copyFileSync,
  writeFileSync,
} from 'node:fs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BASELINES_PATH = join(__dirname, 'baselines.json');
const UPDATE_BASELINES = process.env['UPDATE_PERF_BASELINES'] === 'true';
const TOLERANCE_PERCENT = 15;

// Use fewer samples locally for faster iteration, more in CI
const SAMPLE_COUNT = process.env['CI'] ? 5 : 3;
const WARMUP_COUNT = 1;

type CliTelemetryMetric = NonNullable<ReturnType<TestRig['readMetric']>>;

function requireCliMetric(rig: TestRig, name: string): CliTelemetryMetric {
  const metric = rig.readMetric(name);
  if (!metric || metric.dataPoints.length === 0) {
    throw new Error(
      `Required CLI telemetry metric "${name}" was not emitted; the performance measurement is unavailable.`,
    );
  }
  return metric;
}

function requireMetricSum(metric: CliTelemetryMetric, name: string): number {
  const total = metric.dataPoints.reduce(
    (sum, point) =>
      sum + (typeof point.value?.sum === 'number' ? point.value.sum : 0),
    0,
  );
  if (!Number.isFinite(total) || total <= 0) {
    throw new Error(
      `CLI telemetry metric "${name}" did not contain a positive measurement.`,
    );
  }
  return total;
}

function requirePercentileSum(
  metric: CliTelemetryMetric,
  name: string,
  percentile: string,
): number {
  const point = metric.dataPoints.find(
    (candidate) => candidate.attributes?.['percentile'] === percentile,
  );
  const value = point?.value?.sum;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(
      `CLI telemetry metric "${name}" is missing a positive "${percentile}" measurement.`,
    );
  }
  return value;
}

function requirePercentileMin(
  metric: CliTelemetryMetric,
  name: string,
  percentile: string,
): number {
  const point = metric.dataPoints.find(
    (candidate) => candidate.attributes?.['percentile'] === percentile,
  );
  const value = point?.value?.min;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(
      `CLI telemetry metric "${name}" is missing a positive "${percentile}" measurement.`,
    );
  }
  return value;
}

/**
 * Replace a snapshot's runner-process CPU/memory (from harness.measure*)
 * with telemetry the M31A child process emitted about itself. Throws when
 * the child emitted no usable telemetry, so a broken monitoring path fails
 * the scenario instead of comparing runner numbers (or zeroes) to a
 * baseline. Wall-clock timing from the harness is kept: it brackets the
 * child run.
 */
async function withChildTelemetry(
  harness: PerfTestHarness,
  rig: TestRig,
  snapshot: PerfSnapshot,
): Promise<PerfSnapshot> {
  await rig.waitForTelemetryReady();
  const cpuMetric = requireCliMetric(rig, 'cpu.usage');
  const cpuTotalUs = requireMetricSum(cpuMetric, 'cpu.usage');
  // Per-field peaks across all child memory snapshots: individual
  // telemetry buckets can be partial, so no single bucket is guaranteed
  // to carry every memory type. Throws via the empty check below when
  // the child emitted no memory telemetry at all.
  const snapshots = rig.readAllMemorySnapshots();
  const peak = (pick: (s: (typeof snapshots)[number]) => number): number =>
    snapshots.reduce((max, s) => Math.max(max, pick(s)), 0);
  const heapUsed = peak((s) => s.heapUsed);
  if (snapshots.length === 0 || heapUsed <= 0) {
    throw new Error(
      'CLI memory telemetry reported no heap usage; the performance ' +
        'measurement is unavailable.',
    );
  }
  return harness.applyChildTelemetry(snapshot, {
    cpuTotalUs,
    memoryRssBytes: peak((s) => s.rss),
    memoryHeapUsedBytes: heapUsed,
    memoryExternalBytes: peak((s) => s.external),
  });
}

const CHILD_TELEMETRY_ENV = {
  M31A_TELEMETRY_ENABLED: 'true',
  M31A_MEMORY_MONITOR_INTERVAL: '100',
};

describe('CPU Performance Tests', () => {
  let harness: PerfTestHarness;

  beforeAll(() => {
    harness = new PerfTestHarness({
      baselinesPath: BASELINES_PATH,
      defaultTolerancePercent: TOLERANCE_PERCENT,
      sampleCount: SAMPLE_COUNT,
      warmupCount: WARMUP_COUNT,
      // Every scenario below has a committed baseline; a missing baseline
      // must fail instead of passing with a warning.
      requireBaselines: true,
    });
  });

  afterAll(async () => {
    // Generate the summary report after all tests
    await harness.generateReport();
  }, 30000);

  it('cold-startup-time: startup completes within baseline', async () => {
    const result = await harness.runScenario('cold-startup-time', async () => {
      const rig = new TestRig();
      try {
        rig.setup('perf-cold-startup', {
          fakeResponsesPath: join(__dirname, 'perf.cold-startup.responses'),
        });

        const snapshot = await harness.measure('cold-startup', async () => {
          await rig.run({
            args: ['hello'],
            timeout: 120000,
            env: {
              NVIDIA_API_KEY: 'fake-perf-test-key',
              ...CHILD_TELEMETRY_ENV,
            },
          });
        });
        return await withChildTelemetry(harness, rig, snapshot);
      } finally {
        await rig.cleanup();
      }
    });

    if (UPDATE_BASELINES) {
      harness.updateScenarioBaseline(result);
    } else {
      harness.assertWithinBaseline(result);
    }
  });

  it('idle-cpu-usage: CPU stays low when idle', async () => {
    const IDLE_OBSERVATION_MS = 5000;

    const result = await harness.runScenario('idle-cpu-usage', async () => {
      const rig = new TestRig();
      try {
        rig.setup('perf-idle-cpu', {
          fakeResponsesPath: join(__dirname, 'perf.idle-cpu.responses'),
        });

        // Keep the actual CLI process alive while it is idle. Measuring the
        // Vitest process here would only measure the test runner, not M31A.
        const run = await rig.runInteractive({
          env: {
            NVIDIA_API_KEY: 'fake-perf-test-key',
            M31A_TELEMETRY_ENABLED: 'true',
            M31A_MEMORY_MONITOR_INTERVAL: '500',
          },
        });
        await run.expectText('Type your message');

        const { setTimeout: sleep } = await import('node:timers/promises');
        const startedAt = performance.now();
        await sleep(IDLE_OBSERVATION_MS);
        const wallClockMs = performance.now() - startedAt;

        // Stop the child so its final telemetry snapshot is flushed.
        await run.kill();
        await rig.waitForTelemetryReady();
        const cpuMetric = requireCliMetric(rig, 'cpu.usage');
        const cpuTotalUs = requireMetricSum(cpuMetric, 'cpu.usage');

        return {
          timestamp: Date.now(),
          label: 'idle-cpu',
          wallClockMs,
          cpuUserUs: cpuTotalUs,
          cpuSystemUs: 0,
          cpuTotalUs,
          eventLoopDelayP50Ms: 0,
          eventLoopDelayP95Ms: 0,
          eventLoopDelayMaxMs: 0,
        };
      } finally {
        await rig.cleanup();
      }
    });

    if (UPDATE_BASELINES) {
      harness.updateScenarioBaseline(result);
    } else {
      harness.assertWithinBaseline(result);
    }
  });

  it('asian-language-conv: verify perf is acceptable ', async () => {
    const result = await harness.runScenario(
      'asian-language-conv',
      async () => {
        const rig = new TestRig();
        try {
          rig.setup('perf-asian-language', {
            fakeResponsesPath: join(__dirname, 'perf.asian-language.responses'),
          });

          const snapshot = await harness.measure('asian-language', async () => {
            await rig.run({
              args: ['嗨'],
              timeout: 120000,
              env: {
                NVIDIA_API_KEY: 'fake-perf-test-key',
                ...CHILD_TELEMETRY_ENV,
              },
            });
          });
          return await withChildTelemetry(harness, rig, snapshot);
        } finally {
          await rig.cleanup();
        }
      },
    );

    if (UPDATE_BASELINES) {
      harness.updateScenarioBaseline(result);
    } else {
      harness.assertWithinBaseline(result);
    }
  });

  it('skill-loading-time: startup with many skills within baseline', async () => {
    const SKILL_COUNT = 20;

    const result = await harness.runScenario('skill-loading-time', async () => {
      const rig = new TestRig();
      try {
        rig.setup('perf-skill-loading', {
          fakeResponsesPath: join(__dirname, 'perf.skill-loading.responses'),
        });

        // Create many skill directories with SKILL.md files
        for (let i = 0; i < SKILL_COUNT; i++) {
          const skillDir = `.m31a/skills/perf-skill-${i}`;
          rig.mkdir(skillDir);
          rig.createFile(
            `${skillDir}/SKILL.md`,
            [
              '---',
              `name: perf-skill-${i}`,
              `description: Performance test skill number ${i}`,
              `activation: manual`,
              '---',
              '',
              `# Performance Test Skill ${i}`,
              '',
              `This is a test skill for measuring skill loading performance.`,
              `It contains some content to simulate real-world skill files.`,
              '',
              `## Usage`,
              '',
              `Use this skill by activating it with @perf-skill-${i}.`,
            ].join('\n'),
          );
        }

        const snapshot = await harness.measure('skill-loading', async () => {
          await rig.run({
            args: ['hello'],
            timeout: 120000,
            env: {
              NVIDIA_API_KEY: 'fake-perf-test-key',
              ...CHILD_TELEMETRY_ENV,
            },
          });
        });
        return await withChildTelemetry(harness, rig, snapshot);
      } finally {
        await rig.cleanup();
      }
    });

    if (UPDATE_BASELINES) {
      harness.updateScenarioBaseline(result);
    } else {
      harness.assertWithinBaseline(result);
    }
  });

  it('high-volume-shell-output: handles large output efficiently', async () => {
    const result = await harness.runScenario(
      'high-volume-shell-output',
      async () => {
        const rig = new TestRig();
        try {
          rig.setup('perf-high-volume-output', {
            fakeResponsesPath: join(__dirname, 'perf.high-volume.responses'),
          });

          const snapshot = await harness.measureWithEventLoop(
            'high-volume-output',
            async () => {
              await rig.run({
                args: ['Generate 1M lines of output'],
                timeout: 120000,
                env: {
                  NVIDIA_API_KEY: 'fake-perf-test-key',
                  M31A_TELEMETRY_ENABLED: 'true',
                  M31A_MEMORY_MONITOR_INTERVAL: '500',
                  M31A_EVENT_LOOP_MONITOR_ENABLED: 'true',
                  DEBUG: 'true',
                },
              });
            },
          );

          // Query CLI's own performance metrics from telemetry logs
          await rig.waitForTelemetryReady();

          // Debug: Read and log the telemetry file content
          try {
            const logFilePath = join(rig.homeDir!, 'telemetry.log');
            if (existsSync(logFilePath)) {
              const content = readFileSync(logFilePath, 'utf-8');
              console.log(`  Telemetry Log Content:\n`, content);
            } else {
              console.log(`  Telemetry log file not found at: ${logFilePath}`);
            }
          } catch (e) {
            console.error(`  Failed to read telemetry log:`, e);
          }

          const memoryMetric = rig.readMetric('memory.usage');
          const cpuMetric = rig.readMetric('cpu.usage');
          const toolLatencyMetric = rig.readMetric('tool.call.latency');
          const eventLoopMetric = requireCliMetric(rig, 'event_loop.delay');

          if (memoryMetric) {
            console.log(
              `  CLI Memory Metric found:`,
              JSON.stringify(memoryMetric),
            );
          }
          if (cpuMetric) {
            console.log(`  CLI CPU Metric found:`, JSON.stringify(cpuMetric));
          }
          if (toolLatencyMetric) {
            console.log(
              `  CLI Tool Latency Metric found:`,
              JSON.stringify(toolLatencyMetric),
            );
          }
          const logs = rig.readTelemetryLogs();
          console.log(`  Total telemetry log entries: ${logs.length}`);
          for (const logData of logs) {
            if (logData.scopeMetrics) {
              for (const scopeMetric of logData.scopeMetrics) {
                for (const metric of scopeMetric.metrics) {
                  if (metric.descriptor.name.includes('event_loop')) {
                    console.log(
                      `  Found event_loop metric in log:`,
                      metric.descriptor.name,
                    );
                  }
                }
              }
            }
          }

          if (eventLoopMetric) {
            console.log(
              `  CLI Event Loop Metric found:`,
              JSON.stringify(eventLoopMetric),
            );

            const findValue = (percentile: string) =>
              requirePercentileMin(
                eventLoopMetric,
                'event_loop.delay',
                percentile,
              );

            snapshot.childEventLoopDelayP50Ms = findValue('p50');
            snapshot.childEventLoopDelayP95Ms = findValue('p95');
            snapshot.childEventLoopDelayMaxMs = findValue('max');
          }

          return await withChildTelemetry(harness, rig, snapshot);
        } finally {
          await rig.cleanup();
        }
      },
    );

    if (UPDATE_BASELINES) {
      harness.updateScenarioBaseline(result);
    } else {
      harness.assertWithinBaseline(result);
    }
  });

  describe('long-conversation', () => {
    let rig: TestRig;
    const identifier = 'perf-long-conversation';
    const SESSION_ID =
      'anonymous_unique_id_577296e0eee5afecdcec05d11838e0cd1a851cd97a28119a4a876b11';
    const LARGE_CHAT_SOURCE = join(
      __dirname,
      '..',
      'memory-tests',
      'large-chat-session.json',
    );

    beforeAll(async () => {
      if (!existsSync(LARGE_CHAT_SOURCE)) {
        throw new Error(
          `Performance test fixture missing: ${LARGE_CHAT_SOURCE}.`,
        );
      }

      rig = new TestRig();
      rig.setup(identifier, {
        fakeResponsesPath: join(__dirname, 'perf.long-chat.responses'),
      });

      const m31aDir = join(rig.homeDir!, '.m31a');
      const projectTempDir = join(m31aDir, 'tmp', identifier);
      const targetChatsDir = join(projectTempDir, 'chats');

      mkdirSync(targetChatsDir, { recursive: true });
      writeFileSync(
        join(m31aDir, 'projects.json'),
        JSON.stringify({
          projects: { [rig.testDir!]: identifier },
        }),
      );
      writeFileSync(join(projectTempDir, '.project_root'), rig.testDir!);
      copyFileSync(
        LARGE_CHAT_SOURCE,
        join(targetChatsDir, `session-${SESSION_ID}.json`),
      );
    });

    afterAll(async () => {
      await rig.cleanup();
    });

    it('session-load: resume a 60MB chat history', async () => {
      const result = await harness.runScenario(
        'long-conversation-resume',
        async () => {
          const snapshot = await harness.measureWithEventLoop(
            'resume',
            async () => {
              const run = await rig.runInteractive({
                args: ['--resume', 'latest'],
                env: {
                  NVIDIA_API_KEY: 'fake-perf-test-key',
                  M31A_TELEMETRY_ENABLED: 'true',
                  M31A_MEMORY_MONITOR_INTERVAL: '500',
                  M31A_EVENT_LOOP_MONITOR_ENABLED: 'true',
                  DEBUG: 'true',
                },
              });
              await rig.waitForTelemetryReady();
              await run.kill();
            },
          );
          return await withChildTelemetry(harness, rig, snapshot);
        },
      );

      if (UPDATE_BASELINES) {
        harness.updateScenarioBaseline(result);
      } else {
        harness.assertWithinBaseline(result);
      }
    });

    it('typing: latency when typing into a large session', async () => {
      const result = await harness.runScenario(
        'long-conversation-typing',
        async () => {
          const run = await rig.runInteractive({
            args: ['--resume', 'latest'],
            env: {
              NVIDIA_API_KEY: 'fake-perf-test-key',
              M31A_TELEMETRY_ENABLED: 'true',
              M31A_MEMORY_MONITOR_INTERVAL: '500',
              M31A_EVENT_LOOP_MONITOR_ENABLED: 'true',
              DEBUG: 'true',
            },
          });

          const snapshot = await harness.measureWithEventLoop(
            'typing',
            async () => {
              // On average, the expected latency per key is under 30ms.
              for (const char of 'Hello') {
                await run.type(char);
              }
            },
          );

          await rig.waitForTelemetryReady();
          await run.kill();
          return await withChildTelemetry(harness, rig, snapshot);
        },
      );

      if (UPDATE_BASELINES) {
        harness.updateScenarioBaseline(result);
      } else {
        harness.assertWithinBaseline(result);
      }
    });

    it('execution: response latency for a simple shell command', async () => {
      const result = await harness.runScenario(
        'long-conversation-execution',
        async () => {
          const run = await rig.runInteractive({
            args: ['--resume', 'latest'],
            env: {
              NVIDIA_API_KEY: 'fake-perf-test-key',
              M31A_TELEMETRY_ENABLED: 'true',
              M31A_MEMORY_MONITOR_INTERVAL: '500',
              M31A_EVENT_LOOP_MONITOR_ENABLED: 'true',
              DEBUG: 'true',
            },
          });

          await run.expectText('Type your message');

          const snapshot = await harness.measureWithEventLoop(
            'execution',
            async () => {
              await run.sendKeys('!echo hi\r');
              await run.expectText('hi');
            },
          );

          await rig.waitForTelemetryReady();
          await run.kill();
          return await withChildTelemetry(harness, rig, snapshot);
        },
      );

      if (UPDATE_BASELINES) {
        harness.updateScenarioBaseline(result);
      } else {
        harness.assertWithinBaseline(result);
      }
    });

    it('terminal-scrolling: latency when scrolling a large terminal buffer', async () => {
      const result = await harness.runScenario(
        'long-conversation-terminal-scrolling',
        async () => {
          // Enable terminalBuffer to intentionally test CLI scrolling logic
          const settingsPath = join(rig.homeDir!, '.m31a', 'settings.json');
          writeFileSync(
            settingsPath,
            JSON.stringify({
              security: { folderTrust: { enabled: false } },
              ui: { terminalBuffer: true },
            }),
          );

          const run = await rig.runInteractive({
            args: ['--resume', 'latest'],
            env: {
              NVIDIA_API_KEY: 'fake-perf-test-key',
              M31A_TELEMETRY_ENABLED: 'true',
              M31A_MEMORY_MONITOR_INTERVAL: '500',
              M31A_EVENT_LOOP_MONITOR_ENABLED: 'true',
              DEBUG: 'true',
            },
          });

          await run.expectText('Type your message');

          for (let i = 0; i < 5; i++) {
            await run.sendKeys('\u001b[5~'); // PageUp
          }

          // Scroll to the very top
          await run.sendKeys('\u001b[H'); // Home
          // Verify top line of chat header is visible.
          await run.expectText('\uEB08 M31A');

          for (let i = 0; i < 5; i++) {
            await run.sendKeys('\u001b[6~'); // PageDown
          }

          await rig.waitForTelemetryReady();
          await run.kill();

          const eventLoopMetric = requireCliMetric(rig, 'event_loop.delay');
          const cpuMetric = requireCliMetric(rig, 'cpu.usage');

          const p50Ms = requirePercentileSum(
            eventLoopMetric,
            'event_loop.delay',
            'p50',
          );
          const p95Ms = requirePercentileSum(
            eventLoopMetric,
            'event_loop.delay',
            'p95',
          );
          const maxMs = requirePercentileSum(
            eventLoopMetric,
            'event_loop.delay',
            'max',
          );
          const cpuTotalUs = requireMetricSum(cpuMetric, 'cpu.usage');
          const cpuUserUs = cpuTotalUs;
          const cpuSystemUs = 0;

          const snapshot: PerfSnapshot = {
            timestamp: Date.now(),
            label: 'scrolling',
            wallClockMs: Math.round(p50Ms * 10) / 10,
            cpuTotalUs,
            cpuUserUs,
            cpuSystemUs,
            eventLoopDelayP50Ms: p50Ms,
            eventLoopDelayP95Ms: p95Ms,
            eventLoopDelayMaxMs: maxMs,
          };

          return snapshot;
        },
      );

      if (UPDATE_BASELINES) {
        harness.updateScenarioBaseline(result);
      } else {
        harness.assertWithinBaseline(result);
      }
    });

    it('alternate-scrolling: latency when scrolling a large alternate buffer', async () => {
      const result = await harness.runScenario(
        'long-conversation-alternate-scrolling',
        async () => {
          // Enable useAlternateBuffer to intentionally test CLI scrolling logic
          const settingsPath = join(rig.homeDir!, '.m31a', 'settings.json');
          writeFileSync(
            settingsPath,
            JSON.stringify({
              security: { folderTrust: { enabled: false } },
              ui: { useAlternateBuffer: true },
            }),
          );

          const run = await rig.runInteractive({
            args: ['--resume', 'latest'],
            env: {
              NVIDIA_API_KEY: 'fake-perf-test-key',
              M31A_TELEMETRY_ENABLED: 'true',
              M31A_MEMORY_MONITOR_INTERVAL: '500',
              M31A_EVENT_LOOP_MONITOR_ENABLED: 'true',
              DEBUG: 'true',
            },
          });

          await run.expectText('Type your message');

          for (let i = 0; i < 5; i++) {
            await run.sendKeys('\u001b[5~'); // PageUp
          }

          // Scroll to the very top
          await run.sendKeys('\u001b[H'); // Home
          // Verify top line of chat header is visible.
          await run.expectText('\uEB08 M31A');

          for (let i = 0; i < 5; i++) {
            await run.sendKeys('\u001b[6~'); // PageDown
          }

          await rig.waitForTelemetryReady();
          await run.kill();

          const eventLoopMetric = requireCliMetric(rig, 'event_loop.delay');
          const cpuMetric = requireCliMetric(rig, 'cpu.usage');

          const p50Ms = requirePercentileSum(
            eventLoopMetric,
            'event_loop.delay',
            'p50',
          );
          const p95Ms = requirePercentileSum(
            eventLoopMetric,
            'event_loop.delay',
            'p95',
          );
          const maxMs = requirePercentileSum(
            eventLoopMetric,
            'event_loop.delay',
            'max',
          );
          const cpuTotalUs = requireMetricSum(cpuMetric, 'cpu.usage');
          const cpuUserUs = cpuTotalUs;
          const cpuSystemUs = 0;

          const snapshot: PerfSnapshot = {
            timestamp: Date.now(),
            label: 'scrolling',
            wallClockMs: Math.round(p50Ms * 10) / 10,
            cpuTotalUs,
            cpuUserUs,
            cpuSystemUs,
            eventLoopDelayP50Ms: p50Ms,
            eventLoopDelayP95Ms: p95Ms,
            eventLoopDelayMaxMs: maxMs,
          };

          return snapshot;
        },
      );

      if (UPDATE_BASELINES) {
        harness.updateScenarioBaseline(result);
      } else {
        harness.assertWithinBaseline(result);
      }
    });
  });
});

// Live-provider latency (#167 requested work #6): the scenarios above use
// fake responses, which measure local CPU only. This opt-in scenario runs
// one real provider turn end to end (no fakeResponsesPath) so wall-clock
// time includes provider/network latency and time-to-first-token effects
// from the [Perf] spans. It is skipped unless explicitly enabled with a
// real key, has no committed baseline (provider latency varies), and
// records no prompt content or secrets — only that the turn completes.
// Enable with: M31A_PERF_LIVE=1 NVIDIA_API_KEY=<key> npm run test:perf
describe('Live provider latency (opt-in)', () => {
  const liveEnabled =
    process.env['M31A_PERF_LIVE'] === '1' && !!process.env['NVIDIA_API_KEY'];

  it.skipIf(!liveEnabled)(
    'live-provider-turn: completes a real provider turn',
    async () => {
      const rig = new TestRig();
      try {
        rig.setup('perf-live-provider');
        const startedAt = Date.now();
        await rig.run({
          args: ['Reply with exactly: ok'],
          timeout: 180000,
          env: { NVIDIA_API_KEY: process.env['NVIDIA_API_KEY'] as string },
        });
        const elapsedMs = Date.now() - startedAt;
        // Duration-only assertion: no baseline (network variance), and no
        // response content is recorded anywhere by this scenario.
        expect(elapsedMs).toBeGreaterThan(0);
      } finally {
        await rig.cleanup();
      }
    },
    240000,
  );
});
