import { execFile } from 'node:child_process';
import * as path from 'node:path';
import { promisify } from 'node:util';
import type { Config } from '../config/config.js';
import type { MessageBus } from '../confirmation-bus/message-bus.js';
import { ToolErrorType } from './tool-error.js';
import {
  BaseDeclarativeTool,
  BaseToolInvocation,
  Kind,
  type ExecuteOptions,
  type ToolInvocation,
  type ToolResult,
} from './tools.js';
import { GIT_DIFF_TOOL_NAME, GIT_STATUS_TOOL_NAME } from './tool-names.js';
import { hasBlockedPathSegment } from '../utils/paths.js';

const execFileAsync = promisify(execFile);
const MAX_GIT_OUTPUT_BYTES = 128 * 1024;
const GIT_TIMEOUT_MS = 15_000;

async function runGitCommand(
  cwd: string,
  args: string[],
  abortSignal?: AbortSignal,
): Promise<{ stdout: string; stderr: string }> {
  const result = await execFileAsync('git', args, {
    cwd,
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: 2 * 1024 * 1024,
    signal: abortSignal,
  });
  return {
    stdout: String(result.stdout ?? ''),
    stderr: String(result.stderr ?? ''),
  };
}

function unquoteGitPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  return trimmed;
}

function stripDiffPrefix(p: string): string {
  if (p.startsWith('a/') || p.startsWith('b/')) {
    return p.slice(2);
  }
  return p;
}

function extractDiffHeaderPaths(headerLine: string): string[] {
  // Parse `diff --git a/... b/...` or `diff --git "a/..." "b/..."`
  const rest = headerLine.slice('diff --git '.length);
  const paths: string[] = [];
  if (rest.startsWith('"')) {
    const firstEnd = rest.indexOf('"', 1);
    let i = 1;
    let closedFirst = -1;
    while (i < rest.length) {
      if (rest[i] === '\\' && i + 1 < rest.length) {
        i += 2;
        continue;
      }
      if (rest[i] === '"') {
        closedFirst = i;
        break;
      }
      i++;
    }
    const endIdx = closedFirst !== -1 ? closedFirst : firstEnd;
    if (endIdx !== -1) {
      paths.push(stripDiffPrefix(unquoteGitPath(rest.slice(0, endIdx + 1))));
      const second = rest.slice(endIdx + 1).trim();
      if (second) {
        paths.push(stripDiffPrefix(unquoteGitPath(second)));
      }
      return paths;
    }
  }
  const bMarker = rest.indexOf(' b/');
  if (bMarker !== -1) {
    paths.push(stripDiffPrefix(unquoteGitPath(rest.slice(0, bMarker))));
    paths.push(stripDiffPrefix(unquoteGitPath(rest.slice(bMarker + 1))));
    return paths;
  }
  return rest
    .split(/\s+/)
    .filter(Boolean)
    .map((p) => stripDiffPrefix(unquoteGitPath(p)));
}

function isBlockedGitDiffPath(
  relPath: string,
  cwd: string,
  config: Config,
): boolean {
  if (!relPath || relPath === '/dev/null') {
    return false;
  }
  if (hasBlockedPathSegment(relPath)) {
    return true;
  }
  const absPath = path.resolve(cwd, relPath);
  return config.validatePathAccess(absPath, 'read') !== null;
}

