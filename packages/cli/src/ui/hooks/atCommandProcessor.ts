import * as path from 'node:path';
import type { PartListUnion, PartUnion } from '@m31a/genai';
import {
  debugLogger,
  getErrorMessage,
  unescapePath,
  resolveToRealPath,
  fileExists,
  ReadManyFilesTool,
  REFERENCE_CONTENT_START,
  REFERENCE_CONTENT_END,
  CoreToolCallStatus,
  resolveAtCommandPath,
  stripLineNumberSuffix,
  ACTIVATE_SKILL_TOOL_NAME,
  escapeXmlText,
  resolveSkillReference,
  prepareSkillAttachments,
  tagPartSource,
  wrapUserRequest,
  type AnyToolInvocation,
  type Config,
  type ConfirmSkillActivationsFn,
  type SkillResolutionFailureReason,
} from '@m31a/core';
import { Buffer } from 'node:buffer';
import type {
  HistoryItemToolGroup,
  IndividualToolCallDisplay,
} from '../types.js';
import type { UseHistoryManagerReturn } from './useHistoryManager.js';

const REF_CONTENT_HEADER = `\n${REFERENCE_CONTENT_START}`;
const REF_CONTENT_FOOTER = `\n${REFERENCE_CONTENT_END}`;

/**
 * Escapes unescaped @ symbols so they are not interpreted as @path commands.
 */
export function escapeAtSymbols(text: string): string {
  return text.replace(/(?<!\\)@/g, '\\@');
}

/**
 * Unescapes \@ back to @ correctly, preserving \\@ sequences.
 */
export function unescapeLiteralAt(text: string): string {
  return text.replace(/\\@/g, (match, offset, full) => {
    let backslashCount = 0;
    for (let i = offset - 1; i >= 0 && full[i] === '\\'; i--) {
      backslashCount++;
    }
    return backslashCount % 2 === 0 ? '@' : '\\@';
  });
}

/**
 * Regex source for the path/command part of an @ reference.
 * It uses strict ASCII whitespace delimiters to allow Unicode characters like NNBSP in filenames.
 *
 * Either:
 * 1. "(?:[^"\n\r]*)" - a double-quoted string (for paths with spaces, e.g. on Windows) without internal newlines.
 * 2. An unquoted path consisting of escaped characters or non-delimiter characters (excluding quotes).
 * 3. \.(?!$|[ \t\n\r]) matches a period ONLY if it is NOT followed by whitespace or end-of-string.
 *
 * Notably, a quoted string cannot be extended by unquoted characters, and unquoted paths cannot contain unescaped quotes.
 * This prevents catastrophic multi-line matches when code like `import { x } from "@scope/pkg";` is processed (#29434).
 */
export const AT_COMMAND_PATH_REGEX_SOURCE =
  '(?:(?:"[^"\\n\\r]*")|(?:\\\\.|[^ \\t\\n\\r,;!?()\\[\\]{}."\'`]|\\.(?!$|[ \\t\\n\\r]))+)';

interface HandleAtCommandParams {
  query: string;
  config: Config;
  addItem: UseHistoryManagerReturn['addItem'];
  onDebugMessage: (message: string) => void;
  messageId: number;
  promptId?: string;
  signal: AbortSignal;
  escapePastedAtSymbols?: boolean;
  confirmSkillActivations?: ConfirmSkillActivationsFn;
}

interface HandleAtCommandResult {
  processedQuery: PartListUnion | null;
  error?: string;
  cancelled?: boolean;
}

interface AtCommandPart {
  type: 'text' | 'atPath';
  content: string;
  wasQuoted?: boolean;
}

/**
 * Parses a query string to find all '@<path>' commands and text segments.
 * Handles \ escaped spaces within paths.
 */
