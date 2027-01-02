import * as path from 'node:path';
import {
  type SandboxPermissions,
  type SandboxRequest,
} from '../../services/sandboxManager.js';
import { isValidPathString } from '../../utils/paths.js';
import {
  getSandboxNodeExecutable,
  SANDBOX_GLOB_SCRIPT,
  SANDBOX_READDIR_SCRIPT,
  SANDBOX_STAT_SCRIPT,
} from './sandboxGlob.js';

/**
 * Validates if the requested paths are within the allowed workspace or allowed paths.
 */
function validatePaths(
  paths: string[],
  workspace: string,
  allowedPaths: string[],
): boolean {
  for (const p of paths) {
    if (!isValidPathString(p)) {
      return false; // Reject malicious paths
    }
    const resolvedPath = path.resolve(p);
    const resolvedWorkspace = path.resolve(workspace);
    const isInsideWorkspace =
      resolvedPath.startsWith(resolvedWorkspace + path.sep) ||
      resolvedPath === resolvedWorkspace;

    let isInsideAllowed = false;
    for (const allowed of allowedPaths) {
      const resolvedAllowed = path.resolve(allowed);
      if (
        resolvedPath.startsWith(resolvedAllowed + path.sep) ||
        resolvedPath === resolvedAllowed
      ) {
        isInsideAllowed = true;
        break;
      }
    }

    if (!isInsideWorkspace && !isInsideAllowed) {
      return false; // Path traversal or unauthorized access attempt
    }
  }
  return true;
}

export function handleReadWriteCommands(
  req: SandboxRequest,
  mergedAdditional: SandboxPermissions,
  workspace: string,
  allowedPaths: string[] = [],
  allowedReadPaths: string[] = [],
): { command: string; args: string[] } {
  let finalCommand = req.command;
  let finalArgs = req.args;
  const readAllowedPaths = [...allowedPaths, ...allowedReadPaths];

  if (req.command === '__read') {
    finalCommand = '/bin/cat';
    if (req.args.length > 0) {
      if (validatePaths(req.args, workspace, readAllowedPaths)) {
        mergedAdditional.fileSystem!.read!.push(...req.args);
      } else {
        throw new Error(
          `Sandbox Error: Path traversal or unauthorized access attempt detected in __read: ${req.args.join(', ')}`,
        );
      }
    }
  } else if (req.command === '__write') {
    finalCommand = '/bin/sh';
    finalArgs = ['-c', 'tee -- "$@" > /dev/null', '_', ...req.args];
    if (req.args.length > 0) {
      if (validatePaths(req.args, workspace, allowedPaths)) {
        mergedAdditional.fileSystem!.write!.push(...req.args);
      } else {
        throw new Error(
          `Sandbox Error: Path traversal or unauthorized access attempt detected in __write: ${req.args.join(', ')}`,
        );
      }
    }
  } else if (req.command === '__glob') {
    if (
      req.args.length !== 1 ||
      !validatePaths(req.args, workspace, readAllowedPaths)
    ) {
      throw new Error(
        `Sandbox Error: Path traversal or unauthorized access attempt detected in __glob: ${req.args.join(', ')}`,
      );
    }
    const nodeExecutable = getSandboxNodeExecutable();
    if (!nodeExecutable) {
      throw new Error(
        'Sandbox Error: Node.js runtime is unavailable for sandbox-native glob discovery.',
      );
    }
    mergedAdditional.fileSystem!.read!.push(req.args[0]);
    finalCommand = nodeExecutable;
    finalArgs = ['-e', SANDBOX_GLOB_SCRIPT];
  } else if (req.command === '__stat' || req.command === '__lstat') {
    if (
      req.args.length !== 1 ||
      !validatePaths(req.args, workspace, readAllowedPaths)
    ) {
      throw new Error(
        `Sandbox Error: Path traversal or unauthorized access attempt detected in ${req.command}: ${req.args.join(', ')}`,
      );
    }
    const nodeExecutable = getSandboxNodeExecutable();
    if (!nodeExecutable) {
      throw new Error(
        `Sandbox Error: Node.js runtime is unavailable for sandbox-native ${req.command}.`,
      );
    }
    mergedAdditional.fileSystem!.read!.push(req.args[0]);
    finalCommand = nodeExecutable;
    finalArgs = [
      '-e',
      SANDBOX_STAT_SCRIPT,
      req.args[0],
      req.command === '__lstat' ? 'lstat' : 'stat',
    ];
  } else if (req.command === '__readdir') {
    if (
      req.args.length !== 1 ||
      !validatePaths(req.args, workspace, readAllowedPaths)
    ) {
      throw new Error(
        `Sandbox Error: Path traversal or unauthorized access attempt detected in __readdir: ${req.args.join(', ')}`,
      );
    }
    const nodeExecutable = getSandboxNodeExecutable();
    if (!nodeExecutable) {
      throw new Error(
        'Sandbox Error: Node.js runtime is unavailable for sandbox-native __readdir.',
      );
    }
    mergedAdditional.fileSystem!.read!.push(req.args[0]);
    finalCommand = nodeExecutable;
    finalArgs = ['-e', SANDBOX_READDIR_SCRIPT, req.args[0]];
  }

  return { command: finalCommand, args: finalArgs };
}
