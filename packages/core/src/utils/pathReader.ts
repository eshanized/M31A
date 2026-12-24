import { promises as fs } from 'node:fs';
import path from 'node:path';
import { glob } from 'glob';
import type { PartUnion } from '@m31a/genai';
import { FileDiscoveryService } from '../services/fileDiscoveryService.js';
import {
  getFileSystemCapabilities,
  type FileSystemStats,
} from '../services/fileSystemService.js';
import { ToolErrorType } from '../tools/tool-error.js';
import { processSingleFileContent } from './fileUtils.js';
import type { Config } from '../config/config.js';

/**
 * Reads a file or recursively expands a directory, including paths outside
 * the active workspace. Config.validatePathAccess is the single read-policy
 * boundary; it preserves protected-path and scoped-memory exceptions.
 *
 * @param pathStr The path to read (absolute or relative to a workspace root).
 * @param config The application configuration and filesystem services.
 * @returns Content suitable for LLM input.
 * @throws If the path is invalid, protected, or cannot be found.
 */
export async function readPathFromWorkspace(
  pathStr: string,
  config: Config,
): Promise<PartUnion[]> {
  const workspace = config.getWorkspaceContext();
  const fileSystemService = config.getFileSystemService();
  let absolutePath: string | null = null;
  let resolvedStats: FileSystemStats | undefined;

  const candidatePaths = path.isAbsolute(pathStr)
    ? [pathStr]
    : [
        ...workspace.getDirectories().map((dir) => path.resolve(dir, pathStr)),
        path.resolve(config.getTargetDir(), pathStr),
      ];

  for (const candidate of new Set(candidatePaths)) {
    if (config.validatePathAccess(candidate, 'read')) {
      continue;
    }

    const caps = getFileSystemCapabilities(fileSystemService, candidate);
    if (caps.stat && typeof fileSystemService.stat === 'function') {
      try {
        await fileSystemService.stat(candidate);
        // Resolve symlinks before deciding which discovery root and ignore rules
        // apply. A workspace symlink may intentionally point to an external file.
        absolutePath =
          typeof fileSystemService.resolveRealPath === 'function'
            ? await fileSystemService.resolveRealPath(candidate)
            : await fs.realpath(candidate);
        resolvedStats = await fileSystemService.stat(absolutePath);
        break;
      } catch {
        // Try the next workspace root or the path relative to the active root.
      }
    } else {
      const isWorkspacePath = workspace.isPathWithinWorkspace(candidate);
      const filteringRoot = isWorkspacePath
        ? config.getTargetDir()
        : path.dirname(candidate);
      const fileService = isWorkspacePath
        ? config.getFileService()
        : new FileDiscoveryService(filteringRoot);
      const relativePath = path.relative(filteringRoot, candidate);
      const filtered = fileService.filterFiles([relativePath], {
        respectGitIgnore: config.getFileFilteringRespectGitIgnore(),
        respectM31aIgnore: config.getFileFilteringRespectM31aIgnore(),
      });
      if (filtered.length === 0) {
        return [];
      }

      const result = await processSingleFileContent(
        candidate,
        config.getTargetDir(),
        fileSystemService,
      );
      if (result.errorType === ToolErrorType.FILE_NOT_FOUND) {
        continue;
      }
      if (result.errorType === ToolErrorType.TARGET_IS_DIRECTORY) {
        absolutePath = candidate;
        resolvedStats = { size: 0, isFile: false, isDirectory: true };
        break;
      }
      return [result.llmContent];
    }
  }

  if (!absolutePath) {
    throw new Error(`Path not found or not readable: ${pathStr}`);
  }

  const stats =
    resolvedStats ??
    (typeof fileSystemService.stat === 'function'
      ? await fileSystemService.stat(absolutePath)
      : {
          size: 0,
          isFile: false,
          isDirectory: (await fs.stat(absolutePath)).isDirectory(),
        });
  const rawTargetDir = config.getTargetDir();
  let targetDir = rawTargetDir;
  const targetCaps = getFileSystemCapabilities(fileSystemService, rawTargetDir);
  if (targetCaps.stat && typeof fileSystemService.stat === 'function') {
    try {
      targetDir =
        typeof fileSystemService.resolveRealPath === 'function'
          ? await fileSystemService.resolveRealPath(rawTargetDir)
          : await fs.realpath(rawTargetDir);
    } catch {
      // Keep raw targetDir when canonicalization is unavailable.
    }
  }
  const isWorkspacePath = workspace.isPathWithinWorkspace(absolutePath);
  const filteringRoot = isWorkspacePath
    ? targetDir
    : stats.isDirectory
      ? absolutePath
      : path.dirname(absolutePath);
  const fileService = isWorkspacePath
    ? config.getFileService()
    : new FileDiscoveryService(filteringRoot);

  if (stats.isDirectory) {
    const allParts: PartUnion[] = [
      { text: `--- Start of content for directory: ${pathStr} ---\n` },
    ];

    const files = await glob('**/*', {
      cwd: absolutePath,
      nodir: true,
      dot: true,
      absolute: true,
    });
    const relativeFiles = files.map((filePath) =>
      path.relative(filteringRoot, filePath),
    );
    const filteredFiles = fileService.filterFiles(relativeFiles, {
      respectGitIgnore: config.getFileFilteringRespectGitIgnore(),
      respectM31aIgnore: config.getFileFilteringRespectM31aIgnore(),
    });
    const finalFiles = filteredFiles.map((relativePath) =>
      path.resolve(filteringRoot, relativePath),
    );

    for (const filePath of finalFiles) {
      const validationError = config.validatePathAccess(filePath, 'read');
      if (validationError) {
        const relativePathForDisplay = path.relative(absolutePath, filePath);
        allParts.push({
          text: `--- Skipped ${relativePathForDisplay}: ${validationError} ---\n\n`,
        });
        continue;
      }

      const relativePathForDisplay = path.relative(absolutePath, filePath);
      allParts.push({ text: `--- ${relativePathForDisplay} ---\n` });
      const result = await processSingleFileContent(
        filePath,
        targetDir,
        config.getFileSystemService(),
      );
      allParts.push(result.llmContent);
      allParts.push({ text: '\n' });
    }

    allParts.push({ text: `--- End of content for directory: ${pathStr} ---` });
    return allParts;
  }

  const relativePath = path.relative(filteringRoot, absolutePath);
  const filtered = fileService.filterFiles([relativePath], {
    respectGitIgnore: config.getFileFilteringRespectGitIgnore(),
    respectM31aIgnore: config.getFileFilteringRespectM31aIgnore(),
  });
  if (filtered.length === 0) {
    return [];
  }

  const result = await processSingleFileContent(
    absolutePath,
    targetDir,
    config.getFileSystemService(),
  );
  return [result.llmContent];
}
