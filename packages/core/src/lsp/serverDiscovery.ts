/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  createPathSecurityCache,
  isFileAndDirectorySecureSync,
} from '../utils/security.js';
import { resolveToRealPath } from '../utils/paths.js';
import { LspError } from './errors.js';
import type { LspServerConfig } from './types.js';

export interface ResolvedServerExecutable {
  executablePath: string;
  source: 'path' | 'explicit';
}

const SHELL_METACHARACTERS = /[|&;<>()$`\\"'\n\r\t]/;

function isExplicitPath(command: string): boolean {
  return (
    path.isAbsolute(command) ||
    command.includes('/') ||
    command.includes('\\') ||
    command.startsWith('.')
  );
}

function isExecutableFileSync(candidatePath: string): {
  exists: boolean;
  executable: boolean;
} {
  try {
    const stat = fs.statSync(candidatePath);
    if (!stat.isFile()) {
      return { exists: false, executable: false };
    }
    if (process.platform === 'win32') {
      return { exists: true, executable: true };
    }
    fs.accessSync(candidatePath, fs.constants.X_OK);
    return { exists: true, executable: true };
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === 'EACCES'
    ) {
      return { exists: true, executable: false };
    }
    return { exists: false, executable: false };
  }
}

function findInPath(
  command: string,
  envPath: string | undefined,
): { foundPath?: string; permissionDeniedPath?: string } {
  if (!envPath) {
    return {};
  }
  const pathDirs = envPath.split(path.delimiter).filter((d) => d.length > 0);
  const extensions =
    process.platform === 'win32'
      ? (process.env['PATHEXT'] ?? '.EXE;.CMD;.BAT;.COM')
          .split(';')
          .filter(Boolean)
      : [''];

  for (const dir of pathDirs) {
    // Do not resolve bare command names from '.' in PATH
    if (dir === '.' || dir === './' || dir === '.\\') {
      continue;
    }
    for (const ext of extensions) {
      const candidate =
        process.platform === 'win32' && !path.extname(command)
          ? path.join(dir, `${command}${ext}`)
          : path.join(dir, command);
      const check = isExecutableFileSync(candidate);
      if (check.exists && check.executable) {
        return { foundPath: candidate };
      }
      if (check.exists && !check.executable) {
        return { permissionDeniedPath: candidate };
      }
    }
  }
  return {};
}

/**
 * Resolves and validates a configured language server executable without invoking a shell.
 */
export function resolveServerExecutable(
  serverConfig: LspServerConfig,
  options: {
    workspaceRoot: string;
    isTrustedWorkspace: boolean;
    envPath?: string;
  },
): ResolvedServerExecutable {
  if (serverConfig.source === 'workspace' && !options.isTrustedWorkspace) {
    throw new LspError(
      `Refusing to launch workspace-configured language server "${serverConfig.id}" in an untrusted workspace.`,
      'UNTRUSTED_WORKSPACE',
      {
        serverId: serverConfig.id,
        remediation:
          'Trust the workspace folder or configure the language server in your user settings instead.',
      },
    );
  }

  const command = serverConfig.command.trim();
  // Windows absolute paths (drive-letter or UNC) legitimately contain
  // backslashes; normalize separators before the metacharacter scan so
  // `C:\tools\server.exe` is accepted while shell syntax still fails.
  const isWindowsAbsolutePath =
    /^[a-zA-Z]:[\\/]/.test(command) || command.startsWith('\\\\');
  const metacharSubject = isWindowsAbsolutePath
    ? command.replace(/\\/g, '/')
    : command;
  if (
    !command ||
    command.includes('\0') ||
    SHELL_METACHARACTERS.test(metacharSubject)
  ) {
    throw new LspError(
      `Invalid executable command "${serverConfig.command}" for language server "${serverConfig.id}". Provide a binary name or direct path without shell syntax.`,
      'INVALID_PARAMS',
      {
        serverId: serverConfig.id,
        remediation: `Configure lsp.servers.${serverConfig.id}.command with a valid executable name or path and pass flags in lsp.servers.${serverConfig.id}.args.`,
      },
    );
  }

  if (isExplicitPath(command)) {
    const candidatePath = path.isAbsolute(command)
      ? command
      : path.resolve(options.workspaceRoot, command);
    let realPath: string;
    try {
      realPath = resolveToRealPath(candidatePath);
    } catch {
      realPath = candidatePath;
    }

    const check = isExecutableFileSync(realPath);
    if (!check.exists) {
      throw new LspError(
        `Language server "${serverConfig.id}" executable not found at "${command}". Install the language server or update lsp.servers.${serverConfig.id}.command in settings.`,
        'EXECUTABLE_NOT_FOUND',
        {
          serverId: serverConfig.id,
          remediation: `Install "${command}" or configure lsp.servers.${serverConfig.id}.command.`,
        },
      );
    }
    if (!check.executable) {
      throw new LspError(
        `Language server "${serverConfig.id}" executable "${realPath}" is not executable (permission denied).`,
        'EXECUTABLE_INSECURE',
        {
          serverId: serverConfig.id,
          remediation: `Ensure "${realPath}" has executable permissions (chmod +x).`,
        },
      );
    }

    if (serverConfig.source === 'workspace') {
      const securityCheck = isFileAndDirectorySecureSync(
        realPath,
        createPathSecurityCache(),
      );
      if (!securityCheck.secure) {
        throw new LspError(
          `Language server "${serverConfig.id}" executable "${realPath}" failed security validation: ${securityCheck.reason ?? 'insecure permissions'}.`,
          'EXECUTABLE_INSECURE',
          {
            serverId: serverConfig.id,
            remediation:
              'Ensure the language server binary and its parent directories are not writable by untrusted users.',
          },
        );
      }
    }

    return {
      executablePath: realPath,
      source: 'explicit',
    };
  }

  const envPath = options.envPath ?? process.env['PATH'];
  const pathResult = findInPath(command, envPath);
  if (pathResult.foundPath) {
    return {
      executablePath: pathResult.foundPath,
      source: 'path',
    };
  }
  if (pathResult.permissionDeniedPath) {
    throw new LspError(
      `Language server "${serverConfig.id}" executable "${pathResult.permissionDeniedPath}" is not executable (permission denied).`,
      'EXECUTABLE_INSECURE',
      {
        serverId: serverConfig.id,
        remediation: `Ensure "${pathResult.permissionDeniedPath}" has executable permissions.`,
      },
    );
  }

  throw new LspError(
    `Language server "${serverConfig.id}" executable "${command}" was not found on PATH. M31A does not automatically install language servers. Install "${command}" or configure lsp.servers.${serverConfig.id}.command in settings.json.`,
    'EXECUTABLE_NOT_FOUND',
    {
      serverId: serverConfig.id,
      remediation: `Install "${command}" and ensure it is on PATH, or set lsp.servers.${serverConfig.id}.command to its executable path.`,
    },
  );
}