function parseAllAtCommands(
  query: string,
  escapePastedAtSymbols = false,
): AtCommandPart[] {
  const parts: AtCommandPart[] = [];
  let lastIndex = 0;

  // Create a new RegExp instance for each call to avoid shared state/lastIndex issues.
  const atCommandRegex = new RegExp(
    `(?<!\\\\)@${AT_COMMAND_PATH_REGEX_SOURCE}`,
    'g',
  );

  let match: RegExpExecArray | null;

  while ((match = atCommandRegex.exec(query)) !== null) {
    const matchIndex = match.index;
    const fullMatch = match[0];

    // Add text before @
    if (matchIndex > lastIndex) {
      parts.push({
        type: 'text',
        content: escapePastedAtSymbols
          ? unescapeLiteralAt(query.substring(lastIndex, matchIndex))
          : query.substring(lastIndex, matchIndex),
      });
    }

    // We strip the @ before unescaping so that unescapePath can handle quoted paths correctly on Windows.
    const rawToken = fullMatch.substring(1);
    const wasQuoted =
      rawToken.length >= 2 &&
      rawToken.startsWith('"') &&
      rawToken.endsWith('"');
    const atPath = '@' + unescapePath(rawToken);
    parts.push({ type: 'atPath', content: atPath, wasQuoted });

    lastIndex = matchIndex + fullMatch.length;
  }

  // Add remaining text
  if (lastIndex < query.length) {
    parts.push({
      type: 'text',
      content: escapePastedAtSymbols
        ? unescapeLiteralAt(query.substring(lastIndex))
        : query.substring(lastIndex),
    });
  }

  // Filter out empty text parts that might result from consecutive @paths or leading/trailing spaces
  return parts.filter(
    (part) => !(part.type === 'text' && part.content.trim() === ''),
  );
}

function extractSkillLookupName(part: AtCommandPart): string {
  const rawName = part.content.substring(1);
  if (
    part.wasQuoted &&
    rawName.length >= 2 &&
    rawName.startsWith('"') &&
    rawName.endsWith('"')
  ) {
    return rawName.slice(1, -1);
  }
  return rawName;
}

interface CategorizedSkillPart {
  part: AtCommandPart;
  skillName: string;
}

interface UnavailableSkillPart {
  part: AtCommandPart;
  skillName: string;
  error: string;
  reason: SkillResolutionFailureReason;
}

function categorizeAtCommands(
  commandParts: AtCommandPart[],
  config: Config,
): {
  agentParts: AtCommandPart[];
  skillParts: CategorizedSkillPart[];
  unavailableSkillParts: UnavailableSkillPart[];
  resourceParts: AtCommandPart[];
  fileParts: AtCommandPart[];
} {
  const agentParts: AtCommandPart[] = [];
  const skillParts: CategorizedSkillPart[] = [];
  const unavailableSkillParts: UnavailableSkillPart[] = [];
  const resourceParts: AtCommandPart[] = [];
  const fileParts: AtCommandPart[] = [];

  const agentRegistry = config.getAgentRegistry?.();
  const resourceRegistry = config.getResourceRegistry();

  for (const part of commandParts) {
    if (part.type !== 'atPath' || part.content === '@') {
      continue;
    }

    const name = part.content.substring(1);
    const skillLookupName = extractSkillLookupName(part);

    if (agentRegistry?.getDefinition(name)) {
      agentParts.push(part);
    } else if (resourceRegistry?.findResourceByUri(name)) {
      resourceParts.push(part);
    } else {
      const skillRes = resolveSkillReference(config, skillLookupName);
      if (skillRes.ok) {
        skillParts.push({ part, skillName: skillRes.skill.name });
      } else if (skillRes.skill !== undefined) {
        unavailableSkillParts.push({
          part,
          skillName: skillRes.skill.name,
          error: skillRes.message,
          reason: skillRes.reason,
        });
      } else {
        fileParts.push(part);
      }
    }
  }

  return {
    agentParts,
    skillParts,
    unavailableSkillParts,
    resourceParts,
    fileParts,
  };
}

/**
 * Checks if the query contains any file paths that require read permission.
 * Returns an array of such paths.
 */
export async function checkPermissions(
  query: string,
  config: Config,
): Promise<string[]> {
  const commandParts = parseAllAtCommands(query);
  const { fileParts } = categorizeAtCommands(commandParts, config);
  const permissionsRequired: string[] = [];

  for (const part of fileParts) {
    const pathName = part.content.substring(1);
    if (!pathName) continue;

    let resolvedPathName: string;
    try {
      resolvedPathName = resolveToRealPath(
        path.resolve(config.getTargetDir(), pathName),
      );
    } catch {
      const strippedPath = stripLineNumberSuffix(pathName);
      if (!strippedPath) {
        continue;
      }
      try {
        resolvedPathName = resolveToRealPath(
          path.resolve(config.getTargetDir(), strippedPath),
        );
      } catch {
        // skip if resolveToRealPath errors out
        continue;
      }
    }

    if (config.validatePathAccess(resolvedPathName, 'read')) {
      if (await fileExists(resolvedPathName)) {
        permissionsRequired.push(resolvedPathName);
      }
    }
  }
  return permissionsRequired;
}

interface ResolvedFile {
  part: AtCommandPart;
  pathSpec: string;
  displayLabel: string;
  absolutePath?: string;
  isDirectory?: boolean;
}

