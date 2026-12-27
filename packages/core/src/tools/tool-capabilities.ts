import type { Config } from '../config/config.js';
import {
  getFileSystemCapabilities,
  type FileSystemService,
} from '../services/fileSystemService.js';
import { NoopSandboxManager } from '../services/sandboxManager.js';
import { GLOB_TOOL_NAME, GREP_TOOL_NAME, LS_TOOL_NAME } from './tool-names.js';

/**
 * Returns true when the config uses a real (non-noop) sandbox manager capable
 * of confining CLI subprocess execution.
 */
export function hasActiveSandboxManager(
  config: Partial<Pick<Config, 'sandboxManager'>> | undefined,
): boolean {
  const manager = config?.sandboxManager;
  return Boolean(manager) && !(manager instanceof NoopSandboxManager);
}

/**
 * Resolves the workspace directories that should be checked for discovery
 * tool capabilities. Falls back to `[config.getTargetDir()]` when workspace
 * context is absent (e.g. minimal unit-test mocks).
 */
export function getCapabilityCheckDirectories(
  config: Partial<Pick<Config, 'getTargetDir' | 'getWorkspaceContext'>>,
): string[] {
  if (typeof config.getWorkspaceContext === 'function') {
    const workspaceContext = config.getWorkspaceContext();
    if (
      workspaceContext &&
      typeof workspaceContext.getDirectories === 'function'
    ) {
      const dirs = workspaceContext.getDirectories();
      if (dirs.length > 0) {
        return [...dirs];
      }
    }
  }
  if (typeof config.getTargetDir === 'function') {
    const targetDir = config.getTargetDir();
    if (targetDir) {
      return [targetDir];
    }
  }
  return [];
}

/**
 * Returns true when CLI search commands (`rg`, `git grep`, `grep`) may execute
 * safely against the configured filesystem backend without bypassing it to the
 * host filesystem.
 */
export function canExecuteCliSearchOnBackend(
  config: Partial<Pick<Config, 'sandboxManager'>>,
  fsService: FileSystemService,
  directory: string,
): boolean {
  const caps = getFileSystemCapabilities(fsService, directory);
  return caps.execute || hasActiveSandboxManager(config);
}

/**
 * Determines whether a built-in discovery tool is actually usable with the
 * currently configured filesystem backend across all workspace directories.
 *
 * Returns `true` when the config object does not expose filesystem services
 * (e.g. minimal unit-test doubles) so existing non-filesystem tests remain
 * unaffected.
 */
export function isToolSupportedByFileSystemBackend(
  config: Partial<
    Pick<
      Config,
      | 'getFileSystemService'
      | 'getTargetDir'
      | 'getWorkspaceContext'
      | 'sandboxManager'
    >
  >,
  toolName: string,
  toolClassName?: string,
): boolean {
  if (
    toolName !== GLOB_TOOL_NAME &&
    toolName !== LS_TOOL_NAME &&
    toolName !== GREP_TOOL_NAME
  ) {
    return true;
  }

  if (typeof config.getFileSystemService !== 'function') {
    return true;
  }
  const fsService = config.getFileSystemService();
  if (!fsService) {
    return true;
  }

  const dirs = getCapabilityCheckDirectories(config);
  if (dirs.length === 0) {
    return true;
  }

  if (toolName === GLOB_TOOL_NAME) {
    return dirs.every((dir) => {
      const caps = getFileSystemCapabilities(fsService, dir);
      return caps.glob && typeof fsService.glob === 'function';
    });
  }

  if (toolName === LS_TOOL_NAME) {
    return dirs.every((dir) => {
      const caps = getFileSystemCapabilities(fsService, dir);
      return (
        caps.stat &&
        caps.readdir &&
        typeof fsService.stat === 'function' &&
        typeof fsService.readDir === 'function'
      );
    });
  }

  if (toolName === GREP_TOOL_NAME) {
    if (toolClassName === 'RipGrepTool') {
      return dirs.every((dir) =>
        canExecuteCliSearchOnBackend(config, fsService, dir),
      );
    }
    return dirs.every((dir) => {
      if (canExecuteCliSearchOnBackend(config, fsService, dir)) {
        return true;
      }
      const caps = getFileSystemCapabilities(fsService, dir);
      return caps.glob && typeof fsService.glob === 'function';
    });
  }

  return true;
}
