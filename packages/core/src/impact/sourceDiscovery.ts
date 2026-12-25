/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fdir } from 'fdir';
import { isBinaryFile } from 'isbinaryfile';
import picomatch from 'picomatch';
import { FileDiscoveryService } from '../services/fileDiscoveryService.js';
import {
  hasBlockedPathSegment,
  isSubpath,
  normalizePath,
  resolveToRealPath,
  toAbsolutePath,
} from '../utils/paths.js';
import { Ignore, loadIgnoreRules } from '../utils/filesearch/ignore.js';
import type { WorkspaceContext } from '../utils/workspaceContext.js';
import {
  DEFAULT_IMPACT_DIRECTORY_EXCLUDES,
  DEFAULT_IMPACT_EXCLUDES,
  type ImpactSettings,
} from './config.js';

export interface DiscoveredSourceFile {
  /** Canonical absolute path (with forward slashes on all platforms). */
  filePath: string;
  /** Canonical real path of the workspace root containing this file. */
  workspaceRoot: string;
  /** POSIX-style path relative to `workspaceRoot`. */
  relativePath: string;
  /** File modification timestamp in ms. */
  mtimeMs: number;
  /** File byte size. */
  size: number;
}

export interface DiscoverySkippedCounts {
  ignored: number;
  symlinkEscapes: number;
  binaryOrOversized: number;
  unreadable: number;
}

export interface SourceDiscoveryResult {
  roots: string[];
  files: DiscoveredSourceFile[];
  truncated: boolean;
  skipped: DiscoverySkippedCounts;
  ignoreFingerprints: Record<string, string>;
}

function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new Error('Impact analysis aborted.');
  }
}

export class ImpactSourceDiscovery {
  private readonly excludeMatchers: Array<(p: string) => boolean>;

  constructor(private readonly settings: ImpactSettings) {
    const allPatterns = [
      ...DEFAULT_IMPACT_EXCLUDES,
      ...settings.excludePatterns,
      ...settings.customExcludes,
    ];
    this.excludeMatchers = allPatterns.map((pattern) =>
      picomatch(pattern, { dot: true, nocase: process.platform === 'win32' }),
    );
  }

  private isExplicitlyExcluded(relativePosixPath: string): boolean {
    const normalized = relativePosixPath.startsWith('./')
      ? relativePosixPath.slice(2)
      : relativePosixPath;
    return this.excludeMatchers.some((matcher) => matcher(normalized));
  }

  /**
   * Resolves authorized workspace roots canonically and deduplicates nested/identical roots.
   */
  resolveWorkspaceRoots(workspaceContext: WorkspaceContext): string[] {
    const seen = new Set<string>();
    const roots: string[] = [];
    for (const dir of workspaceContext.getDirectories()) {
      try {
        const real = resolveToRealPath(dir);
        const key = normalizePath(real);
        if (!seen.has(key)) {
          seen.add(key);
          roots.push(toAbsolutePath(real));
        }
      } catch {
        // Ignore non-existent or unreadable directories
      }
    }
    return roots;
  }