interface IgnoredFile {
  path: string;
  reason: 'git' | 'm31a' | 'both';
}

/**
 * Resolves file paths from @ commands, handling globs, recursion, and ignores.
 */
async function resolveFilePaths(
  fileParts: AtCommandPart[],
  config: Config,
  onDebugMessage: (message: string) => void,
  signal: AbortSignal,
): Promise<{ resolvedFiles: ResolvedFile[]; ignoredFiles: IgnoredFile[] }> {
  if (fileParts.length === 0) {
    return { resolvedFiles: [], ignoredFiles: [] };
  }

  const fileDiscovery = config.getFileService();
  const respectFileIgnore = config.getFileFilteringOptions();
  const toolRegistry = config.getToolRegistry();
  const globTool = toolRegistry?.getTool('glob');

  const resolvedFiles: ResolvedFile[] = [];
  const ignoredFiles: IgnoredFile[] = [];

  for (const part of fileParts) {
    const originalAtPath = part.content;
    const pathName = originalAtPath.substring(1);

    if (!pathName) {
      continue;
    }

    const basePathName = stripLineNumberSuffix(pathName) ?? pathName;
    const gitIgnored =
      respectFileIgnore.respectGitIgnore &&
      (fileDiscovery.shouldIgnoreFile(pathName, {
        respectGitIgnore: true,
        respectM31aIgnore: false,
      }) ||
        (basePathName !== pathName &&
          fileDiscovery.shouldIgnoreFile(basePathName, {
            respectGitIgnore: true,
            respectM31aIgnore: false,
          })));
    const m31aIgnored =
      respectFileIgnore.respectM31aIgnore &&
      (fileDiscovery.shouldIgnoreFile(pathName, {
        respectGitIgnore: false,
        respectM31aIgnore: true,
      }) ||
        (basePathName !== pathName &&
          fileDiscovery.shouldIgnoreFile(basePathName, {
            respectGitIgnore: false,
            respectM31aIgnore: true,
          })));

    if (gitIgnored || m31aIgnored) {
      const reason =
        gitIgnored && m31aIgnored ? 'both' : gitIgnored ? 'git' : 'm31a';
      ignoredFiles.push({ path: pathName, reason });
      const reasonText =
        reason === 'both'
          ? 'ignored by both git and m31a'
          : reason === 'git'
            ? 'git-ignored'
            : 'm31a-ignored';
      onDebugMessage(`Path ${pathName} is ${reasonText} and will be skipped.`);
      continue;
    }

    const result = await resolveAtCommandPath(pathName, config, onDebugMessage);

    if (result.status === 'resolved') {
      const { absolutePath, relativePath, stats } = result.resolved;
      const isDirectory = stats.isDirectory();
      const normalizedRelativePath = relativePath || '.';
      resolvedFiles.push({
        part,
        pathSpec: normalizedRelativePath,
        displayLabel: path.isAbsolute(pathName)
          ? normalizedRelativePath
          : pathName,
        absolutePath,
        isDirectory,
      });
      onDebugMessage(
        `Path ${pathName} resolved to ${isDirectory ? 'directory' : 'file'}: ${absolutePath}, using relative path: ${normalizedRelativePath}`,
      );
    } else if (
      result.status === 'not_found' ||
      result.status === 'unauthorized'
    ) {
      // If direct resolution fails, we attempt glob search if enabled.
      // We also allow glob fallback for "unauthorized" results from resolveAtCommandPath,
      // as they might represent a relative path that matched an unauthorized file in one directory
      // but might have a valid match (via glob) in another.
      const MAX_GLOB_SEARCH_PATH_LENGTH = 255;
      const isPathSuitableForGlob =
        pathName.length > 0 &&
        pathName.length <= MAX_GLOB_SEARCH_PATH_LENGTH &&
        !path.isAbsolute(pathName) &&
        !pathName.includes('..') &&
        !/[\r\n\t\0{}*?[\]]/.test(pathName);

      if (
        config.getEnableRecursiveFileSearch() &&
        globTool &&
        isPathSuitableForGlob
      ) {
        onDebugMessage(
          `Path ${pathName} not found directly, attempting glob search.`,
        );

        for (const dir of config.getWorkspaceContext().getDirectories()) {
          try {
            const globResult = await globTool.buildAndExecute(
              {
                pattern: `**/*${basePathName}*`,
                path: dir,
              },
              signal,
            );
            if (
              globResult.llmContent &&
              typeof globResult.llmContent === 'string' &&
              !globResult.llmContent.startsWith('No files found') &&
              !globResult.llmContent.startsWith('Error:')
            ) {
              const lines = globResult.llmContent.split('\n');
              if (lines.length > 1 && lines[1]) {
                const rawMatch = lines[1].trim();
                let firstMatchAbsolute: string;
                try {
                  firstMatchAbsolute = resolveToRealPath(rawMatch);
                } catch {
                  firstMatchAbsolute = rawMatch;
                }
                const pathSpec = path.relative(dir, firstMatchAbsolute);
                resolvedFiles.push({
                  part,
                  pathSpec,
                  displayLabel: path.isAbsolute(pathName) ? pathSpec : pathName,
                  absolutePath: firstMatchAbsolute,
                });
                onDebugMessage(
                  `Glob search for ${pathName} found ${firstMatchAbsolute}, using relative path: ${pathSpec}`,
                );
                break;
              } else {
                onDebugMessage(
                  `Glob search for '**/*${basePathName}*' did not return a usable path. Path ${pathName} will be skipped.`,
                );
              }
            } else {
              onDebugMessage(
                `Glob search for '**/*${basePathName}*' found no files or an error. Path ${pathName} will be skipped.`,
              );
            }
          } catch (globError) {
            debugLogger.warn(
              `Error during glob search for ${pathName}: ${getErrorMessage(globError)}`,
            );
          }
        }
      } else {
        if (!config.getEnableRecursiveFileSearch() || !globTool) {
          onDebugMessage(
            `Glob tool not found. Path ${pathName} will be skipped.`,
          );
        }
      }
    }
  }

  return { resolvedFiles, ignoredFiles };
}

