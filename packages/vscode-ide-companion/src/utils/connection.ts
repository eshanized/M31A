import * as fs from 'node:fs';
import * as path from 'node:path';

export interface IdeInfo {
  name: string;
  displayName: string;
}

export interface IdeConnectionFilePayload {
  port: number;
  authToken: string;
  workspacePath: string;
  ideInfo: IdeInfo;
}

export interface OpenFileSnapshot {
  path: string;
  timestamp: number;
  isActive?: boolean;
  selectedText?: string;
  cursor?: {
    line: number;
    character: number;
  };
}

export interface IdeWorkspaceStatePayload {
  openFiles?: OpenFileSnapshot[];
  isTrusted?: boolean;
}

export interface IdeContextPayload {
  workspaceState?: IdeWorkspaceStatePayload;
}

export const IDE_MAX_OPEN_FILES = 10;
export const IDE_MAX_SELECTED_TEXT_LENGTH = 16384;

const EXCLUDED_PATH_PATTERNS: readonly RegExp[] = [
  /(?:^|\/)\.(?:vscode|m31a)\/settings\.json$/i,
  /(?:^|\/)(?:(?:Code|VSCodium|Cursor|Windsurf)(?:[^/]*)\/User(?:\/profiles\/[^/]+)?|\.(?:vscode|vscodium|cursor|windsurf)-server\/[^/]+\/Machine)\/settings\.json$/i,
  /(?:^|\/)(?:m31a|gemini)\.md$/i,
];

export function isExcludedContextFile(filePath: string): boolean {
  if (!filePath) {
    return true;
  }
  const normalized = filePath.replace(/\\/g, '/').trim();
  return EXCLUDED_PATH_PATTERNS.some((pattern) => pattern.test(normalized));
}

function getDefaultTmpDir(): string {
  if (process.platform === 'win32') {
    return (
      process.env['TEMP'] ||
      process.env['TMP'] ||
      (process.env['SystemRoot']
        ? path.join(process.env['SystemRoot'], 'temp')
        : 'C:\\Windows\\Temp')
    );
  }
  return process.env['TMPDIR'] || '/tmp';
}

export function getCompanionConnectionDir(
  baseTmpDir: string = getDefaultTmpDir(),
): string {
  if (typeof process.getuid === 'function') {
    return path.join(baseTmpDir, `m31a-ide-${process.getuid()}`);
  }
  return path.join(baseTmpDir, 'm31a', 'ide');
}

export function detectHostIdeInfo(appName: string | undefined): IdeInfo {
  const lower = (appName ?? '').toLowerCase();
  if (lower.includes('antigravity')) {
    return { name: 'antigravity', displayName: 'Antigravity' };
  }
  if (lower.includes('cursor')) {
    return { name: 'cursor', displayName: 'Cursor' };
  }
  if (lower.includes('positron')) {
    return { name: 'positron', displayName: 'Positron' };
  }
  if (lower.includes('trae')) {
    return { name: 'trae', displayName: 'Trae' };
  }
  if (lower.includes('code') || lower === '') {
    return { name: 'vscode', displayName: 'VS Code' };
  }
  return { name: 'vscodefork', displayName: appName || 'IDE' };
}

export function writeCompanionConnectionFile(
  connectionDir: string,
  pid: number,
  payload: IdeConnectionFilePayload,
): string {
  fs.mkdirSync(connectionDir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    fs.chmodSync(connectionDir, 0o700);
  }
  const filePath = path.join(
    connectionDir,
    `m31a-ide-server-${pid}-${payload.port}.json`,
  );
  fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), {
    encoding: 'utf8',
    mode: 0o600,
  });
  if (process.platform !== 'win32') {
    fs.chmodSync(filePath, 0o600);
  }
  return filePath;
}

export function removeCompanionConnectionFile(
  filePath: string | undefined,
): void {
  if (!filePath) {
    return;
  }
  try {
    fs.rmSync(filePath, { force: true });
  } catch {
    // Ignore cleanup errors on shutdown.
  }
}

export function sanitizeOpenFiles(
  files: readonly OpenFileSnapshot[],
): OpenFileSnapshot[] {
  const deduped = new Map<string, OpenFileSnapshot>();
  for (const file of files) {
    if (isExcludedContextFile(file.path)) {
      continue;
    }
    const existing = deduped.get(file.path);
    if (!existing || file.timestamp >= existing.timestamp) {
      deduped.set(file.path, { ...file });
    }
  }

  const sorted = [...deduped.values()].sort(
    (a, b) => b.timestamp - a.timestamp,
  );
  const limited = sorted.slice(0, IDE_MAX_OPEN_FILES);

  if (limited.length > 0) {
    const newest = limited[0];
    if (!newest.isActive) {
      for (const item of limited) {
        item.isActive = false;
        item.cursor = undefined;
        item.selectedText = undefined;
      }
    } else {
      for (let i = 1; i < limited.length; i++) {
        limited[i].isActive = false;
        limited[i].cursor = undefined;
        limited[i].selectedText = undefined;
      }
      if (
        newest.selectedText &&
        newest.selectedText.length > IDE_MAX_SELECTED_TEXT_LENGTH
      ) {
        newest.selectedText =
          newest.selectedText.slice(0, IDE_MAX_SELECTED_TEXT_LENGTH) +
          '... [TRUNCATED]';
      }
    }
  }

  return limited;
}
