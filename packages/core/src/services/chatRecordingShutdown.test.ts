import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  ChatRecordingService,
  loadConversationRecord,
} from './chatRecordingService.js';
import type { Config } from '../config/config.js';

/**
 * Graceful-shutdown integration test for incremental persistence.
 *
 * A child process runs the real M31aChat stack, streams a sub-threshold
 * assistant response (too small for the byte-threshold flush, with the
 * idle timer effectively disabled), then triggers the production CLI
 * shutdown owner (`runExitCleanup` from packages/cli/src/utils/cleanup.ts,
 * the same funnel used by SIGINT/SIGTERM handling and interactive quit)
 * and exits normally. The parent verifies the sub-threshold text reached
 * the journal via the shutdown flush — without any timer firing — and
 * that reopening recovers the still-active turn as interrupted (never
 * falsely completed), idempotently.
 */

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../..',
);

const CHILD_SCRIPT = `
import { M31aChat } from '__ROOT__/packages/core/src/core/m31aChat.ts';
import { LlmRole } from '__ROOT__/packages/core/src/telemetry/types.ts';
import {
  registerTelemetryConfig,
  runExitCleanup,
} from '__ROOT__/packages/cli/src/utils/cleanup.ts';
import * as fs from 'node:fs';
import * as path from 'node:path';

const tmpDir = process.argv[2];

const availabilityService = {
  selectFirstAvailable: function () { return undefined; },
  snapshot: function () { return undefined; },
  markHealthy: function () {},
  markTerminal: function () {},
  markRetryOncePerTurn: function () {},
  consumeStickyAttempt: function () {},
};

function textChunk(text) {
  return {
    candidates: [
      { content: { role: 'model', parts: [{ text: text }] } },
    ],
  };
}

const mockGenerator = {
  generateContentStream: async () =>
    (async function* () {
      yield textChunk('short-shutdown-response');
      // Hang mid-stream (ref'd interval stands in for the provider socket).
      await new Promise(function () {
        setInterval(function () {}, 1000);
      });
      yield textChunk('never emitted', 'STOP');
    })(),
};

const config = {
  promptId: 'shutdown-child-session',
  toolRegistry: { getTool: function () { return undefined; } },
  getToolRegistry: function () {
    return { getTool: function () { return undefined; } };
  },
  getSessionId: function () { return 'shutdown-child-session'; },
  getProjectRoot: function () { return '/test/project/root'; },
  storage: {
    getProjectTempDir: function () { return tmpDir; },
  },
  getModel: function () { return 'test-model'; },
  getActiveModel: function () { return 'test-model'; },
  setActiveModel: function () {},
  getContentGeneratorConfig: function () {
    return { authType: 'oauth-personal', model: 'test-model' };
  },
  getContentGenerator: function () { return mockGenerator; },
  getRetryFetchErrors: function () { return false; },
  getMaxAttempts: function () { return 3; },
  isContextManagementEnabled: function () { return false; },
  isInteractive: function () { return false; },
  getEnableHooks: function () { return false; },
  getHookSystem: function () { return undefined; },
  getDebugMode: function () { return false; },
  getModelAvailabilityService: function () { return availabilityService; },
  getWorkspaceContext: function () {
    return { getDirectories: function () { return []; } };
  },
  modelConfigService: {
    getResolvedConfig: function (key) {
      return {
        model: (key && key.model) || 'test-model',
        generateContentConfig: {},
      };
    },
  },
};
Object.defineProperty(config, 'config', {
  enumerable: false,
  get: function () { return config; },
});

function readJournal() {
  const chatsDir = path.join(tmpDir, 'chats');
  const file = fs.readdirSync(chatsDir).find(function (f) {
    return f.endsWith('.jsonl');
  });
  return fs.readFileSync(path.join(chatsDir, file), 'utf8');
}

async function main() {
  const chat = new M31aChat(config);
  await chat.initialize();
  // Disable the idle-timer flush so only the shutdown path can persist
  // the sub-threshold chunk (byte threshold is 1024; chunk is 23 bytes).
  chat.getChatRecordingService().assistantDeltaFlushMs = 60000;

  const stream = await chat.sendMessageStream(
    { model: 'test-model' },
    'graceful shutdown probe prompt',
    'prompt-shutdown-child',
    new AbortController().signal,
    LlmRole.MAIN,
  );
  const iterator = stream[Symbol.asyncIterator]();
  const first = await iterator.next();
  if (first.done || first.value.type !== 'chunk') {
    console.error('expected first chunk event');
    process.exit(4);
  }

  // Premise check: the chunk is buffered in memory, not yet journaled.
  if (readJournal().includes('short-shutdown-response')) {
    console.error('chunk was flushed before shutdown; premise violated');
    process.exit(3);
  }

  // Production shutdown owner: the CLI cleanup funnel used by signal
  // handlers and interactive/non-interactive termination. The fake
  // config mirrors the one relevant line of real Config.dispose()
  // composition (cleanup flushes via getM31aClient().getChat()).
  const fakeConfig = Object.assign({}, config, {
    getM31aClient: function () {
      return {
        isInitialized: function () { return true; },
        getChat: function () { return chat; },
        dispose: function () { chat.flushAssistantTurn(); },
      };
    },
    dispose: async function () {},
  });
  registerTelemetryConfig(fakeConfig);
  await runExitCleanup();
  process.exit(0);
}

main().catch(function (error) {
  console.error('child failed', error);
  process.exit(2);
});
`;