/**
 * Rebuilds the user query, replacing @ commands with their resolved path specs or agent/resource names.
 */
function constructInitialQuery(
  commandParts: AtCommandPart[],
  resolvedFiles: ResolvedFile[],
): string {
  const replacementMap = new Map<AtCommandPart, string>();
  for (const rf of resolvedFiles) {
    replacementMap.set(rf.part, rf.pathSpec);
  }

  let result = '';
  for (let i = 0; i < commandParts.length; i++) {
    const part = commandParts[i];
    let content = part.content;

    if (part.type === 'atPath') {
      const resolved = replacementMap.get(part);
      content = resolved ? `@${resolved}` : part.content;

      if (i > 0 && result.length > 0 && !result.endsWith(' ')) {
        result += ' ';
      }
    }

    result += content;
  }
  return result.trim();
}

/**
 * Reads content from MCP resources.
 */
async function readMcpResources(
  resourceParts: AtCommandPart[],
  config: Config,
  signal: AbortSignal,
): Promise<{
  parts: PartUnion[];
  displays: IndividualToolCallDisplay[];
  error?: string;
}> {
  const resourceRegistry = config.getResourceRegistry();
  const mcpClientManager = config.getMcpClientManager();
  const parts: PartUnion[] = [];
  const displays: IndividualToolCallDisplay[] = [];

  const resourcePromises = resourceParts.map(async (part) => {
    const uri = part.content.substring(1);
    const resource = resourceRegistry.findResourceByUri(uri);
    if (!resource) {
      // Should not happen as it was categorized as a resource
      return { success: false, parts: [], uri };
    }

    const client = mcpClientManager?.getClient(resource.serverName);
    try {
      if (!client) {
        throw new Error(
          `MCP client for server '${resource.serverName}' is not available or not connected.`,
        );
      }
      const response = await client.readResource(resource.uri, { signal });
      const resourceParts = convertResourceContentsToParts(response);
      return {
        success: true,
        parts: resourceParts,
        uri: resource.uri,
        display: {
          callId: `mcp-resource-${resource.serverName}-${resource.uri}`,
          name: `resources/read (${resource.serverName})`,
          description: resource.uri,
          status: CoreToolCallStatus.Success,
          isClientInitiated: true,
          resultDisplay: `Successfully read resource ${resource.uri}`,
          confirmationDetails: undefined,
        } as IndividualToolCallDisplay,
      };
    } catch (error) {
      return {
        success: false,
        parts: [],
        uri: resource.uri,
        display: {
          callId: `mcp-resource-${resource.serverName}-${resource.uri}`,
          name: `resources/read (${resource.serverName})`,
          description: resource.uri,
          status: CoreToolCallStatus.Error,
          isClientInitiated: true,
          resultDisplay: `Error reading resource ${resource.uri}: ${getErrorMessage(error)}`,
          confirmationDetails: undefined,
        } as IndividualToolCallDisplay,
      };
    }
  });

  const resourceResults = await Promise.all(resourcePromises);
  let hasError = false;

  for (const result of resourceResults) {
    if (result.display) {
      displays.push(result.display);
    }
    if (result.success) {
      parts.push({ text: `\nContent from @${result.uri}:\n` });
      parts.push(...result.parts);
    } else {
      hasError = true;
    }
  }

  if (hasError) {
    const firstError = displays.find(
      (d) => d.status === CoreToolCallStatus.Error,
    );
    return {
      parts: [],
      displays,
      error: `Exiting due to an error processing the @ command: ${firstError?.resultDisplay}`,
    };
  }

  return { parts, displays };
}