function filterSensitiveGitDiff(
  stdout: string,
  cwd: string,
  config: Config,
  isStat: boolean,
): string {
  if (!stdout.trim()) {
    return stdout;
  }
  if (isStat) {
    const lines = stdout.split('\n');
    const kept: string[] = [];
    let omitted = 0;
    for (const line of lines) {
      // Git's stat delimiter is the last `|`, so filenames containing `|`
      // are checked in full.
      const pipeIdx = line.lastIndexOf('|');
      if (pipeIdx !== -1) {
        const filePart = line.slice(0, pipeIdx).trim();
        // Handle rename notation like `a => b` or `dir/{old => new}` while
        // also checking the literal path.
        const isBlocked =
          isBlockedGitDiffPath(filePart, cwd, config) ||
          (filePart.includes(' => ')
            ? filePart
                .replace(/[{}]/g, '')
                .split(' => ')
                .some((part) => isBlockedGitDiffPath(part.trim(), cwd, config))
            : false);
        if (isBlocked) {
          omitted++;
          continue;
        }
      }
      kept.push(line);
    }
    if (omitted > 0) {
      kept.push(
        `[${omitted} sensitive file${omitted === 1 ? '' : 's'} omitted from git diff --stat]`,
      );
    }
    return kept.join('\n');
  }

  const sections = stdout.split(/^(?=diff --(?:git|cc|combined) )/m);
  const kept: string[] = [];
  let omitted = 0;
  for (const section of sections) {
    const isGitDiff = section.startsWith('diff --git ');
    const isCombinedDiff =
      section.startsWith('diff --cc ') ||
      section.startsWith('diff --combined ');
    if (!isGitDiff && !isCombinedDiff) {
      // Fail closed on unrecognized diff sections so blocked hunks cannot
      // leak via unexpected Git headers.
      if (section.trim()) {
        omitted++;
      }
      continue;
    }
    const lines = section.split('\n');
    const firstLine = lines[0] ?? '';
    const headerPaths = isGitDiff
      ? extractDiffHeaderPaths(firstLine)
      : [
          unquoteGitPath(
            firstLine.slice(
              firstLine.startsWith('diff --cc ')
                ? 'diff --cc '.length
                : 'diff --combined '.length,
            ),
          ),
        ];
    const extraPaths: string[] = [];
    for (const line of lines.slice(1)) {
      if (line.startsWith('--- ') || line.startsWith('+++ ')) {
        extraPaths.push(stripDiffPrefix(unquoteGitPath(line.slice(4))));
      } else if (line.startsWith('rename from ')) {
        extraPaths.push(unquoteGitPath(line.slice('rename from '.length)));
      } else if (line.startsWith('rename to ')) {
        extraPaths.push(unquoteGitPath(line.slice('rename to '.length)));
      } else if (line.startsWith('@@ ') || line.startsWith('@@@ ')) {
        break;
      }
    }
    const blocked = [...headerPaths, ...extraPaths].some((p) =>
      isBlockedGitDiffPath(p, cwd, config),
    );
    if (blocked) {
      omitted++;
      continue;
    }
    kept.push(section);
  }
  if (omitted > 0) {
    kept.push(
      `[${omitted} sensitive file${omitted === 1 ? '' : 's'} omitted from git diff]`,
    );
  }
  return kept.join('');
}

function truncateGitOutput(text: string): string {
  if (text.length <= MAX_GIT_OUTPUT_BYTES) {
    return text;
  }
  return `${text.slice(0, MAX_GIT_OUTPUT_BYTES)}\n\n[Output truncated at ${MAX_GIT_OUTPUT_BYTES} chars]`;
}

export interface GitStatusParams {
  dir_path?: string;
}

class GitStatusInvocation extends BaseToolInvocation<
  GitStatusParams,
  ToolResult
> {
  constructor(
    private readonly config: Config,
    params: GitStatusParams,
    messageBus: MessageBus,
    toolName?: string,
    toolDisplayName?: string,
  ) {
    super(params, messageBus, toolName, toolDisplayName);
  }

  getDescription(): string {
    return `Checking git status in ${this.params.dir_path ?? this.config.getTargetDir()}`;
  }

  async execute({ abortSignal }: ExecuteOptions): Promise<ToolResult> {
    const cwd = this.params.dir_path
      ? path.resolve(this.config.getTargetDir(), this.params.dir_path)
      : this.config.getTargetDir();
    if (this.params.dir_path) {
      const accessError = this.config.validatePathAccess(cwd, 'read');
      if (accessError) {
        return {
          llmContent: accessError,
          returnDisplay: accessError,
          error: {
            message: accessError,
            type: ToolErrorType.PATH_NOT_IN_WORKSPACE,
          },
        };
      }
    }
    try {
      const { stdout } = await runGitCommand(
        cwd,
        ['status', '--short', '--branch'],
        abortSignal,
      );
      const output = stdout.trim() || 'Working tree clean.';
      return { llmContent: output, returnDisplay: output };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        llmContent: `git status failed: ${message}`,
        returnDisplay: `git status failed: ${message}`,
        error: { message, type: ToolErrorType.EXECUTION_FAILED },
      };
    }
  }
}