function createParentMockConfig(tmpDir: string): Config {
  const configObj = {
    toolRegistry: { getTool: () => undefined },
    promptId: 'shutdown-child-session',
    getSessionId: () => 'shutdown-child-session',
    getProjectRoot: () => '/test/project/root',
    storage: { getProjectTempDir: () => tmpDir },
    getModel: () => 'test-model',
    getDebugMode: () => false,
    getWorkspaceContext: () => ({
      getDirectories: () => [],
    }),
  };
  Object.defineProperty(configObj, 'config', {
    get() {
      return configObj;
    },
  });
  return configObj as unknown as Config;
}

describe('graceful shutdown flush (real child process)', () => {
  let tmpDir: string | undefined;
  let child: ChildProcess | undefined;

  afterEach(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await Promise.race([
        new Promise((resolve) => child!.once('exit', resolve)),
        new Promise((resolve) => setTimeout(resolve, 5000)),
      ]);
    }
    child = undefined;
    if (tmpDir) {
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
      tmpDir = undefined;
    }
  });

  it('persists sub-threshold buffered output on orderly shutdown without the timer', async () => {
    tmpDir = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'm31a-shutdown-test-'),
    );
    const childScriptPath = path.join(tmpDir, 'shutdown-child.mts');
    fs.writeFileSync(
      childScriptPath,
      CHILD_SCRIPT.split('__ROOT__').join(repoRoot),
    );

    let output = '';
    child = spawn(
      process.execPath,
      ['--import', 'tsx', childScriptPath, tmpDir],
      { cwd: repoRoot, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    child.stdout?.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });

    const exitCode = await Promise.race([
      new Promise<number | null>((resolve) => {
        child!.once('exit', (code) => resolve(code));
      }),
      new Promise<number | null>((resolve) =>
        setTimeout(() => resolve(null), 45_000),
      ),
    ]);
    if (exitCode === null) {
      throw new Error('Child did not exit normally.\nOutput:\n' + output);
    }
    // Normal termination (not a signal): the production shutdown path ran.
    expect(child.signalCode).toBeNull();
    expect(exitCode).toBe(0);

    const chatsDir = path.join(tmpDir, 'chats');
    const file = fs.readdirSync(chatsDir).find((f) => f.endsWith('.jsonl'));
    expect(file).toBeDefined();
    const filePath = path.join(chatsDir, file!);
    const journal = fs.readFileSync(filePath, 'utf8');
    // The shutdown flush (not the disabled timer) journaled the chunk.
    expect(journal).toContain('short-shutdown-response');
    expect(journal).toContain('graceful shutdown probe prompt');
    const deltaLines = journal
      .split('\n')
      .filter((l) => l.includes('$assistantDelta'));
    expect(deltaLines).toHaveLength(1);

    // Reopen fresh: active-at-shutdown turn recovers as interrupted,
    // never falsely completed, with its text intact.
    const loaded = await loadConversationRecord(filePath);
    const resumed = new ChatRecordingService(createParentMockConfig(tmpDir));
    await resumed.initialize({ conversation: loaded!, filePath });
    const recovered = resumed.getConversation();
    const modelMsg = recovered?.messages.find((m) => m.type === 'm31a');
    if (modelMsg?.type !== 'm31a') {
      throw new Error('expected recovered m31a message');
    }
    expect(modelMsg.content).toBe('short-shutdown-response');
    expect(modelMsg.turnStatus).toBe('interrupted');
    expect(recovered?.assistantAttempts?.map((a) => a.status)).toEqual([
      'interrupted',
    ]);
    expect(recovered?.messages.some((m) => m.type === 'user')).toBe(true);

    // Idempotent: reopening again adds no duplicate records.
    const loadedAgain = await loadConversationRecord(filePath);
    const resumedAgain = new ChatRecordingService(
      createParentMockConfig(tmpDir),
    );
    await resumedAgain.initialize({
      conversation: loadedAgain!,
      filePath,
    });
    const finalJournal = fs.readFileSync(filePath, 'utf8');
    expect(
      finalJournal.split('\n').filter((l) => l.includes('$assistantDelta')),
    ).toHaveLength(1);
    expect(
      finalJournal.split('\n').filter((l) => l.includes('"interrupted"')),
    ).toHaveLength(1);
    const finalLoaded = await loadConversationRecord(filePath);
    expect(
      finalLoaded?.messages.filter((m) => m.id === modelMsg.id),
    ).toHaveLength(1);
  }, 120_000);
});