/**
 * Reads content from local files using the ReadManyFilesTool.
 */
async function readLocalFiles(
  resolvedFiles: ResolvedFile[],
  config: Config,
  signal: AbortSignal,
  userMessageTimestamp: number,
): Promise<{
  parts: PartUnion[];
  display?: IndividualToolCallDisplay;
  error?: string;
}> {
  const filesToRead = resolvedFiles.filter((rf) => !(rf.isDirectory ?? false));
  if (filesToRead.length === 0) {
    return { parts: [] };
  }

  const readManyFilesTool = new ReadManyFilesTool(
    config,
    config.getMessageBus(),
  );

  const pathSpecsToRead = filesToRead.map(
    (rf) => rf.absolutePath ?? rf.pathSpec,
  );
  const fileLabelsForDisplay = filesToRead.map((rf) => rf.displayLabel);
  const respectFileIgnore = config.getFileFilteringOptions();

  const toolArgs = {
    include: pathSpecsToRead,
    file_filtering_options: {
      respect_git_ignore: respectFileIgnore.respectGitIgnore,
      respect_m31a_ignore: respectFileIgnore.respectM31aIgnore,
    },
  };

  let invocation: AnyToolInvocation | undefined = undefined;
  try {
    invocation = readManyFilesTool.build(toolArgs);
    const result = await invocation.execute({ abortSignal: signal });
    const display: IndividualToolCallDisplay = {
      callId: `client-read-${userMessageTimestamp}`,
      name: readManyFilesTool.displayName,
      description: invocation.getDescription(),
      status: CoreToolCallStatus.Success,
      isClientInitiated: true,
      resultDisplay:
        result.returnDisplay ||
        `Successfully read: ${fileLabelsForDisplay.join(', ')}`,
      confirmationDetails: undefined,
    };

    const parts: PartUnion[] = [];
    if (Array.isArray(result.llmContent)) {
      const fileContentRegex = /^--- (.*?) ---\n\n([\s\S]*?)\n\n$/;
      for (const part of result.llmContent) {
        if (typeof part === 'string') {
          const match = fileContentRegex.exec(part);
          if (match) {
            const filePathSpecInContent = match[1];
            const fileActualContent = match[2];

            // Find the display label for this path
            const resolvedFile = filesToRead.find(
              (rf) =>
                rf.absolutePath === filePathSpecInContent ||
                rf.pathSpec === filePathSpecInContent,
            );

            let displayPath = resolvedFile?.displayLabel;

            if (!displayPath) {
              // Fallback: if no mapping found, try to convert absolute path to relative
              for (const dir of config.getWorkspaceContext().getDirectories()) {
                if (filePathSpecInContent.startsWith(dir)) {
                  displayPath = path.relative(dir, filePathSpecInContent);
                  break;
                }
              }
            }

            displayPath = displayPath || filePathSpecInContent;

            parts.push({
              text: `\nContent from @${displayPath}:\n`,
            });
            if (fileActualContent !== '') {
              parts.push({ text: fileActualContent });
            }
          } else {
            parts.push({ text: part });
          }
        } else {
          parts.push(part);
        }
      }
    }

    return { parts, display };
  } catch (error: unknown) {
    const errorDisplay: IndividualToolCallDisplay = {
      callId: `client-read-${userMessageTimestamp}`,
      name: readManyFilesTool.displayName,
      description:
        invocation?.getDescription() ??
        'Error attempting to execute tool to read files',
      status: CoreToolCallStatus.Error,
      isClientInitiated: true,
      resultDisplay: `Error reading files (${fileLabelsForDisplay.join(', ')}): ${getErrorMessage(error)}`,
      confirmationDetails: undefined,
    };
    return {
      parts: [],
      display: errorDisplay,
      error: `Exiting due to an error processing the @ command: ${errorDisplay.resultDisplay}`,
    };
  }
}

/**
 * Reports ignored files to the debug log and debug message callback.
 */
