import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  type SandboxManager,
  type SandboxRequest,
  type SandboxedCommand,
  type SandboxPermissions,
  type GlobalSandboxOptions,
  type ParsedSandboxDenial,
  GOVERNANCE_FILES,
  resolveSandboxPaths,
} from '../../services/sandboxManager.js';
import { assertValidPathString } from '../../utils/paths.js';
import { isErrnoException } from '../utils/fsUtils.js';
import type { ShellExecutionResult } from '../../services/shellExecutionService.js';
import {
  sanitizeEnvironment,
  getSecureSanitizationConfig,
} from '../../services/environmentSanitization.js';
import { buildSeatbeltProfile } from './seatbeltArgsBuilder.js';
import {
  initializeShellParsers,
  getCommandRoots,
  stripShellWrapper,
} from '../../utils/shell-utils.js';
import {
  isKnownSafeCommand,
  isDangerousCommand,
} from '../utils/commandSafety.js';
import {
  verifySandboxOverrides,
  getCommandName as getFullCommandName,
  isStrictlyApproved,
} from '../utils/commandUtils.js';
import {
  parsePosixSandboxDenials,
  createSandboxDenialCache,
  type SandboxDenialCache,
} from '../utils/sandboxDenialUtils.js';
import { handleReadWriteCommands } from '../utils/sandboxReadWriteUtils.js';
import { getSandboxNodeExecutable } from '../utils/sandboxGlob.js';

/**
 * Ensures a file or directory exists.
 */
function touch(filePath: string, isDirectory: boolean): void {
  assertValidPathString(filePath);
  try {
    // If it exists (even as a broken symlink), do nothing
    fs.lstatSync(filePath);
    return;
  } catch (e: unknown) {
    if (isErrnoException(e) && e.code !== 'ENOENT') {
      throw e;
    }
  }

  if (isDirectory) {
    fs.mkdirSync(filePath, { recursive: true });
  } else {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.closeSync(fs.openSync(filePath, 'a'));
  }
}

export class MacOsSandboxManager implements SandboxManager {
  private readonly denialCache: SandboxDenialCache = createSandboxDenialCache();
  private governanceFilesInitialized = false;

  constructor(private readonly options: GlobalSandboxOptions) {}

  private ensureGovernanceFilesExist(workspace: string): void {
    if (this.governanceFilesInitialized) return;

    // These must exist on the host before running the sandbox to ensure they are protected.
    for (const file of GOVERNANCE_FILES) {
      const filePath = path.join(workspace, file.path);
      touch(filePath, file.isDirectory);
    }

    this.governanceFilesInitialized = true;
  }

  isKnownSafeCommand(args: string[], cwd?: string): boolean {
    const effectiveCwd = cwd ?? this.options.workspace;
    return isKnownSafeCommand(args, effectiveCwd, this.options.workspace);
  }

  isDangerousCommand(args: string[], cwd?: string): boolean {
    const effectiveCwd = cwd ?? this.options.workspace;
    return isDangerousCommand(args, effectiveCwd, this.options.workspace);
  }

  parseDenials(result: ShellExecutionResult): ParsedSandboxDenial | undefined {
    return parsePosixSandboxDenials(result, this.denialCache);
  }

  getWorkspace(): string {
    return this.options.workspace;
  }

  getOptions(): GlobalSandboxOptions {
    return this.options;
  }

  supportsVirtualCommand(command: string): boolean {
    if (command === '__read' || command === '__write') {
      return true;
    }
    if (
      command === '__glob' ||
      command === '__stat' ||
      command === '__lstat' ||
      command === '__readdir'
    ) {
      return getSandboxNodeExecutable() !== undefined;
    }
    return false;
  }

