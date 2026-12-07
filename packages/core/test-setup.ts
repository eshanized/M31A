// Unset NO_COLOR environment variable to ensure consistent theme behavior between local and CI test runs
if (process.env.NO_COLOR !== undefined) {
  delete process.env.NO_COLOR;
}

import { setSimulate429 } from './src/utils/testUtils.js';
import { vi, beforeEach, afterEach } from 'vitest';
import { format } from 'node:util';
import { coreEvents } from './src/utils/events.js';

// Increase max listeners to avoid warnings in large test suites
coreEvents.setMaxListeners(100);

// Disable 429 simulation globally for all tests
setSimulate429(false);

const VITEST_MISSING_EXPORT_RE = /\[vitest\] No ".*" export is defined/;
let vitestMockErrors: string[] = [];
let originalConsoleError: typeof console.error | undefined;
let originalConsoleWarn: typeof console.warn | undefined;
let originalConsoleLog: typeof console.log | undefined;
let originalConsoleDebug: typeof console.debug | undefined;

function recordVitestMockError(args: unknown[]): void {
  const hasVitestMockError = args.some((arg) => {
    if (arg instanceof Error) {
      return VITEST_MISSING_EXPORT_RE.test(arg.message);
    }
    return typeof arg === 'string' && VITEST_MISSING_EXPORT_RE.test(arg);
  });
  if (hasVitestMockError) {
    vitestMockErrors.push(format(...args));
  }
}

beforeEach(() => {
  vitestMockErrors = [];
  originalConsoleError = console.error;
  originalConsoleWarn = console.warn;
  originalConsoleLog = console.log;
  originalConsoleDebug = console.debug;

  console.error = (...args: unknown[]) => {
    recordVitestMockError(args);
    originalConsoleError?.(...args);
  };
  console.warn = (...args: unknown[]) => {
    recordVitestMockError(args);
    originalConsoleWarn?.(...args);
  };
  console.log = (...args: unknown[]) => {
    recordVitestMockError(args);
    originalConsoleLog?.(...args);
  };
  console.debug = (...args: unknown[]) => {
    recordVitestMockError(args);
    originalConsoleDebug?.(...args);
  };
});

afterEach(() => {
  if (originalConsoleError) {
    console.error = originalConsoleError;
    originalConsoleError = undefined;
  }
  if (originalConsoleWarn) {
    console.warn = originalConsoleWarn;
    originalConsoleWarn = undefined;
  }
  if (originalConsoleLog) {
    console.log = originalConsoleLog;
    originalConsoleLog = undefined;
  }
  if (originalConsoleDebug) {
    console.debug = originalConsoleDebug;
    originalConsoleDebug = undefined;
  }

  vi.unstubAllEnvs();

  if (vitestMockErrors.length > 0) {
    throw new Error(
      `Failing test due to Vitest mock export errors:\n${vitestMockErrors[0]}`,
    );
  }
});

// Default mocks for Storage and ProjectRegistry to prevent disk access in most tests.
// These can be overridden in specific tests using vi.unmock().

vi.mock('./src/config/projectRegistry.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('./src/config/projectRegistry.js')>();
  actual.ProjectRegistry.prototype.initialize = vi.fn(() =>
    Promise.resolve(undefined),
  );
  actual.ProjectRegistry.prototype.getShortId = vi.fn(() =>
    Promise.resolve('project-slug'),
  );
  return actual;
});

vi.mock('./src/config/storageMigration.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('./src/config/storageMigration.js')>();
  actual.StorageMigration.migrateDirectory = vi.fn(() =>
    Promise.resolve(undefined),
  );
  return actual;
});

vi.mock('./src/config/storage.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('./src/config/storage.js')>();
  actual.Storage.prototype.initialize = vi.fn(() => Promise.resolve(undefined));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (actual.Storage.prototype as any).getProjectIdentifier = vi.fn(
    () => 'project-slug',
  );
  return actual;
});