function reportIgnoredFiles(
  ignoredFiles: IgnoredFile[],
  onDebugMessage: (message: string) => void,
): void {
  const totalIgnored = ignoredFiles.length;
  if (totalIgnored === 0) {
    return;
  }

  const ignoredByReason: Record<string, string[]> = {
    git: [],
    m31a: [],
    both: [],
  };

  for (const file of ignoredFiles) {
    ignoredByReason[file.reason].push(file.path);
  }

  const messages = [];
  if (ignoredByReason['git'].length) {
    messages.push(`Git-ignored: ${ignoredByReason['git'].join(', ')}`);
  }
  if (ignoredByReason['m31a'].length) {
    messages.push(`M31A-ignored: ${ignoredByReason['m31a'].join(', ')}`);
  }
  if (ignoredByReason['both'].length) {
    messages.push(`Ignored by both: ${ignoredByReason['both'].join(', ')}`);
  }

  const message = `Ignored ${totalIgnored} files:\n${messages.join('\n')}`;
  debugLogger.log(message);
  onDebugMessage(message);
}

/**
 * Processes user input containing one or more '@<path>' commands.
 * - Workspace file paths are read via the 'read_many_files' tool.
 * - Workspace directory paths are resolved to relative paths in the query without eagerly reading their contents.
 * - MCP resource URIs are read via each server's `resources/read`.
 * The user query is updated with inline content blocks so the LLM receives the
 * referenced context directly.
 *
 * @returns An object indicating whether the main hook should proceed with an
 *          LLM call and the processed query parts (including file/resource content).
 */
