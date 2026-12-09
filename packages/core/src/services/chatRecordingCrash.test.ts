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
 * Real child-process crash-injection test for incremental session
 * persistence. A child process runs the real M31aChat stack (with an
 * in-memory content generator standing in for the provider network), streams
 * visible text that crosses the journal flush threshold, and is then killed
 * with SIGKILL — no graceful shutdown, no mocked exception. The parent
 * verifies the last durably committed content survives on disk and that
 * reopening the session recovers the turn as interrupted, idempotently.
 */

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../..',
);

const CHILD_SCRIPT = `
import { M31aChat } from '__ROOT__/packages/core/src/core/m31aChat.ts';
import { LlmRole } from '__ROOT__/packages/core/src/telemetry/types.ts';

// Minimal availability-service stub (the vitest-backed test mock cannot be
// imported outside a vitest worker).
const availabilityService = {
  selectFirstAvailable: function () { return undefined; },
  snapshot: function () { return undefined; },
  markHealthy: function () {},
  markTerminal: function () {},
  markRetryOncePerTurn: function () {},
  consumeStickyAttempt: function () {},
};

const tmpDir = process.argv[2];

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
      yield textChunk('alpha-' + 'x'.repeat(600));
      yield textChunk('beta-' + 'y'.repeat(600));
      // Hang forever (a ref'd interval stands in for the open provider
      // socket that keeps a real streaming process alive): the parent
      // process will SIGKILL us mid-stream.
      await new Promise(function () {
        setInterval(function () {}, 1000);
      });
      yield textChunk('never emitted', 'STOP');
    })(),
};

const config = {
  promptId: 'crash-child-session',
  toolRegistry: { getTool: function () { return undefined; } },
  getToolRegistry: function () {
    return { getTool: function () { return undefined; } };
  },
  getSessionId: function () { return 'crash-child-session'; },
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

async function main() {
  const chat = new M31aChat(config);
  await chat.initialize();
  const stream = await chat.sendMessageStream(
    { model: 'test-model' },
    'crash recovery probe prompt',
    'prompt-crash-child',
    new AbortController().signal,
    LlmRole.MAIN,
  );
  for await (const event of stream) {
    void event;
  }
}

main().catch(function (error) {
  console.error('child failed', error);
  process.exit(2);
});
`;

function createParentMockConfig(tmpDir: string): Config {
  const configObj = {
    toolRegistry: { getTool: () => undefined },
    promptId: 'crash-child-session',
    getSessionId: () => 'crash-child-session',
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

async function waitFor(
  predicate: () => boolean,
  timeoutMs: number,
  childOutput: () => string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(
    'Timed out waiting for condition.\nChild output:\n' + childOutput(),
  );
}

describe('crash-safe incremental persistence (real child process)', () => {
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

  it('recovers durably streamed text as interrupted after SIGKILL mid-stream', async () => {
    tmpDir = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'm31a-crash-test-'),
    );
    const childScriptPath = path.join(tmpDir, 'crash-child.mts');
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
    const childExit = new Promise<number | null>((resolve) => {
      child!.once('exit', (code) => resolve(code));
    });

    const chatsDir = path.join(tmpDir, 'chats');
    const readJournal = (): { filePath: string; content: string } | null => {
      if (!fs.existsSync(chatsDir)) return null;
      const file = fs.readdirSync(chatsDir).find((f) => f.endsWith('.jsonl'));
      if (!file) return null;
      const filePath = path.join(chatsDir, file);
      return { filePath, content: fs.readFileSync(filePath, 'utf8') };
    };
    const journalHasBeta = () =>
      readJournal()?.content.includes('beta-') ?? false;

    await waitFor(journalHasBeta, 45_000, () => output);
    // The child must still be alive (hung mid-stream) at kill time.
    expect(child.exitCode).toBeNull();

    const killedJournal = readJournal();
    expect(killedJournal).not.toBeNull();
    const filePath = killedJournal!.filePath;
    // The user prompt and both streamed chunks are already durable.
    expect(killedJournal!.content).toContain('crash recovery probe prompt');
    expect(killedJournal!.content).toContain('alpha-');
    expect(killedJournal!.content).toContain('beta-');

    child.kill('SIGKILL');
    await Promise.race([
      childExit,
      new Promise((resolve) => setTimeout(resolve, 10_000)),
    ]);
    // Signal termination: exitCode stays null, signalCode carries SIGKILL.
    expect(child.signalCode).toBe('SIGKILL');

    // Pre-recovery load: partial content present, still marked streaming.
    const loaded = await loadConversationRecord(filePath);
    expect(loaded).not.toBeNull();
    const loadedModel = loaded!.messages.find((m) => m.type === 'm31a');
    if (loadedModel?.type !== 'm31a') {
      throw new Error('expected m31a message in crashed journal');
    }
    expect(loadedModel.content as string).toContain('alpha-');
    expect(loadedModel.content as string).toContain('beta-');
    expect(loadedModel.turnStatus).toBe('streaming');

    // Reopening recovers the turn as interrupted, preserving earlier turns.
    const resumed = new ChatRecordingService(createParentMockConfig(tmpDir));
    await resumed.initialize({ conversation: loaded!, filePath });
    const recovered = resumed.getConversation();
    const recoveredModel = recovered?.messages.find((m) => m.type === 'm31a');
    if (recoveredModel?.type !== 'm31a') {
      throw new Error('expected recovered m31a message');
    }
    expect(recoveredModel.turnStatus).toBe('interrupted');
    expect(recoveredModel.content as string).toContain('beta-');
    expect(recovered?.messages.some((m) => m.type === 'user')).toBe(true);
    expect(recovered?.assistantAttempts?.map((a) => a.status)).toEqual([
      'interrupted',
    ]);
    const interruptedLines = fs
      .readFileSync(filePath, 'utf8')
      .split('\n')
      .filter((line) => line.includes('"interrupted"'));
    expect(interruptedLines).toHaveLength(1);

    // Recovery is idempotent: a second open appends nothing new.
    const loadedAgain = await loadConversationRecord(filePath);
    const resumedAgain = new ChatRecordingService(
      createParentMockConfig(tmpDir),
    );
    await resumedAgain.initialize({
      conversation: loadedAgain!,
      filePath,
    });
    const interruptedLinesAgain = fs
      .readFileSync(filePath, 'utf8')
      .split('\n')
      .filter((line) => line.includes('"interrupted"'));
    expect(interruptedLinesAgain).toHaveLength(1);
    const finalLoaded = await loadConversationRecord(filePath);
    expect(finalLoaded?.messages.filter((m) => m.type === 'm31a')).toHaveLength(
      1,
    );
  }, 120_000);
});