export class GitStatusTool extends BaseDeclarativeTool<
  GitStatusParams,
  ToolResult
> {
  static readonly Name = GIT_STATUS_TOOL_NAME;

  constructor(
    private readonly config: Config,
    messageBus: MessageBus,
  ) {
    super(
      GitStatusTool.Name,
      'Git Status',
      'Returns concise `git status --short --branch` output for the workspace or specified directory.',
      Kind.Read,
      {
        type: 'object',
        properties: {
          dir_path: {
            type: 'string',
            description: 'Optional directory path within the workspace.',
          },
        },
      },
      messageBus,
    );
  }

  protected createInvocation(
    params: GitStatusParams,
    messageBus: MessageBus,
  ): ToolInvocation<GitStatusParams, ToolResult> {
    return new GitStatusInvocation(this.config, params, messageBus, this.name);
  }
}

export interface GitDiffParams {
  staged?: boolean;
  stat?: boolean;
  path?: string;
  dir_path?: string;
}

class GitDiffInvocation extends BaseToolInvocation<GitDiffParams, ToolResult> {
  constructor(
    private readonly config: Config,
    params: GitDiffParams,
    messageBus: MessageBus,
    toolName?: string,
    toolDisplayName?: string,
  ) {
    super(params, messageBus, toolName, toolDisplayName);
  }

  getDescription(): string {
    return `Inspecting git diff${this.params.staged ? ' (staged)' : ''}`;
  }

  async execute({ abortSignal }: ExecuteOptions): Promise<ToolResult> {
    const cwd = this.params.dir_path
      ? path.resolve(this.config.getTargetDir(), this.params.dir_path)
      : this.config.getTargetDir();
    if (this.params.dir_path) {
      const accessError = this.config.validatePathAccess(cwd, 'read');
      if (accessError) {
        return {
          llmContent: accessError,
          returnDisplay: accessError,
          error: {
            message: accessError,
            type: ToolErrorType.PATH_NOT_IN_WORKSPACE,
          },
        };
      }
    }
    const args = ['diff'];
    if (this.params.staged) args.push('--staged');
    if (this.params.stat) args.push('--stat');
    if (this.params.path) {
      const targetPath = path.resolve(cwd, this.params.path);
      const pathError = this.config.validatePathAccess(targetPath, 'read');
      if (pathError) {
        return {
          llmContent: pathError,
          returnDisplay: pathError,
          error: {
            message: pathError,
            type: ToolErrorType.PATH_NOT_IN_WORKSPACE,
          },
        };
      }
      args.push('--', this.params.path);
    }
    try {
      const { stdout } = await runGitCommand(cwd, args, abortSignal);
      const filtered = filterSensitiveGitDiff(
        stdout,
        cwd,
        this.config,
        Boolean(this.params.stat),
      );
      const output = truncateGitOutput(filtered.trim() || 'No differences.');
      return { llmContent: output, returnDisplay: output };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        llmContent: `git diff failed: ${message}`,
        returnDisplay: `git diff failed: ${message}`,
        error: { message, type: ToolErrorType.EXECUTION_FAILED },
      };
    }
  }
}

export class GitDiffTool extends BaseDeclarativeTool<
  GitDiffParams,
  ToolResult
> {
  static readonly Name = GIT_DIFF_TOOL_NAME;

  constructor(
    private readonly config: Config,
    messageBus: MessageBus,
  ) {
    super(
      GitDiffTool.Name,
      'Git Diff',
      'Shows working tree or staged git diff (optionally --stat or scoped to a path).',
      Kind.Read,
      {
        type: 'object',
        properties: {
          staged: {
            type: 'boolean',
            description: 'Inspect staged changes (`--staged`).',
          },
          stat: {
            type: 'boolean',
            description: 'Show diffstat summary (`--stat`).',
          },
          path: {
            type: 'string',
            description: 'Optional relative file or directory path.',
          },
          dir_path: {
            type: 'string',
            description: 'Optional workspace directory override.',
          },
        },
      },
      messageBus,
    );
  }

  protected createInvocation(
    params: GitDiffParams,
    messageBus: MessageBus,
  ): ToolInvocation<GitDiffParams, ToolResult> {
    return new GitDiffInvocation(this.config, params, messageBus, this.name);
  }
}
