import { type InProcessChecker, AllowedPathChecker } from './built-in.js';
import { InProcessCheckerType } from '../policy/types.js';

import { ConsecaSafetyChecker } from './conseca/conseca.js';
import { PlanModeCommandGuard } from './plan-mode-command-guard.js';

/**
 * Registry for managing safety checker resolution.
 */
export class CheckerRegistry {
  private static BUILT_IN_IN_PROCESS_CHECKERS:
    | Map<string, InProcessChecker>
    | undefined;

  private static getBuiltInInProcessCheckers(): Map<string, InProcessChecker> {
    if (!CheckerRegistry.BUILT_IN_IN_PROCESS_CHECKERS) {
      CheckerRegistry.BUILT_IN_IN_PROCESS_CHECKERS = new Map<
        string,
        InProcessChecker
      >([
        [InProcessCheckerType.ALLOWED_PATH, new AllowedPathChecker()],
        [InProcessCheckerType.CONSECA, ConsecaSafetyChecker.getInstance()],
        [
          InProcessCheckerType.PLAN_MODE_COMMAND_GUARD,
          new PlanModeCommandGuard(),
        ],
      ]);
    }
    return CheckerRegistry.BUILT_IN_IN_PROCESS_CHECKERS;
  }

  // Regex to validate checker names (alphanumeric and hyphens only)
  private static readonly VALID_NAME_PATTERN = /^[a-z0-9-]+$/;

  /**
   * Resolves an in-process checker name to a checker instance.
   */
  resolveInProcess(name: string): InProcessChecker {
    if (!CheckerRegistry.isValidCheckerName(name)) {
      throw new Error(`Invalid checker name "${name}".`);
    }

    const checker = CheckerRegistry.getBuiltInInProcessCheckers().get(name);
    if (checker) {
      return checker;
    }

    throw new Error(
      `Unknown in-process checker "${name}". Available: ${Array.from(
        CheckerRegistry.getBuiltInInProcessCheckers().keys(),
      ).join(', ')}`,
    );
  }

  private static isValidCheckerName(name: string): boolean {
    return this.VALID_NAME_PATTERN.test(name) && !name.includes('..');
  }

  static getBuiltInCheckers(): string[] {
    return Array.from(this.getBuiltInInProcessCheckers().keys());
  }
}
