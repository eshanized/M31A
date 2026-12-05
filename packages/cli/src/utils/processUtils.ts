import { runExitCleanup } from './cleanup.js';
import { waitForUpdateCompletion } from './handleAutoUpdate.js';
import { RELAUNCH_EXIT_CODE } from './supervisorUtils.js';

export {
  FORWARDED_SIGNALS,
  setupSignalForwarding,
  handleChildProcessClose,
  RELAUNCH_EXIT_CODE,
  type ProcessWithSea,
  isStandardSea,
  getScriptArgs,
  isSeaEnvironment,
  getSpawnConfig,
} from './supervisorUtils.js';

/**
 * Exits the process with a special code to signal that the parent process should relaunch it.
 */
let isRelaunching = false;

/** @internal only for testing */
export function _resetRelaunchStateForTesting(): void {
  isRelaunching = false;
}

const initialProcessSend = process.send;

export function isIPCAvailable(): boolean {
  return (
    typeof process.send === 'function' &&
    (!process.env['VITEST'] ||
      process.send !== initialProcessSend ||
      'mock' in process.send)
  );
}

export async function relaunchApp(options?: {
  overrideAuthType?: string;
}): Promise<void> {
  if (isRelaunching) return;
  isRelaunching = true;
  await waitForUpdateCompletion();

  if (isIPCAvailable() && options?.overrideAuthType) {
    await new Promise<void>((resolve) => {
      let resolved = false;
      const done = () => {
        if (!resolved) {
          resolved = true;
          resolve();
        }
      };
      const timeout = setTimeout(done, 500);
      try {
        process.send!(
          {
            type: 'auth-selected-type',
            authType: options.overrideAuthType,
          },
          () => {
            clearTimeout(timeout);
            done();
          },
        );
      } catch {
        clearTimeout(timeout);
        done();
      }
    });
  }

  await runExitCleanup();

  process.exit(RELAUNCH_EXIT_CODE);
}
