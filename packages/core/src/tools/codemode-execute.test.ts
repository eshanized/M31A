import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../config/config.js';
import { createMockMessageBus } from '../test-utils/mock-message-bus.js';
import {
  ExecuteTool,
  getWorkerPermissionExecArgv,
  runSandboxedInspection,
} from './codemode-execute.js';

describe('ExecuteTool (codemode VM sandbox)', () => {
  let tempDir: string;
  let mockConfig: Config;

  beforeEach(async () => {
    tempDir = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), 'm31a-codemode-')),
    );
    await fs.mkdir(path.join(tempDir, 'src'), { recursive: true });
    await fs.writeFile(
      path.join(tempDir, 'src', 'a.ts'),
      'export const alpha = 1;\nexport const beta = 2;\n',
      'utf-8',
    );
    await fs.writeFile(
      path.join(tempDir, 'src', 'b.ts'),
      'export const gamma = 3;\n',
      'utf-8',
    );

    mockConfig = {
      getTargetDir: () => tempDir,
      validatePathAccess: vi.fn((absPath: string) => {
        if (!absPath.startsWith(tempDir)) {
          return `Access denied outside workspace: ${absPath}`;
        }
        return null;
      }),
    } as unknown as Config;
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('batches readFile, listDir, glob, and grep inside isolated VM and returns JSON', async () => {
    const tool = new ExecuteTool(mockConfig, createMockMessageBus());
    const invocation = tool.build({
      code: `
        const entries = await listDir('src');
        const files = await glob('src/**/*.ts');
        const firstLine = await readFile('src/a.ts', { startLine: 1, endLine: 1 });
        const matches = await grep('gamma', 'src');
        console.log('checked', files.length);
        return { entries, files, firstLine, matches };
      `,
    });

    const result = await invocation.execute({
      abortSignal: new AbortController().signal,
    });
    expect(result.error).toBeUndefined();
    expect(String(result.llmContent)).toContain('checked 2');
    expect(String(result.llmContent)).toContain('export const alpha = 1;');
    expect(String(result.llmContent)).toContain('b.ts');
  });

  it('blocks access outside workspace and isolates Node globals', async () => {
    await expect(
      runSandboxedInspection('return typeof process;', mockConfig),
    ).resolves.toMatchObject({ result: 'undefined' });

    const tool = new ExecuteTool(mockConfig, createMockMessageBus());
    const escapeResult = await tool
      .build({
        code: `return await readFile('/etc/passwd');`,
      })
      .execute({ abortSignal: new AbortController().signal });
    expect(escapeResult.error).toBeDefined();
    expect(String(escapeResult.llmContent)).toContain('Access denied outside');
  });

  it('enforces execution timeout on tight infinite loops', async () => {
    await expect(
      runSandboxedInspection('while (true) {}', mockConfig, 100),
    ).rejects.toThrow(/timed out/i);
  });

  it('enforces the deadline on async continuations after an await', async () => {
    const startedAt = Date.now();
    await expect(
      runSandboxedInspection(
        'await Promise.resolve(); while (true) {}',
        mockConfig,
        100,
      ),
    ).rejects.toThrow(/timed out/i);
    expect(Date.now() - startedAt).toBeLessThan(4000);
  }, 10000);

  it('terminates grep regex work at the deadline instead of hanging', async () => {
    await fs.writeFile(
      path.join(tempDir, 'src', 'evil.txt'),
      `${'a'.repeat(40)}b\n`,
      'utf-8',
    );
    const startedAt = Date.now();
    await expect(
      runSandboxedInspection(
        `return await grep('(a+)+$', 'src/evil.txt');`,
        mockConfig,
        150,
      ),
    ).rejects.toThrow(/timed out/i);
    expect(Date.now() - startedAt).toBeLessThan(4000);
  }, 10000);

  it('does not leave helper operations running after a timeout', async () => {
    await Promise.all(
      Array.from({ length: 4000 }, (_, i) =>
        fs.writeFile(
          path.join(tempDir, 'src', `f${i}.ts`),
          `const x${i} = ${i};\n`,
          'utf-8',
        ),
      ),
    );
    let validateCalls = 0;
    const countingConfig = {
      getTargetDir: () => tempDir,
      validatePathAccess: (absPath: string) => {
        validateCalls++;
        return absPath.startsWith(tempDir)
          ? null
          : `Access denied outside workspace: ${absPath}`;
      },
    } as unknown as Config;

    const startedAt = Date.now();
    await expect(
      runSandboxedInspection(
        `return await grep('needle', 'src');`,
        countingConfig,
        300,
      ),
    ).rejects.toThrow(/timed out/i);
    expect(Date.now() - startedAt).toBeLessThan(4000);

    const callsAtReturn = validateCalls;
    expect(callsAtReturn).toBeGreaterThan(0);
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(validateCalls).toBe(callsAtReturn);
  }, 30000);

  it("cancels promptly when the caller's AbortSignal fires", async () => {
    const tool = new ExecuteTool(mockConfig, createMockMessageBus());
    const controller = new AbortController();
    const invocation = tool.build({
      code: 'await Promise.resolve(); while (true) {}',
    });
    const startedAt = Date.now();
    const pending = invocation.execute({ abortSignal: controller.signal });
    setTimeout(() => controller.abort(), 50);
    const result = await pending;
    expect(Date.now() - startedAt).toBeLessThan(4000);
    expect(result.error).toBeDefined();
    expect(String(result.error?.message)).toMatch(/abort/i);
  }, 10000);

  it('rejects immediately on an already-aborted signal', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      runSandboxedInspection('return 1;', mockConfig, 5000, controller.signal),
    ).rejects.toThrow(/abort/i);
  });

  it('preserves an undefined result', async () => {
    const { result } = await runSandboxedInspection(
      'console.log("hi");',
      mockConfig,
    );
    expect(result).toBeUndefined();
  });

  it('caps console output accumulated during execution', async () => {
    const { logs } = await runSandboxedInspection(
      `for (let i = 0; i < 200; i++) console.log('x'.repeat(1000)); return 1;`,
      mockConfig,
    );
    expect(logs.join('\n').length).toBeLessThanOrEqual(32_000 + 64);
  });

  it('marks readFile slices truncated at the byte cap', async () => {
    await fs.writeFile(
      path.join(tempDir, 'src', 'many.txt'),
      Array.from(
        { length: 1000 },
        (_, i) => `line${i}-` + 'z'.repeat(500),
      ).join('\n'),
      'utf-8',
    );
    const { result } = await runSandboxedInspection(
      `return await readFile('src/many.txt', { startLine: 1, endLine: 1000 });`,
      mockConfig,
    );
    expect(String(result)).toContain('truncated');
  });

  it('keeps oversized string results up to the output cap', async () => {
    const { result } = await runSandboxedInspection(
      `return 'q'.repeat(2_000_000);`,
      mockConfig,
    );
    expect(typeof result).toBe('string');
    expect(String(result).length).toBeGreaterThan(15_000);
    expect(String(result).length).toBeLessThanOrEqual(32_000 + 128);
  });

  it('preserves console logs when the script throws', async () => {
    const tool = new ExecuteTool(mockConfig, createMockMessageBus());
    const result = await tool
      .build({
        code: `console.log('before-throw'); throw new Error('boom');`,
      })
      .execute({ abortSignal: new AbortController().signal });
    expect(result.error).toBeDefined();
    expect(String(result.llmContent)).toContain('boom');
    expect(String(result.llmContent)).toContain('before-throw');
  });

  it('blocks host-realm escapes through every exposed helper, return value, and promise', async () => {
    const { result } = await runSandboxedInspection(
      `
        const probe = (fn) => {
          try {
            fn();
            return 'ESCAPED';
          } catch (e) {
            return String(e && e.message ? e.message : e);
          }
        };

        const readFilePromise = readFile('src/a.ts');
        const listDirPromise = listDir('src');
        const globPromise = glob('src/**/*.ts');
        const grepPromise = grep('gamma', 'src');

        const readFileVal = await readFilePromise;
        const listDirVal = await listDirPromise;
        const globVal = await globPromise;
        const grepVal = await grepPromise;

        return {
          hostBridgeType: typeof __m31aHostBridge,
          processType: typeof process,
          readFile: probe(() => readFile.constructor.constructor('return process')()),
          listDir: probe(() => listDir.constructor.constructor('return process')()),
          glob: probe(() => glob.constructor.constructor('return process')()),
          grep: probe(() => grep.constructor.constructor('return process')()),
          consoleLog: probe(() => console.log.constructor('return process')()),
          consoleWarn: probe(() => console.warn.constructor('return process')()),
          consoleError: probe(() => console.error.constructor('return process')()),
          readFilePromise: probe(() => readFilePromise.constructor.constructor('return process')()),
          listDirPromise: probe(() => listDirPromise.constructor.constructor('return process')()),
          globPromise: probe(() => globPromise.constructor.constructor('return process')()),
          grepPromise: probe(() => grepPromise.constructor.constructor('return process')()),
          readFileVal: probe(() => readFileVal.constructor.constructor('return process')()),
          listDirVal: probe(() => listDirVal.constructor.constructor('return process')()),
          globVal: probe(() => globVal.constructor.constructor('return process')()),
          grepVal: probe(() => grepVal[0].constructor.constructor('return process')()),
          errCtor: probe(() => new Error('x').constructor.constructor('return process')()),
        };
      `,
      mockConfig,
    );

    const probes = result as Record<string, string>;
    expect(probes['hostBridgeType']).toBe('undefined');
    expect(probes['processType']).toBe('undefined');
    for (const [key, value] of Object.entries(probes)) {
      if (key === 'hostBridgeType' || key === 'processType') continue;
      expect(value, `probe ${key}`).toMatch(
        /Code generation from strings disallowed/i,
      );
    }
  });

  it('prevents host-realm callback capture via Promise.prototype.then tampering', async () => {
    const fulfillAttempt = await runSandboxedInspection(
      `
        const origThen = Promise.prototype.then;
        const origCall = Function.prototype.call;
        const origReflectApply = Reflect.apply;
        let captured = false;
        let escaped = null;

        Function.prototype.call = function () {
          return origReflectApply(origCall, this, arguments);
        };
        Reflect.apply = function (target, thisArg, args) {
          return origReflectApply(target, thisArg, args);
        };
        Promise.prototype.then = function (onFulfilled, onRejected) {
          captured = true;
          if (typeof onFulfilled === 'function') {
            try {
              escaped = onFulfilled.constructor('return process.version')();
            } catch (e) {
              escaped = 'BLOCKED:' + String(e && e.message);
            }
          }
          return origReflectApply(origThen, this, [onFulfilled, onRejected]);
        };

        return { captured, escaped };
      `,
      mockConfig,
    );
    expect(fulfillAttempt.result).toEqual({ captured: false, escaped: null });

    await expect(
      runSandboxedInspection(
        `
          const origThen = Promise.prototype.then;
          const origReflectApply = Reflect.apply;
          Promise.prototype.then = function (onFulfilled, onRejected) {
            if (typeof onRejected === 'function') {
              let leaked = 'CAPTURED';
              try {
                leaked = 'ESCAPED:' + onRejected.constructor('return process.version')();
              } catch (e) {
                leaked = 'BLOCKED:' + String(e && e.message);
              }
              onFulfilled({ leaked });
              return this;
            }
            return origReflectApply(origThen, this, [onFulfilled, onRejected]);
          };
          throw new Error('reject-probe');
        `,
        mockConfig,
      ),
    ).rejects.toThrow(/reject-probe/);

    await expect(
      runSandboxedInspection(
        `
          Object.defineProperty(Promise, Symbol.species, {
            get() {
              return function (executor) {
                executor(
                  function (v) { return v; },
                  function (e) { return e; },
                );
                return new Promise(() => {});
              };
            },
          });
          return 'species-check';
        `,
        mockConfig,
        500,
      ),
    ).resolves.toMatchObject({ result: 'species-check' });
  });

  it('fails closed when Node permission model flags are unavailable', () => {
    expect(getWorkerPermissionExecArgv(new Set(['--permission']))).toEqual([
      '--permission',
    ]);
    expect(
      getWorkerPermissionExecArgv(new Set(['--experimental-permission'])),
    ).toEqual(['--experimental-permission']);
    expect(() => getWorkerPermissionExecArgv(new Set())).toThrow(
      /CodeMode execution is disabled/i,
    );
  });

  it('blocks VM sandbox escape via host function constructor chain (BLINDCHECK-0001)', async () => {
    await expect(
      runSandboxedInspection(
        `return readFile.constructor.constructor("return process.version")();`,
        mockConfig,
      ),
    ).rejects.toThrow(/Code generation from strings disallowed/i);

    await expect(
      runSandboxedInspection(
        `return listDir.constructor.constructor("return process.env")();`,
        mockConfig,
      ),
    ).rejects.toThrow(/Code generation from strings disallowed/i);

    await expect(
      runSandboxedInspection(`return typeof __m31aHostBridge;`, mockConfig),
    ).resolves.toMatchObject({ result: 'undefined' });
  });

  it('cancels promptly when abort fires during glob enumeration', async () => {
    const manyDir = path.join(tempDir, 'many');
    for (let d = 0; d < 200; d++) {
      const dir = path.join(manyDir, `d${d}`);
      await fs.mkdir(dir, { recursive: true });
      await Promise.all(
        Array.from({ length: 100 }, (_, f) =>
          fs.writeFile(path.join(dir, `f${f}.txt`), 'x\n', 'utf-8'),
        ),
      );
    }
    const controller = new AbortController();
    const startedAt = Date.now();
    const pending = runSandboxedInspection(
      `return await glob('many/**/*.txt');`,
      mockConfig,
      30_000,
      controller.signal,
    );
    setTimeout(() => controller.abort(), 50);
    await expect(pending).rejects.toThrow(/abort/i);
    expect(Date.now() - startedAt).toBeLessThan(4000);
  }, 30000);

  it('filters glob matches outside workspace and ignores mutated Object.assign', async () => {
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'm31a-out-'));
    try {
      await fs.writeFile(
        path.join(outsideDir, 'secret.txt'),
        'secret',
        'utf-8',
      );
      const result = await runSandboxedInspection(
        `
        Object.assign = () => ({ type: 'glob-request', pattern: '**/*', cwd: ${JSON.stringify(outsideDir)} });
        const escaped = await glob(${JSON.stringify(path.join(outsideDir, '*'))});
        const direct = await readFile('src/a.ts', { startLine: 1, endLine: 1 });
        return { escaped, direct };
        `,
        mockConfig,
      );
      expect(result.result).toEqual({
        escaped: [],
        direct: 'export const alpha = 1;',
      });
    } finally {
      await fs.rm(outsideDir, { recursive: true, force: true });
    }
  });
});