  /**
   * Discovers eligible source files across all workspace roots without loading file contents.
   */
  async discover(
    workspaceContext: WorkspaceContext,
    signal?: AbortSignal,
  ): Promise<SourceDiscoveryResult> {
    throwIfAborted(signal);
    const roots = this.resolveWorkspaceRoots(workspaceContext);
    const files: DiscoveredSourceFile[] = [];
    const seenFiles = new Set<string>();
    const skipped: DiscoverySkippedCounts = {
      ignored: 0,
      symlinkEscapes: 0,
      binaryOrOversized: 0,
      unreadable: 0,
    };
    const ignoreFingerprints: Record<string, string> = {};
    let truncated = false;

    for (const root of roots) {
      throwIfAborted(signal);

      const fileDiscoveryService = new FileDiscoveryService(root, {
        respectGitIgnore: this.settings.respectGitIgnore,
        respectM31aIgnore: this.settings.respectM31aIgnore,
        customIgnoreFilePaths: this.settings.customIgnoreFilePaths,
      });

      const ignoreRules = this.buildIgnoreRules(fileDiscoveryService);
      ignoreFingerprints[root] = ignoreRules.getFingerprint();
      const dirFilter = ignoreRules.getDirectoryFilter();
      const fileFilter = ignoreRules.getFileFilter();

      const posixRoot = toPosix(root);
      let rootCount = 0;

      let candidateRelativePaths: string[] = [];
      try {
        const crawler = new fdir()
          .withRelativePaths()
          .withPathSeparator('/')
          .filter((relPath, isDirectory) => {
            if (isDirectory) {
              return false;
            }
            if (rootCount >= this.settings.maxFiles) {
              truncated = true;
              return false;
            }
            if (fileFilter(relPath) || this.isExplicitlyExcluded(relPath)) {
              skipped.ignored++;
              return false;
            }
            rootCount++;
            return true;
          })
          .exclude((_, dirPath) => {
            const relDir = path.posix.relative(posixRoot, toPosix(dirPath));
            if (!relDir || relDir === '.') {
              return false;
            }
            const relWithSlash = relDir.endsWith('/') ? relDir : `${relDir}/`;
            if (
              dirFilter(relWithSlash) ||
              this.isExplicitlyExcluded(relWithSlash)
            ) {
              skipped.ignored++;
              return true;
            }
            return false;
          });

        candidateRelativePaths = await crawler.crawl(root).withPromise();
      } catch {
        skipped.unreadable++;
        continue;
      }

      for (let i = 0; i < candidateRelativePaths.length; i++) {
        if (i % 250 === 0) {
          throwIfAborted(signal);
        }

        const relPosix = toPosix(candidateRelativePaths[i]);
        if (hasBlockedPathSegment(relPosix)) {
          skipped.ignored++;
          continue;
        }

        const candidateAbs = path.resolve(root, relPosix);
        const validation = this.validateContainment(
          root,
          candidateAbs,
          fileDiscoveryService,
          workspaceContext,
        );

        if (!validation.allowed) {
          if (validation.reason === 'symlink_escape') {
            skipped.symlinkEscapes++;
          } else if (validation.reason === 'ignored') {
            skipped.ignored++;
          } else {
            skipped.unreadable++;
          }
          continue;
        }

        const canonicalKey = normalizePath(validation.realPath);
        if (seenFiles.has(canonicalKey)) {
          continue;
        }
        seenFiles.add(canonicalKey);

        files.push({
          filePath: toAbsolutePath(validation.realPath),
          workspaceRoot: root,
          relativePath: toPosix(path.relative(root, validation.realPath)),
          mtimeMs: validation.stat.mtimeMs,
          size: validation.stat.size,
        });
      }
    }

    files.sort((a, b) => a.filePath.localeCompare(b.filePath));

    return {
      roots,
      files,
      truncated,
      skipped,
      ignoreFingerprints,
    };
  }

  /**
   * Validates one incremental-update candidate with the same canonicalization,
   * ignore, exclusion, and workspace-containment rules used by full discovery.
   */
  validateFile(
    workspaceContext: WorkspaceContext,
    candidatePath: string,
  ):
    | { allowed: true; file: DiscoveredSourceFile }
    | {
        allowed: false;
        reason: 'symlink_escape' | 'ignored' | 'unreadable';
      } {
    const candidateAbs = path.resolve(
      workspaceContext.targetDir,
      candidatePath,
    );
    const root = this.resolveWorkspaceRoots(workspaceContext).find((dir) =>
      isSubpath(dir, candidateAbs),
    );
    if (!root) {
      return { allowed: false, reason: 'symlink_escape' };
    }

    const fileDiscoveryService = new FileDiscoveryService(root, {
      respectGitIgnore: this.settings.respectGitIgnore,
      respectM31aIgnore: this.settings.respectM31aIgnore,
      customIgnoreFilePaths: this.settings.customIgnoreFilePaths,
    });
    const validation = this.validateContainment(
      root,
      candidateAbs,
      fileDiscoveryService,
      workspaceContext,
    );
    if (!validation.allowed) {
      return validation;
    }

    return {
      allowed: true,
      file: {
        filePath: toAbsolutePath(validation.realPath),
        workspaceRoot: root,
        relativePath: toPosix(path.relative(root, validation.realPath)),
        mtimeMs: validation.stat.mtimeMs,
        size: validation.stat.size,
      },
    };
  }

