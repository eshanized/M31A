import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ShellExecutionService } from '../services/shellExecutionService.js';
import { ExecutionLifecycleService } from '../services/executionLifecycleService.js';
import {
  KillBackgroundProcessTool,
  ListBackgroundProcessesTool,
  MAX_READ_BACKGROUND_DELAY_MS,
  ReadBackgroundOutputTool,
} from './shellBackgroundTools.js';
import { createMockMessageBus } from '../test-utils/mock-message-bus.js';
import fs from 'node:fs';
import type { AgentLoopContext } from '../config/agent-loop-context.js';

describe('Background Tools', () => {
  let listTool: ListBackgroundProcessesTool;
  let readTool: ReadBackgroundOutputTool;
  const bus = createMockMessageBus();

  beforeEach(() => {
    vi.restoreAllMocks();
    const mockContext = {
      config: { getSessionId: () => 'default' },
    } as unknown as AgentLoopContext;
    listTool = new ListBackgroundProcessesTool(mockContext, bus);
    readTool = new ReadBackgroundOutputTool(mockContext, bus);

    // Clear history to avoid state leakage from previous runs
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (ShellExecutionService as any).backgroundProcessHistory.clear();
  });

  it('list_background_processes should return empty message when no processes', async () => {
    const invocation = listTool.build({});
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (invocation as any).context = { config: { getSessionId: () => 'default' } };
    const result = await invocation.execute({
      abortSignal: new AbortController().signal,
    });
    expect(result.llmContent).toBe('No background processes found.');
  });

  it('list_background_processes should list processes after they are backgrounded', async () => {
    const pid = 99999 + Math.floor(Math.random() * 1000);

    // Simulate adding to history
    // Since background method relies on activePtys/activeChildProcesses,
    // we should probably mock those or just call the history add logic if we can't easily trigger background.
    // Wait, ShellExecutionService.background() reads from activePtys/activeChildProcesses!
    // So we MUST populate them or mock them!
    // Let's use vi.spyOn or populate the map if accessible?
    // activePtys is private static.
    // Mock active process map to provide sessionId
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (ShellExecutionService as any).activeChildProcesses.set(pid, {
      process: {},
      state: { output: '' },
      command: 'unknown command',
      sessionId: 'default',
    });
    ExecutionLifecycleService.attachExecution(pid, {
      executionMethod: 'child_process',
    });

    ShellExecutionService.background(pid, 'default', 'unknown command');

    const invocation = listTool.build({});
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (invocation as any).context = { config: { getSessionId: () => 'default' } };
    const result = await invocation.execute({
      abortSignal: new AbortController().signal,
    });

    expect(result.llmContent).toContain(
      `[PID ${pid}] RUNNING: \`unknown command\``,
    );
  });

  it('list_background_processes should show exited status with code or signal', async () => {
    const pid = 98989;
    const history = new Map();
    history.set(pid, {
      command: 'exited command',
      status: 'exited',
      exitCode: 1,
      startTime: Date.now(),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (ShellExecutionService as any).backgroundProcessHistory.set(
      'default',
      history,
    );

    const invocation = listTool.build({});
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (invocation as any).context = { config: { getSessionId: () => 'default' } };
    const result = await invocation.execute({
      abortSignal: new AbortController().signal,
    });

    expect(result.llmContent).toContain(
      `- [PID ${pid}] EXITED: \`exited command\` (Exit Code: 1)`,
    );
  });

  it('read_background_output should return error if log file does not exist', async () => {
    const pid = 12345 + Math.floor(Math.random() * 1000);
    const history = new Map();
    history.set(pid, {
      command: 'unknown command',
      status: 'running',
      startTime: Date.now(),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (ShellExecutionService as any).backgroundProcessHistory.set(
      'default',
      history,
    );

    const invocation = readTool.build({ pid });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (invocation as any).context = { config: { getSessionId: () => 'default' } };
    const result = await invocation.execute({
      abortSignal: new AbortController().signal,
    });
    expect(result.error).toBeDefined();
    expect(result.llmContent).toContain('No output log found');
  });

  it('read_background_output should read content from log file', async () => {
    const pid = 88888 + Math.floor(Math.random() * 1000);
    const logPath = ShellExecutionService.getLogFilePath(pid);
    const logDir = ShellExecutionService.getLogDir();

    // Ensure dir exists
    // Add to history to pass access check
    const history = new Map();
    history.set(pid, {
      command: 'unknown command',
      status: 'running',
      startTime: Date.now(),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (ShellExecutionService as any).backgroundProcessHistory.set(
      'default',
      history,
    );

    // Ensure dir exists
    fs.mkdirSync(logDir, { recursive: true });

    // Write mock log
    fs.writeFileSync(logPath, 'line 1\nline 2\nline 3\n');

    const invocation = readTool.build({ pid, lines: 2 });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (invocation as any).context = { config: { getSessionId: () => 'default' } };
    const result = await invocation.execute({
      abortSignal: new AbortController().signal,
    });

    expect(result.llmContent).toContain('Showing last 2 of 3 lines');
    expect(result.llmContent).toContain('line 2\nline 3');

    // Cleanup
    fs.unlinkSync(logPath);
  });

  it('read_background_output should return Access Denied for processes in other sessions', async () => {
    const pid = 77777;
    const history = new Map();
    history.set(pid, {
      command: 'other command',
      status: 'running',
      startTime: Date.now(),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (ShellExecutionService as any).backgroundProcessHistory.set(
      'other-session',
      history,
    );

    const invocation = readTool.build({ pid });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (invocation as any).context = { config: { getSessionId: () => 'default' } }; // Asking for PID from another session
    const result = await invocation.execute({
      abortSignal: new AbortController().signal,
    });

    expect(result.error).toBeDefined();
    expect(result.llmContent).toContain('Access denied');
  });

  it('read_background_output should handle empty log files', async () => {
    const pid = 66666;
    const logPath = ShellExecutionService.getLogFilePath(pid);
    const logDir = ShellExecutionService.getLogDir();

    const history = new Map();
    history.set(pid, {
      command: 'empty output command',
      status: 'running',
      startTime: Date.now(),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (ShellExecutionService as any).backgroundProcessHistory.set(
      'default',
      history,
    );

    fs.mkdirSync(logDir, { recursive: true });
    fs.writeFileSync(logPath, '');

    const invocation = readTool.build({ pid });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (invocation as any).context = { config: { getSessionId: () => 'default' } };
    const result = await invocation.execute({
      abortSignal: new AbortController().signal,
    });

    expect(result.llmContent).toContain('Log is empty');

    fs.unlinkSync(logPath);
  });

  it('read_background_output should handle direct tool errors gracefully', async () => {
    const pid = 55555;
    const logPath = ShellExecutionService.getLogFilePath(pid);
    const logDir = ShellExecutionService.getLogDir();

    const history = new Map();
    history.set(pid, {
      command: 'fail command',
      status: 'running',
      startTime: Date.now(),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (ShellExecutionService as any).backgroundProcessHistory.set(
      'default',
      history,
    );

    fs.mkdirSync(logDir, { recursive: true });
    fs.writeFileSync(logPath, 'dummy content');

    // Mock open to throw to hit catch block
    vi.spyOn(fs.promises, 'open').mockRejectedValue(
      new Error('Simulated read error'),
    );

    const invocation = readTool.build({ pid });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (invocation as any).context = { config: { getSessionId: () => 'default' } };
    const result = await invocation.execute({
      abortSignal: new AbortController().signal,
    });

    expect(result.error).toBeDefined();
    expect(result.llmContent).toContain('Error reading background log');

    fs.unlinkSync(logPath);
  });

  it('read_background_output should deny access if log is a symbolic link', async () => {
    const pid = 66666;
    const logPath = ShellExecutionService.getLogFilePath(pid);
    const logDir = ShellExecutionService.getLogDir();

    const history = new Map();
    history.set(pid, {
      command: 'symlink command',
      status: 'running',
      startTime: Date.now(),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (ShellExecutionService as any).backgroundProcessHistory.set(
      'default',
      history,
    );

    fs.mkdirSync(logDir, { recursive: true });
    fs.writeFileSync(logPath, 'dummy content');

    // Mock open to throw ELOOP error for symbolic link
    const mockError = new Error('ELOOP: too many symbolic links encountered');
    Object.assign(mockError, { code: 'ELOOP' });
    vi.spyOn(fs.promises, 'open').mockRejectedValue(mockError);

    const invocation = readTool.build({ pid });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (invocation as any).context = { config: { getSessionId: () => 'default' } };
    const result = await invocation.execute({
      abortSignal: new AbortController().signal,
    });

    expect(result.llmContent).toContain('Access is denied');
    expect(result.error?.message).toContain('Symbolic link detected');

    fs.unlinkSync(logPath);
  });

  it('read_background_output should tail reading trailing logic correctly', async () => {
    const pid = 77777;
    const logPath = ShellExecutionService.getLogFilePath(pid);
    const logDir = ShellExecutionService.getLogDir();

    const history = new Map();
    history.set(pid, {
      command: 'tail command',
      status: 'running',
      startTime: Date.now(),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (ShellExecutionService as any).backgroundProcessHistory.set(
      'default',
      history,
    );

    fs.mkdirSync(logDir, { recursive: true });
    // Write 5 lines
    fs.writeFileSync(logPath, 'line1\nline2\nline3\nline4\nline5');

    const invocation = readTool.build({ pid, lines: 2 });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (invocation as any).context = { config: { getSessionId: () => 'default' } };
    const result = await invocation.execute({
      abortSignal: new AbortController().signal,
    });

    expect(result.llmContent).toContain('line4\nline5');
    expect(result.llmContent).not.toContain('line1');

    fs.unlinkSync(logPath);
  });

  it('read_background_output should label complete logs smaller than 64 KiB as Full Log Output', async () => {
    const pid = 81001;
    const logPath = ShellExecutionService.getLogFilePath(pid);
    const logDir = ShellExecutionService.getLogDir();

    const history = new Map();
    history.set(pid, {
      command: 'small complete command',
      status: 'exited',
      exitCode: 0,
      startTime: Date.now(),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (ShellExecutionService as any).backgroundProcessHistory.set(
      'default',
      history,
    );

    fs.mkdirSync(logDir, { recursive: true });
    fs.writeFileSync(logPath, 'alpha\nbeta\ngamma\n');

    try {
      const invocation = readTool.build({ pid, lines: 100 });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (invocation as any).context = {
        config: { getSessionId: () => 'default' },
      };
      const result = await invocation.execute({
        abortSignal: new AbortController().signal,
      });

      expect(result.llmContent).toBe('Full Log Output:\nalpha\nbeta\ngamma');
    } finally {
      fs.unlinkSync(logPath);
    }
  });

  it('read_background_output should label >64 KiB suffix reads as partial/truncated when lines >= suffix count', async () => {
    const pid = 81002;
    const logPath = ShellExecutionService.getLogFilePath(pid);
    const logDir = ShellExecutionService.getLogDir();

    const history = new Map();
    history.set(pid, {
      command: 'large command',
      status: 'exited',
      exitCode: 0,
      startTime: Date.now(),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (ShellExecutionService as any).backgroundProcessHistory.set(
      'default',
      history,
    );

    const lines = Array.from(
      { length: 1000 },
      (_, i) => `line ${String(i + 1).padStart(4, '0')}: ${'x'.repeat(88)}`,
    );
    const payload = lines.join('\n') + '\n';
    const totalBytes = Buffer.byteLength(payload, 'utf-8');
    const suffixBytes = 64 * 1024;

    fs.mkdirSync(logDir, { recursive: true });
    fs.writeFileSync(logPath, payload);

    try {
      const invocation = readTool.build({ pid, lines: 1000 });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (invocation as any).context = {
        config: { getSessionId: () => 'default' },
      };
      const result = await invocation.execute({
        abortSignal: new AbortController().signal,
      });
      const content = String(result.llmContent);
      const [header, ...bodyLines] = content.split('\n');

      expect(totalBytes).toBeGreaterThan(suffixBytes);
      expect(header).toContain('Partial Log Output');
      expect(header).toContain('truncated');
      expect(header).toContain(`${suffixBytes} of ${totalBytes} bytes`);
      expect(header).toContain('total lines unknown');
      expect(header).not.toContain('Full Log Output');
      // First partial line after seeking into the middle of the file must be discarded
      expect(bodyLines[0]).toMatch(/^line 0346: x+$/);
      expect(bodyLines[bodyLines.length - 1]).toMatch(/^line 1000: x+$/);
    } finally {
      fs.unlinkSync(logPath);
    }
  });

  it('read_background_output should not imply suffix line count is total when tailing a >64 KiB log', async () => {
    const pid = 81003;
    const logPath = ShellExecutionService.getLogFilePath(pid);
    const logDir = ShellExecutionService.getLogDir();

    const history = new Map();
    history.set(pid, {
      command: 'large tail command',
      status: 'exited',
      exitCode: 0,
      startTime: Date.now(),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (ShellExecutionService as any).backgroundProcessHistory.set(
      'default',
      history,
    );

    const lines = Array.from(
      { length: 1000 },
      (_, i) => `line ${String(i + 1).padStart(4, '0')}: ${'y'.repeat(88)}`,
    );
    const payload = lines.join('\n') + '\n';
    const totalBytes = Buffer.byteLength(payload, 'utf-8');
    const suffixBytes = 64 * 1024;

    fs.mkdirSync(logDir, { recursive: true });
    fs.writeFileSync(logPath, payload);

    try {
      const invocation = readTool.build({ pid, lines: 5 });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (invocation as any).context = {
        config: { getSessionId: () => 'default' },
      };
      const result = await invocation.execute({
        abortSignal: new AbortController().signal,
      });
      const content = String(result.llmContent);
      const [header, ...bodyLines] = content.split('\n');

      expect(header).toContain('Showing last 5 lines');
      expect(header).toContain('truncated');
      expect(header).toContain(`${suffixBytes} of ${totalBytes} bytes`);
      expect(header).toContain('total lines unknown');
      expect(header).not.toMatch(/of \d+ lines/);
      expect(header).not.toContain('Full Log Output');
      expect(bodyLines).toHaveLength(5);
      expect(bodyLines[0]).toMatch(/^line 0996: y+$/);
      expect(bodyLines[4]).toMatch(/^line 1000: y+$/);
    } finally {
      fs.unlinkSync(logPath);
    }
  });

  it('read_background_output should disclose truncation when >64 KiB suffix has no complete lines', async () => {
    const pid = 81004;
    const logPath = ShellExecutionService.getLogFilePath(pid);
    const logDir = ShellExecutionService.getLogDir();

    const history = new Map();
    history.set(pid, {
      command: 'single long line command',
      status: 'exited',
      exitCode: 0,
      startTime: Date.now(),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (ShellExecutionService as any).backgroundProcessHistory.set(
      'default',
      history,
    );

    const totalBytes = 70 * 1024;
    const suffixBytes = 64 * 1024;

    fs.mkdirSync(logDir, { recursive: true });
    fs.writeFileSync(logPath, 'A'.repeat(totalBytes));

    try {
      const invocation = readTool.build({ pid, lines: 10 });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (invocation as any).context = {
        config: { getSessionId: () => 'default' },
      };
      const result = await invocation.execute({
        abortSignal: new AbortController().signal,
      });
      const content = String(result.llmContent);

      expect(content).toContain('Partial Log Output');
      expect(content).toContain('truncated');
      expect(content).toContain(`${suffixBytes} of ${totalBytes} bytes`);
      expect(content).toContain('total lines unknown');
      expect(content).toContain('no complete lines');
      expect(content).not.toContain('Full Log Output');
    } finally {
      fs.unlinkSync(logPath);
    }
  });

  it('read_background_output should mark a short read from byte 0 as truncated without claiming "last"', async () => {
    const pid = 81005;
    const logPath = ShellExecutionService.getLogFilePath(pid);
    const logDir = ShellExecutionService.getLogDir();

    const history = new Map();
    history.set(pid, {
      command: 'short read command',
      status: 'running',
      startTime: Date.now(),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (ShellExecutionService as any).backgroundProcessHistory.set(
      'default',
      history,
    );

    fs.mkdirSync(logDir, { recursive: true });
    fs.writeFileSync(logPath, 'line1\nline2\nline3\nline4\n');

    const realOpen = fs.promises.open;
    vi.spyOn(fs.promises, 'open').mockImplementation(async (...args) => {
      const handle = await realOpen(...args);
      const realRead = handle.read.bind(handle);
      const shortRead = (
        buffer: NodeJS.ArrayBufferView,
        offset?: number | null,
        _length?: number | null,
        position?: number | null,
      ) => realRead(buffer, offset, 12, position);
      vi.spyOn(handle, 'read').mockImplementation(
        shortRead as typeof handle.read,
      );
      return handle;
    });

    try {
      const invocation = readTool.build({ pid, lines: 100 });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (invocation as any).context = {
        config: { getSessionId: () => 'default' },
      };
      const result = await invocation.execute({
        abortSignal: new AbortController().signal,
      });
      const content = String(result.llmContent);
      const [header] = content.split('\n');

      expect(header).toContain('Partial Log Output');
      expect(header).toContain('read 12 of 24 bytes');
      expect(header).not.toContain('read last');
      expect(header).toContain('total lines unknown');
      expect(header).not.toContain('Full Log Output');
    } finally {
      fs.unlinkSync(logPath);
    }
  });

  it('kill_background_process should deny other-session PIDs and terminate active session PIDs', async () => {
    const mockContext = {
      config: { getSessionId: () => 'default' },
    } as unknown as AgentLoopContext;
    const killTool = new KillBackgroundProcessTool(mockContext, bus);

    const deniedInv = killTool.build({ pid: 44444 });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (deniedInv as any).context = mockContext;
    const deniedRes = await deniedInv.execute({
      abortSignal: new AbortController().signal,
    });
    expect(deniedRes.error).toBeDefined();

    const pid = 44445;
    const history = new Map();
    history.set(pid, {
      command: 'sleep 60',
      status: 'running',
      startTime: Date.now(),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (ShellExecutionService as any).backgroundProcessHistory.set(
      'default',
      history,
    );
    const killSpy = vi
      .spyOn(ShellExecutionService, 'kill')
      .mockResolvedValue(undefined);

    const okInv = killTool.build({ pid });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (okInv as any).context = mockContext;
    const okRes = await okInv.execute({
      abortSignal: new AbortController().signal,
    });
    expect(okRes.error).toBeUndefined();
    expect(killSpy).toHaveBeenCalledWith(pid);
  });

  it('read_background_output rejects immediately when signal is already aborted without reading history or logs', async () => {
    const controller = new AbortController();
    controller.abort();
    const listSpy = vi.spyOn(ShellExecutionService, 'listBackgroundProcesses');
    const accessSpy = vi.spyOn(fs.promises, 'access');
    const openSpy = vi.spyOn(fs.promises, 'open');

    const invocation = readTool.build({ pid: 33333, delay_ms: 5000 });
    await expect(
      invocation.execute({ abortSignal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    expect(listSpy).not.toHaveBeenCalled();
    expect(accessSpy).not.toHaveBeenCalled();
    expect(openSpy).not.toHaveBeenCalled();
  });

  it('read_background_output cancels pending delay_ms immediately on abort and clears timer/listener', async () => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const removeListenerSpy = vi.spyOn(
        controller.signal,
        'removeEventListener',
      );
      const listSpy = vi.spyOn(
        ShellExecutionService,
        'listBackgroundProcesses',
      );
      const accessSpy = vi.spyOn(fs.promises, 'access');
      const openSpy = vi.spyOn(fs.promises, 'open');

      const invocation = readTool.build({
        pid: 33334,
        delay_ms: MAX_READ_BACKGROUND_DELAY_MS,
      });
      const promise = invocation.execute({ abortSignal: controller.signal });
      expect(vi.getTimerCount()).toBe(1);

      controller.abort();
      await expect(promise).rejects.toMatchObject({ name: 'AbortError' });

      expect(vi.getTimerCount()).toBe(0);
      expect(removeListenerSpy).toHaveBeenCalledWith(
        'abort',
        expect.any(Function),
      );
      expect(listSpy).not.toHaveBeenCalled();
      expect(accessSpy).not.toHaveBeenCalled();
      expect(openSpy).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('read_background_output completes normally after delay_ms when not aborted and removes abort listener', async () => {
    vi.useFakeTimers();
    try {
      const pid = 33335;
      const logPath = ShellExecutionService.getLogFilePath(pid);
      const logDir = ShellExecutionService.getLogDir();
      const history = new Map();
      history.set(pid, {
        command: 'echo delayed',
        status: 'running',
        startTime: Date.now(),
      });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (ShellExecutionService as any).backgroundProcessHistory.set(
        'default',
        history,
      );
      fs.mkdirSync(logDir, { recursive: true });
      fs.writeFileSync(logPath, 'delayed output\n');

      const controller = new AbortController();
      const removeListenerSpy = vi.spyOn(
        controller.signal,
        'removeEventListener',
      );

      const invocation = readTool.build({ pid, delay_ms: 250 });
      const promise = invocation.execute({ abortSignal: controller.signal });
      await vi.advanceTimersByTimeAsync(250);
      const result = await promise;

      expect(result.error).toBeUndefined();
      expect(result.llmContent).toContain('delayed output');
      expect(removeListenerSpy).toHaveBeenCalledWith(
        'abort',
        expect.any(Function),
      );

      fs.unlinkSync(logPath);
    } finally {
      vi.useRealTimers();
    }
  });

  it('read_background_output rejects delay_ms outside [0, MAX_READ_BACKGROUND_DELAY_MS]', () => {
    expect(() => readTool.build({ pid: 33336, delay_ms: -1 })).toThrow();
    expect(() =>
      readTool.build({
        pid: 33336,
        delay_ms: MAX_READ_BACKGROUND_DELAY_MS + 1,
      }),
    ).toThrow();
  });
});