export async function handleAtCommand({
  query,
  config,
  addItem,
  onDebugMessage,
  messageId: userMessageTimestamp,
  promptId,
  signal,
  escapePastedAtSymbols = false,
  confirmSkillActivations,
}: HandleAtCommandParams): Promise<HandleAtCommandResult> {
  const commandParts = parseAllAtCommands(query, escapePastedAtSymbols);

  const {
    agentParts,
    skillParts,
    unavailableSkillParts,
    resourceParts,
    fileParts,
  } = categorizeAtCommands(commandParts, config);

  if (unavailableSkillParts.length > 0) {
    const errorDisplays: IndividualToolCallDisplay[] = [];
    const recordingService = config
      .getM31aClient?.()
      ?.getChatRecordingService?.();
    const seenFailed = new Set<string>();
    for (let i = 0; i < unavailableSkillParts.length; i++) {
      const item = unavailableSkillParts[i];
      const key = item.skillName.toLowerCase();
      if (seenFailed.has(key)) continue;
      seenFailed.add(key);
      recordingService?.recordSkillActivity({
        skillName: item.skillName,
        source: 'user-attachment',
        status: 'failed',
        promptId: promptId ?? String(userMessageTimestamp),
        agentId: 'main',
        callId: `client-skill-${userMessageTimestamp}-err-${i}`,
        error: item.error,
      });
      errorDisplays.push({
        callId: `client-skill-${userMessageTimestamp}-err-${i}`,
        name: 'Activate Skill',
        toolName: ACTIVATE_SKILL_TOOL_NAME,
        args: { name: item.skillName },
        description: item.skillName,
        status: CoreToolCallStatus.Error,
        isClientInitiated: true,
        resultDisplay: item.error,
        confirmationDetails: undefined,
      });
    }
    if (errorDisplays.length > 0) {
      addItem(
        {
          type: 'tool_group',
          tools: errorDisplays,
        } as HistoryItemToolGroup,
        userMessageTimestamp,
      );
    }
    const combinedError = unavailableSkillParts.map((u) => u.error).join(' ');
    debugLogger.error(combinedError);
    return { processedQuery: null, error: combinedError };
  }

  const { resolvedFiles, ignoredFiles } = await resolveFilePaths(
    fileParts,
    config,
    onDebugMessage,
    signal,
  );

  reportIgnoredFiles(ignoredFiles, onDebugMessage);

  if (
    resolvedFiles.length === 0 &&
    resourceParts.length === 0 &&
    agentParts.length === 0 &&
    skillParts.length === 0
  ) {
    onDebugMessage(
      'No valid file paths, resources, agents, or skills found in @ commands.',
    );
    return { processedQuery: [{ text: query }] };
  }

  const workspaceContext = config.getWorkspaceContext?.();

  const skillDisplays: IndividualToolCallDisplay[] = [];
  let skillAttachmentParts: PartUnion[] = [];
  let addedSkillDirectories: string[] = [];

  if (skillParts.length > 0) {
    const requestedSkillNames = skillParts.map((s) => s.skillName);
    const distinctSkillNames: string[] = [];
    const seenSkillKeys = new Set<string>();
    for (const skillName of requestedSkillNames) {
      const key = skillName.toLowerCase();
      if (!seenSkillKeys.has(key)) {
        seenSkillKeys.add(key);
        distinctSkillNames.push(skillName);
      }
    }

    const skillPrepResult = await prepareSkillAttachments(
      config,
      requestedSkillNames,
      {
        signal,
        confirmSkillActivations,
        updatePolicyOnApproval: true,
      },
    );

    if (!skillPrepResult.ok) {
      const recordingService = config
        .getM31aClient?.()
        ?.getChatRecordingService?.();
      const failureDisplays: IndividualToolCallDisplay[] =
        distinctSkillNames.map((skillName, index) => {
          const isCancelled = skillPrepResult.cancelled === true;
          const isFailedTarget =
            !isCancelled &&
            skillPrepResult.failedSkillName?.toLowerCase() ===
              skillName.toLowerCase();
          recordingService?.recordSkillActivity({
            skillName,
            source: 'user-attachment',
            status: isFailedTarget ? 'failed' : 'cancelled',
            promptId: promptId ?? String(userMessageTimestamp),
            agentId: 'main',
            callId: `client-skill-${userMessageTimestamp}-${index}`,
            ...(isFailedTarget && skillPrepResult.error
              ? { error: skillPrepResult.error }
              : {}),
          });
          return {
            callId: `client-skill-${userMessageTimestamp}-${index}`,
            name: 'Activate Skill',
            toolName: ACTIVATE_SKILL_TOOL_NAME,
            args: { name: skillName },
            description: skillName,
            status: isFailedTarget
              ? CoreToolCallStatus.Error
              : CoreToolCallStatus.Cancelled,
            isClientInitiated: true,
            resultDisplay: isFailedTarget
              ? skillPrepResult.error
              : (skillPrepResult.error ?? 'Activation cancelled'),
            confirmationDetails: undefined,
          };
        });
      if (failureDisplays.length > 0) {
        addItem(
          {
            type: 'tool_group',
            tools: failureDisplays,
          } as HistoryItemToolGroup,
          userMessageTimestamp,
        );
      }
      if (skillPrepResult.error) {
        debugLogger.error(skillPrepResult.error);
      }
      return {
        processedQuery: null,
        error: skillPrepResult.error ?? 'Skill activation cancelled.',
        cancelled: skillPrepResult.cancelled,
      };
    }

    const recordingService = config
      .getM31aClient?.()
      ?.getChatRecordingService?.();
    for (let i = 0; i < skillPrepResult.skills.length; i++) {
      const prepared = skillPrepResult.skills[i];
      recordingService?.recordSkillActivity({
        skillName: prepared.skill.name,
        source: 'user-attachment',
        status: 'attached',
        promptId: promptId ?? String(userMessageTimestamp),
        agentId: 'main',
        callId: `client-skill-${userMessageTimestamp}-${i}`,
      });
      skillDisplays.push({
        callId: `client-skill-${userMessageTimestamp}-${i}`,
        name: 'Activate Skill',
        toolName: ACTIVATE_SKILL_TOOL_NAME,
        args: { name: prepared.skill.name },
        description: `"${prepared.skill.name}": ${prepared.skill.description}`,
        status: CoreToolCallStatus.Success,
        isClientInitiated: true,
        resultDisplay: `Skill **${prepared.skill.name}** attached.`,
        confirmationDetails: undefined,
      });
    }
    skillAttachmentParts = skillPrepResult.formattedParts;
    addedSkillDirectories = skillPrepResult.addedDirectories ?? [];
  }

  const initialQueryText = constructInitialQuery(commandParts, resolvedFiles);

  let agentNudge: string | undefined;
  if (agentParts.length > 0) {
    const agentNames = agentParts.map((p) =>
      escapeXmlText(p.content.substring(1)),
    );
    const toolsList = agentNames.map((agent) => `'${agent}'`).join(', ');
    agentNudge = `\n<system_note>\nThe user has explicitly selected the following agent(s): ${agentNames.join(
      ', ',
    )}. Please use the following tool(s) to delegate the task: ${toolsList}.\n</system_note>\n`;
  }

  const processedQueryParts: PartListUnion = [];
  if (skillAttachmentParts.length > 0) {
    // Model-facing order with skill attachments:
    // 1-2. Skill attachment context/scope and individual delimited skill blocks
    // 3. Agent-selection guidance, where applicable
    // 4. Original user task (explicitly provenance-tagged as 'user')
    // 5. MCP resources and local file contents (tagged as untrusted sources)
    for (let i = 0; i < skillAttachmentParts.length; i++) {
      const part = skillAttachmentParts[i];
      const partObj = typeof part === 'string' ? { text: part } : part;
      tagPartSource(partObj, i === 0 ? 'system_note' : 'skill');
      processedQueryParts.push(partObj);
    }
    if (agentNudge) {
      processedQueryParts.push(
        tagPartSource({ text: agentNudge }, 'agent_selection'),
      );
    }
    processedQueryParts.push(
      tagPartSource({ text: wrapUserRequest(initialQueryText) }, 'user'),
    );
  } else {
    // Preserve original ordering when no skills are attached, while tagging provenance.
    processedQueryParts.push(tagPartSource({ text: initialQueryText }, 'user'));
    if (agentNudge) {
      processedQueryParts.push(
        tagPartSource({ text: agentNudge }, 'agent_selection'),
      );
    }
  }

  const [mcpResult, fileResult] = await Promise.all([
    readMcpResources(resourceParts, config, signal),
    readLocalFiles(resolvedFiles, config, signal, userMessageTimestamp),
  ]);

  const hasContent = mcpResult.parts.length > 0 || fileResult.parts.length > 0;
  if (hasContent) {
    processedQueryParts.push(
      tagPartSource({ text: REF_CONTENT_HEADER }, 'system_note'),
    );
    for (const part of mcpResult.parts) {
      const partObj = typeof part === 'string' ? { text: part } : part;
      processedQueryParts.push(tagPartSource(partObj, 'mcp_resource'));
    }
    for (const part of fileResult.parts) {
      const partObj = typeof part === 'string' ? { text: part } : part;
      processedQueryParts.push(tagPartSource(partObj, 'local_file'));
    }

    // Only add footer if we didn't read local files (because ReadManyFilesTool adds it)
    // AND we read MCP resources (so we need to close the block).
    if (fileResult.parts.length === 0 && mcpResult.parts.length > 0) {
      processedQueryParts.push(
        tagPartSource({ text: REF_CONTENT_FOOTER }, 'system_note'),
      );
    }
  }

  const rollbackSkillDirectoriesIfNeeded = () => {
    if (
      addedSkillDirectories.length > 0 &&
      typeof workspaceContext?.getDirectories === 'function' &&
      typeof workspaceContext?.setDirectories === 'function'
    ) {
      try {
        const addedSet = new Set(addedSkillDirectories);
        workspaceContext.setDirectories(
          workspaceContext.getDirectories().filter((d) => !addedSet.has(d)),
        );
      } catch {
        // Best-effort rollback on subsequent @ command failure or cancellation.
      }
    }
  };

  if (signal.aborted || mcpResult.error || fileResult.error) {
    rollbackSkillDirectoriesIfNeeded();
  }

  if (signal.aborted) {
    return {
      processedQuery: null,
      cancelled: true,
      error: 'Operation cancelled.',
    };
  }

  const allDisplays = [
    ...skillDisplays,
    ...mcpResult.displays,
    ...(fileResult.display ? [fileResult.display] : []),
  ];

  if (allDisplays.length > 0) {
    addItem(
      {
        type: 'tool_group',
        tools: allDisplays,
      } as HistoryItemToolGroup,
      userMessageTimestamp,
    );
  }

  if (mcpResult.error) {
    debugLogger.error(mcpResult.error);
    return { processedQuery: null, error: mcpResult.error };
  }
  if (fileResult.error) {
    debugLogger.error(fileResult.error);
    return { processedQuery: null, error: fileResult.error };
  }

  return { processedQuery: processedQueryParts };
}

function convertResourceContentsToParts(response: {
  contents?: Array<{
    text?: string;
    blob?: string;
    mimeType?: string;
    resource?: {
      text?: string;
      blob?: string;
      mimeType?: string;
    };
  }>;
}): PartUnion[] {
  return (response.contents ?? []).flatMap((content) => {
    const candidate = content.resource ?? content;
    if (candidate.text) {
      return [{ text: candidate.text }];
    }
    if (candidate.blob) {
      const sizeBytes = Buffer.from(candidate.blob, 'base64').length;
      const mimeType = candidate.mimeType ?? 'application/octet-stream';
      return [
        {
          text: `[Binary resource content ${mimeType}, ${sizeBytes} bytes]`,
        },
      ];
    }
    return [];
  });
}
