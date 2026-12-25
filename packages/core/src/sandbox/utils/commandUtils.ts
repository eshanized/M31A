import { type SandboxRequest } from '../../services/sandboxManager.js';
import {
  getCommandRoots,
  getCommandRootsAsync,
  isDefaultGetCommandRoots,
  hasUnresolvedShellExpansion,
  initializeShellParsers,
  parseCommandDetailsAsync,
  REDIRECTION_NAMES,
  splitCommands,
  splitCommandsAsync,
  isDefaultSplitCommands,
  stripShellWrapper,
} from '../../utils/shell-utils.js';
import { runWithCommandParseCache } from '../../utils/shell-parse-cache.js';
import { isKnownSafeCommand } from './commandSafety.js';
import { parse as shellParse } from 'shell-quote';
import path from 'node:path';

export async function isStrictlyApproved(
  req: SandboxRequest,
  approvedTools?: string[],
): Promise<boolean> {
  if (!approvedTools || approvedTools.length === 0) {
    return false;
  }

  return runWithCommandParseCache(async () => {
    // Fail closed: parser errors, initialization/runtime failures,
    // aborted/rejected asynchronous parses, empty input, and partial
    // parses must never be treated as an approved command. Approval
    // requires an explicit successful parse whose executable details are
    // fully accounted for by the roots and pipeline segments below.
    try {
      await initializeShellParsers();

      const fullCmd = [req.command, ...req.args].join(' ');
      const stripped = stripShellWrapper(fullCmd);
      if (!stripped.trim()) return false;

      const parsed = await parseCommandDetailsAsync(
        stripped,
        undefined,
        undefined,
        { allowBashFallback: false },
      );
      // Parser-level completeness (#326): roots/pipeline length checks
      // derive from the same parse and cannot detect equal truncation of
      // every derivation, so require the parser's own completeness
      // evidence; missing evidence fails closed.
      if (!parsed || parsed.hasError || parsed.isComplete !== true)
        return false;
      const executableDetails = parsed.details.filter(
        (detail) => !REDIRECTION_NAMES.has(detail.name),
      );
      if (executableDetails.length === 0) return false;

      const roots = isDefaultGetCommandRoots(getCommandRoots)
        ? await getCommandRootsAsync(stripped, undefined, undefined, {
            allowBashFallback: false,
          })
        : getCommandRoots(stripped, undefined, {
            allowBashFallback: false,
          });
      if (roots.length === 0) return false;
      if (roots.length !== executableDetails.length) return false;

      const allRootsApproved = roots.every((root) =>
        approvedTools.includes(root),
      );
      if (allRootsApproved) {
        return true;
      }

      // The read-only classifier can't vouch for arguments that bash rewrites
      // before the command runs.
      if (hasUnresolvedShellExpansion(stripped)) {
        return false;
      }

      const pipelineCommands = isDefaultSplitCommands(splitCommands)
        ? await splitCommandsAsync(stripped, undefined, undefined, {
            allowBashFallback: false,
          })
        : splitCommands(stripped, undefined, {
            allowBashFallback: false,
          });
      if (pipelineCommands.length === 0) return false;
      if (pipelineCommands.length !== executableDetails.length) return false;

      for (const cmdString of pipelineCommands) {
        if (!cmdString.trim()) return false;
        let parsedArgs: string[];
        try {
          parsedArgs = shellParse(cmdString).map(String);
        } catch {
          return false;
        }
        if (parsedArgs.length === 0) return false;
        if (!isKnownSafeCommand(parsedArgs)) {
          return false;
        }
      }

      return true;
    } catch {
      return false;
    }
  });
}

export async function getCommandName(req: SandboxRequest): Promise<string> {
  await initializeShellParsers();
  const fullCmd = [req.command, ...req.args].join(' ');
  const stripped = stripShellWrapper(fullCmd);
  const computedRoots = isDefaultGetCommandRoots(getCommandRoots)
    ? await getCommandRootsAsync(stripped)
    : getCommandRoots(stripped);
  const roots = computedRoots.filter((r) => r !== 'shopt' && r !== 'set');
  if (roots.length > 0) {
    return roots[0];
  }
  return path.basename(req.command);
}

export function verifySandboxOverrides(
  allowOverrides: boolean,
  policy: SandboxRequest['policy'],
) {
  if (!allowOverrides) {
    if (
      policy?.networkAccess ||
      policy?.allowedPaths?.length ||
      policy?.additionalPermissions?.network ||
      policy?.additionalPermissions?.fileSystem?.read?.length ||
      policy?.additionalPermissions?.fileSystem?.write?.length
    ) {
      throw new Error(
        'Sandbox request rejected: Cannot override readonly/network/filesystem restrictions in Plan mode.',
      );
    }
  }
}
