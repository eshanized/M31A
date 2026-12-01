import * as child_process from 'node:child_process';
import * as process from 'node:process';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { IDE_DEFINITIONS, type IdeInfo } from './detect-ide.js';
import { M31A_COMPANION_EXTENSION_NAME } from './constants.js';
import { homedir } from '../utils/paths.js';
import { quoteCmdArg } from '../utils/editor.js';

const VSIX_FILENAME = 'm31a-vscode-ide-companion.vsix';
const MARKETPLACE_EXTENSION_ID = 'eshanized.m31a-ide-companion';

function isExistingFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath)?.isFile() === true;
  } catch {
    return false;
  }
}

export function findLocalCompanionVsixPath(): string | null {
  const envOverride = process.env['M31A_VSCODE_COMPANION_VSIX'];
  if (envOverride && isExistingFile(envOverride)) {
    return envOverride;
  }

  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(currentDir, 'vscode-ide-companion', VSIX_FILENAME),
    path.resolve(currentDir, '..', 'vscode-ide-companion', VSIX_FILENAME),
    path.resolve(currentDir, '../../../vscode-ide-companion', VSIX_FILENAME),
    path.resolve(currentDir, '../../../../vscode-ide-companion', VSIX_FILENAME),
    path.resolve(
      process.cwd(),
      'bundle',
      'vscode-ide-companion',
      VSIX_FILENAME,
    ),
    path.resolve(
      process.cwd(),
      'packages',
      'vscode-ide-companion',
      VSIX_FILENAME,
    ),
  ];

  for (const candidate of candidates) {
    if (isExistingFile(candidate)) {
      return candidate;
    }
  }
  return null;
}

function getExtensionInstallTarget(): string {
  return findLocalCompanionVsixPath() ?? MARKETPLACE_EXTENSION_ID;
}

export interface IdeInstaller {
  install(): Promise<InstallResult>;
}

export interface InstallResult {
  success: boolean;
  message: string;
}

async function findCommand(
  command: string,
  platform: NodeJS.Platform = process.platform,
): Promise<string | null> {
  // 1. Check PATH first.
  try {
    if (platform === 'win32') {
      const result = child_process
        .execSync(`where.exe ${command}`)
        .toString()
        .trim();
      // `where.exe` can return multiple paths. Return the first one.
      const firstPath = result.split(/\r?\n/)[0];
      if (firstPath) {
        return firstPath;
      }
    } else {
      child_process.execSync(`command -v ${command}`, {
        stdio: 'ignore',
      });
      return command;
    }
  } catch {
    // Not in PATH, continue to check common locations.
  }

  // 2. Check common installation locations.
  const locations: string[] = [];
  const homeDir = homedir();

  interface AppConfigEntry {
    mac?: { appName: string; supportDirName: string };
    win?: { appName: string; appBinary: string };
    linux?: { appBinary: string };
  }

  interface AppConfigs {
    code: AppConfigEntry;
    positron: AppConfigEntry;
  }

  const appConfigs: AppConfigs = {
    code: {
      mac: { appName: 'Visual Studio Code', supportDirName: 'Code' },
      win: { appName: 'Microsoft VS Code', appBinary: 'code.cmd' },
      linux: { appBinary: 'code' },
    },
    positron: {
      mac: { appName: 'Positron', supportDirName: 'Positron' },
      win: { appName: 'Positron', appBinary: 'positron.cmd' },
      linux: { appBinary: 'positron' },
    },
  };

  type AppName = keyof typeof appConfigs;
  let appname: AppName | undefined;

  if (command === 'code' || command === 'code.cmd') {
    appname = 'code';
  } else if (command === 'positron' || command === 'positron.cmd') {
    appname = 'positron';
  }

  if (appname) {
    if (platform === 'darwin') {
      // macOS
      const macConfig = appConfigs[appname].mac;
      if (macConfig) {
        locations.push(
          `/Applications/${macConfig.appName}.app/Contents/Resources/app/bin/${appname}`,
          path.join(
            homeDir,
            `Library/Application Support/${macConfig.supportDirName}/bin/${appname}`,
          ),
        );
      }
    } else if (platform === 'linux') {
      // Linux
      const linuxConfig = appConfigs[appname]?.linux;
      if (linuxConfig) {
        locations.push(
          `/usr/share/${linuxConfig.appBinary}/bin/${linuxConfig.appBinary}`,
          `/snap/bin/${linuxConfig.appBinary}`,
          path.join(
            homeDir,
            `.local/share/${linuxConfig.appBinary}/bin/${linuxConfig.appBinary}`,
          ),
        );
      }
    } else if (platform === 'win32') {
      // Windows
      const winConfig = appConfigs[appname].win;
      if (winConfig) {
        const winAppName = winConfig.appName;
        locations.push(
          path.join(
            process.env['ProgramFiles'] || 'C:\\Program Files',
            winAppName,
            'bin',
            winConfig.appBinary,
          ),
          path.join(
            homeDir,
            'AppData',
            'Local',
            'Programs',
            winAppName,
            'bin',
            winConfig.appBinary,
          ),
        );
      }
    }
  }

  for (const location of locations) {
    if (fs.existsSync(location)) {
      return location;
    }
  }

  return null;
}