  async prepareCommand(req: SandboxRequest): Promise<SandboxedCommand> {
    await initializeShellParsers();
    const sanitizationConfig = getSecureSanitizationConfig(
      req.policy?.sanitizationConfig,
    );

    const sanitizedEnv = sanitizeEnvironment(req.env, sanitizationConfig);

    const isReadonlyMode = this.options.modeConfig?.readonly ?? true;
    const allowOverrides = this.options.modeConfig?.allowOverrides ?? true;

    // Reject override attempts in plan mode
    verifySandboxOverrides(allowOverrides, req.policy);

    let command = req.command;
    let args = req.args;
    const isReadOnlyVirtual =
      req.command === '__glob' ||
      req.command === '__stat' ||
      req.command === '__lstat' ||
      req.command === '__readdir';

    // Translate virtual commands for sandboxed file system access
    if (command === '__read') {
      command = '/bin/cat';
    } else if (command === '__write') {
      command = '/bin/sh';
      args = ['-c', 'cat > "$1"', '_', ...args];
    }

    const currentReq = { ...req, command, args };

    // If not in readonly mode OR it's a strictly approved pipeline, allow workspace writes
    const isApproved =
      !isReadOnlyVirtual && allowOverrides
        ? await isStrictlyApproved(
            currentReq,
            this.options.modeConfig?.approvedTools,
          )
        : false;

    const isYolo = this.options.modeConfig?.yolo ?? false;
    const workspaceWrite =
      !isReadOnlyVirtual && (!isReadonlyMode || isApproved || isYolo);
    const defaultNetwork =
      !isReadOnlyVirtual &&
      (this.options.modeConfig?.network || req.policy?.networkAccess || isYolo);

    // Fetch persistent approvals for this command
    const commandName = isReadOnlyVirtual
      ? req.command
      : await getFullCommandName(currentReq);
    const persistentPermissions =
      !isReadOnlyVirtual && allowOverrides
        ? this.options.policyManager?.getCommandPermissions(commandName)
        : undefined;

    const mergedAdditional: SandboxPermissions = {
      fileSystem: {
        read: [
          ...(persistentPermissions?.fileSystem?.read ?? []),
          ...(req.policy?.additionalPermissions?.fileSystem?.read ?? []),
        ],
        write: isReadOnlyVirtual
          ? []
          : [
              ...(persistentPermissions?.fileSystem?.write ?? []),
              ...(req.policy?.additionalPermissions?.fileSystem?.write ?? []),
            ],
      },
      network: isReadOnlyVirtual
        ? false
        : defaultNetwork ||
          persistentPermissions?.network ||
          req.policy?.additionalPermissions?.network ||
          false,
    };

    // If the workspace is writable and we're running a git command,
    // automatically allow write access to the .git directory.
    if (!isReadOnlyVirtual) {
      const fullCmd = [command, ...args].join(' ');
      const stripped = stripShellWrapper(fullCmd);
      const roots = getCommandRoots(stripped).filter(
        (r) => r !== 'shopt' && r !== 'set',
      );
      const isGitCommand = roots.includes('git');

      if (workspaceWrite && isGitCommand) {
        const gitDir = path.join(this.options.workspace, '.git');
        if (!mergedAdditional.fileSystem!.write!.includes(gitDir)) {
          mergedAdditional.fileSystem!.write!.push(gitDir);
        }
      }
    }

    const { command: finalCommand, args: finalArgs } = handleReadWriteCommands(
      req,
      mergedAdditional,
      this.options.workspace,
      [
        ...(req.policy?.allowedPaths || []),
        ...(this.options.includeDirectories || []),
      ],
      req.policy?.additionalPermissions?.fileSystem?.read || [],
    );

    const resolvedPaths = await resolveSandboxPaths(
      this.options,
      req,
      mergedAdditional,
    );

    // Protect sensitive credential paths under $HOME unless explicitly allowed
    // or if the workspace itself lives inside one of them (parity with Linux/Windows).
    const userHome = os.homedir();
    const sensitiveHomeRelative = [
      '.ssh',
      '.aws',
      '.gnupg',
      '.kube',
      '.netrc',
      '.git-credentials',
      '.npmrc',
      '.pypirc',
      '.azure',
      path.join('.config', 'gh'),
      path.join('.config', 'gcloud'),
      path.join('.docker', 'config.json'),
    ];
    const explicitAllows = new Set([
      resolvedPaths.workspace.original,
      resolvedPaths.workspace.resolved,
      ...resolvedPaths.policyAllowed,
      ...resolvedPaths.policyRead,
      ...resolvedPaths.policyWrite,
      ...resolvedPaths.globalIncludes,
    ]);
    for (const rel of sensitiveHomeRelative) {
      const candidate = path.join(userHome, rel);
      const isAllowed =
        explicitAllows.has(candidate) ||
        resolvedPaths.workspace.original.startsWith(`${candidate}/`) ||
        resolvedPaths.workspace.resolved.startsWith(`${candidate}/`);
      if (
        !isAllowed &&
        fs.existsSync(candidate) &&
        !resolvedPaths.forbidden.includes(candidate)
      ) {
        resolvedPaths.forbidden.push(candidate);
      }
    }

    this.ensureGovernanceFilesExist(resolvedPaths.workspace.resolved);

    const sandboxArgs = buildSeatbeltProfile({
      resolvedPaths,
      networkAccess: mergedAdditional.network,
      workspaceWrite,
    });

    const tempFile = this.writeProfileToTempFile(sandboxArgs);

    return {
      program: '/usr/bin/sandbox-exec',
      args: ['-f', tempFile, '--', finalCommand, ...finalArgs],
      env: sanitizedEnv,
      cwd: req.cwd,
      cleanup: () => {
        try {
          fs.unlinkSync(tempFile);
        } catch {
          // Ignore cleanup errors
        }
      },
    };
  }

  private writeProfileToTempFile(profile: string): string {
    const tempFile = path.join(
      os.tmpdir(),
      `m31a-seatbelt-${Date.now()}-${Math.random().toString(36).slice(2)}.sb`,
    );
    fs.writeFileSync(tempFile, profile, { mode: 0o600 });
    return tempFile;
  }
}