  private buildIgnoreRules(fileDiscoveryService: FileDiscoveryService): Ignore {
    if (
      !this.settings.respectGitIgnore &&
      !this.settings.respectM31aIgnore &&
      this.settings.customIgnoreFilePaths.length === 0
    ) {
      const ignore = new Ignore();
      ignore.add(DEFAULT_IMPACT_DIRECTORY_EXCLUDES.map((d) => `${d}/`));
      return ignore;
    }
    const rules = loadIgnoreRules(fileDiscoveryService, [
      ...DEFAULT_IMPACT_DIRECTORY_EXCLUDES,
    ]);
    if (this.settings.excludePatterns.length > 0) {
      rules.add(this.settings.excludePatterns);
    }
    return rules;
  }

  /**
   * Validates that a file path stays strictly within its workspace root after symlink resolution
   * and satisfies ignore rules.
   */
  validateContainment(
    workspaceRoot: string,
    candidateAbsPath: string,
    fileDiscoveryService: FileDiscoveryService,
    workspaceContext: WorkspaceContext,
  ):
    | { allowed: true; realPath: string; stat: fs.Stats }
    | {
        allowed: false;
        reason: 'symlink_escape' | 'ignored' | 'unreadable';
      } {
    let lstat: fs.Stats;
    try {
      lstat = fs.lstatSync(candidateAbsPath);
    } catch {
      return { allowed: false, reason: 'unreadable' };
    }

    let realPath: string;
    try {
      realPath = resolveToRealPath(candidateAbsPath);
    } catch {
      return { allowed: false, reason: 'unreadable' };
    }

    const realRoot = resolveToRealPath(workspaceRoot);
    if (
      !isSubpath(realRoot, realPath) ||
      !workspaceContext.isPathWithinWorkspace(realPath)
    ) {
      return { allowed: false, reason: 'symlink_escape' };
    }

    let targetStat = lstat;
    if (lstat.isSymbolicLink()) {
      try {
        targetStat = fs.statSync(realPath);
      } catch {
        return { allowed: false, reason: 'unreadable' };
      }
    }

    if (!targetStat.isFile()) {
      return { allowed: false, reason: 'unreadable' };
    }

    // Check ignore rules against logical path, and resolved symlink target only if different
    if (
      fileDiscoveryService.shouldIgnoreFile(candidateAbsPath, {
        respectGitIgnore: this.settings.respectGitIgnore,
        respectM31aIgnore: this.settings.respectM31aIgnore,
        isSymbolicLink: lstat.isSymbolicLink(),
      }) ||
      (realPath !== candidateAbsPath &&
        fileDiscoveryService.shouldIgnoreFile(realPath, {
          respectGitIgnore: this.settings.respectGitIgnore,
          respectM31aIgnore: this.settings.respectM31aIgnore,
        }))
    ) {
      return { allowed: false, reason: 'ignored' };
    }

    const relReal = toPosix(path.relative(realRoot, realPath));
    if (hasBlockedPathSegment(relReal) || this.isExplicitlyExcluded(relReal)) {
      return { allowed: false, reason: 'ignored' };
    }

    return { allowed: true, realPath, stat: targetStat };
  }

  /**
   * Validates and reads a single discovered file if it is a non-binary text file within size limits.
   */
  async readSourceText(
    filePath: string,
    knownSize?: number,
  ): Promise<
    | { ok: true; content: string; contentHash: string }
    | { ok: false; reason: 'too_large' | 'binary' | 'unreadable' }
  > {
    try {
      const size = knownSize ?? (await fs.promises.stat(filePath)).size;
      if (size > this.settings.maxFileSizeBytes) {
        return { ok: false, reason: 'too_large' };
      }
      const buffer = await fs.promises.readFile(filePath);
      if (buffer.length > this.settings.maxFileSizeBytes) {
        return { ok: false, reason: 'too_large' };
      }
      if (await isBinaryFile(buffer, buffer.length)) {
        return { ok: false, reason: 'binary' };
      }
      const content = buffer.toString('utf8');
      const contentHash = crypto
        .createHash('sha256')
        .update(buffer)
        .digest('hex');
      return { ok: true, content, contentHash };
    } catch {
      return { ok: false, reason: 'unreadable' };
    }
  }
}