class CliExtensionInstaller implements IdeInstaller {
  private cliCommand: Promise<string | null>;

  constructor(
    readonly ideInfo: IdeInfo,
    private readonly baseCommand: string,
    private readonly pathHelpUrl: string,
    private readonly manualRegistrySuffix: string,
    readonly platform = process.platform,
  ) {
    const command = platform === 'win32' ? `${baseCommand}.cmd` : baseCommand;
    this.cliCommand = findCommand(command, platform);
  }

  async install(): Promise<InstallResult> {
    const commandPath = await this.cliCommand;
    if (!commandPath) {
      return {
        success: false,
        message: `${this.ideInfo.displayName} CLI not found. Please ensure '${this.baseCommand}' is in your system's PATH. For help, see ${this.pathHelpUrl}. You can also install the '${M31A_COMPANION_EXTENSION_NAME}' extension manually from the ${this.manualRegistrySuffix}.`,
      };
    }

    try {
      const executable =
        this.platform === 'win32' ? quoteCmdArg(commandPath) : commandPath;
      const extensionTarget = getExtensionInstallTarget();
      const result = child_process.spawnSync(
        executable,
        ['--install-extension', extensionTarget, '--force'],
        { stdio: 'pipe', shell: this.platform === 'win32' },
      );

      if (result.status !== 0) {
        throw new Error(
          `Failed to install extension: ${result.stderr?.toString()}`,
        );
      }

      return {
        success: true,
        message: `${this.ideInfo.displayName} companion extension was installed successfully.`,
      };
    } catch {
      return {
        success: false,
        message: `Failed to install ${this.ideInfo.displayName} companion extension. Please try installing '${M31A_COMPANION_EXTENSION_NAME}' manually from the ${this.ideInfo.displayName} extension marketplace.`,
      };
    }
  }
}

class AntigravityInstaller implements IdeInstaller {
  constructor(
    readonly ideInfo: IdeInfo,
    readonly platform = process.platform,
  ) {}

  async install(): Promise<InstallResult> {
    const envCommand = process.env['ANTIGRAVITY_CLI_ALIAS'];
    const safeCommandPattern = /^[a-zA-Z0-9.\-_/\\]+$/;
    const sanitizedEnvCommand =
      envCommand && safeCommandPattern.test(envCommand)
        ? envCommand
        : undefined;
    const fallbackCommands =
      this.platform === 'win32'
        ? ['agy.cmd', 'antigravity.cmd']
        : ['agy', 'antigravity'];
    const commands = [
      ...(sanitizedEnvCommand ? [sanitizedEnvCommand] : []),
      ...fallbackCommands,
    ].filter(
      (command, index, allCommands) => allCommands.indexOf(command) === index,
    );

    let commandPath: string | null = null;
    for (const command of commands) {
      commandPath = await findCommand(command, this.platform);
      if (commandPath) {
        break;
      }
    }

    if (!commandPath) {
      const supportedCommands = fallbackCommands.join(', ');
      return {
        success: false,
        message: `Antigravity CLI not found. Please ensure one of these commands is in your system's PATH: ${supportedCommands}.`,
      };
    }

    try {
      const executable =
        this.platform === 'win32' ? quoteCmdArg(commandPath) : commandPath;
      const extensionTarget = getExtensionInstallTarget();
      const result = child_process.spawnSync(
        executable,
        ['--install-extension', extensionTarget, '--force'],
        { stdio: 'pipe', shell: this.platform === 'win32' },
      );

      if (result.status !== 0) {
        throw new Error(
          `Failed to install extension: ${result.stderr?.toString()}`,
        );
      }

      return {
        success: true,
        message: `${this.ideInfo.displayName} companion extension was installed successfully.`,
      };
    } catch {
      return {
        success: false,
        message: `Failed to install ${this.ideInfo.displayName} companion extension. Please try installing '${M31A_COMPANION_EXTENSION_NAME}' manually from the ${this.ideInfo.displayName} extension marketplace.`,
      };
    }
  }
}

export function getIdeInstaller(
  ide: IdeInfo,
  platform = process.platform,
): IdeInstaller | null {
  switch (ide.name) {
    case IDE_DEFINITIONS.vscode.name:
    case IDE_DEFINITIONS.firebasestudio.name:
      return new CliExtensionInstaller(
        ide,
        'code',
        'https://code.visualstudio.com/docs/configure/command-line#_code-is-not-recognized-as-an-internal-or-external-command',
        'VS Code marketplace',
        platform,
      );
    case IDE_DEFINITIONS.positron.name:
      return new CliExtensionInstaller(
        ide,
        'positron',
        'https://positron.posit.co/add-to-path.html',
        'VS Code marketplace / Open VSX registry',
        platform,
      );
    case IDE_DEFINITIONS.cursor.name:
      return new CliExtensionInstaller(
        ide,
        'cursor',
        'https://docs.cursor.com/configuration/shell',
        'Cursor / Open VSX marketplace',
        platform,
      );
    case IDE_DEFINITIONS.trae.name:
      return new CliExtensionInstaller(
        ide,
        'trae',
        'https://docs.trae.ai/',
        'Trae / Open VSX marketplace',
        platform,
      );
    case IDE_DEFINITIONS.antigravity.name:
      return new AntigravityInstaller(ide, platform);
    default:
      return null;
  }
}
