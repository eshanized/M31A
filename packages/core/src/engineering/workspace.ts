/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { dump as yamlDump, load as yamlLoad } from 'js-yaml';
import { withPathLock } from '../utils/pathMutex.js';
import { writeFileAtomic, sha256Hex } from './io.js';
import {
  SPACE_SUBDIRECTORIES,
  ensureSpaceGitignoreRules,
  inspectGitignoreForSpace,
  resolveSpaceDocumentPath,
  type GitignoreSpaceStatus,
} from './paths.js';
import {
  ALLOWED_DOCUMENT_TRANSITIONS,
  SpaceDocumentMetadataSchema,
  type DiscoveredSpaceDocument,
  type SpaceDocumentCategory,
  type SpaceDocumentMetadata,
  type SpaceDocumentStatus,
  type SpaceDocumentType,
} from './types.js';

export interface SpaceInspectionReport {
  m31aDirExists: boolean;
  existingM31aEntries: string[];
  spaceDirExists: boolean;
  isValidWorkspace: boolean;
  existingDocuments: DiscoveredSpaceDocument[];
  untrackedSpaceFiles: string[];
  conflicts: string[];
  gitignoreStatus: GitignoreSpaceStatus;
}

export interface WorkspaceInitOptions {
  projectName?: string;
  configureGitignore?: boolean;
  createIndexIfMissing?: boolean;
}

export interface WorkspaceInitResult {
  spaceDir: string;
  createdDirectories: string[];
  preservedM31aEntries: string[];
  preservedSpaceFiles: string[];
  createdFiles: string[];
  conflicts: string[];
  gitignoreUpdated: boolean;
  gitignoreAddedRules: string[];
}

export interface WriteDocumentOptions {
  allowCreate?: boolean;
  allowOverwrite?: boolean;
  expectedVersion?: number;
  forceUserAuthored?: boolean;
  allowApprovedRevision?: boolean;
}

export interface DocumentReferenceIssue {
  sourcePath: string;
  sourceDocId: string;
  missingReference: string;
  reason: string;
}

const FRONTMATTER_REGEX = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;
const DOC_ID_REF_REGEX = /\b(?:PRD|TRD|ADR|WP|MS|RES|DOC)-[A-Z0-9-]+\b/g;
const SPACE_PATH_REF_REGEX =
  /(?:product|technology|discovery|delivery|governance)\/[A-Za-z0-9._/-]+\.md\b/g;

export function parseSpaceDocument(content: string): {
  metadata: SpaceDocumentMetadata | null;
  body: string;
  parseError?: string;
} {
  const match = FRONTMATTER_REGEX.exec(content);
  if (!match) {
    return {
      metadata: null,
      body: content,
      parseError: 'Missing YAML frontmatter header (--- ... ---).',
    };
  }

  try {
    const parsedRaw: unknown = yamlLoad(match[1]);
    const validated = SpaceDocumentMetadataSchema.safeParse(parsedRaw);
    if (!validated.success) {
      return {
        metadata: null,
        body: match[2],
        parseError: validated.error.issues
          .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
          .join('; '),
      };
    }
    return {
      metadata: validated.data,
      body: match[2],
    };
  } catch (error) {
    return {
      metadata: null,
      body: match[2],
      parseError: String(error),
    };
  }
}

export function renderSpaceDocument(
  metadata: SpaceDocumentMetadata,
  body: string,
): string {
  const cleanMeta: Record<string, unknown> = {
    docId: metadata.docId,
    title: metadata.title,
    type: metadata.type,
    category: metadata.category,
    version: metadata.version,
    status: metadata.status,
    createdAt: metadata.createdAt,
    updatedAt: metadata.updatedAt,
    relatedDocs: metadata.relatedDocs,
  };
  if (metadata.approvedBy) {
    cleanMeta['approvedBy'] = metadata.approvedBy;
  }
  if (metadata.approvedAt) {
    cleanMeta['approvedAt'] = metadata.approvedAt;
  }
  if (metadata.supersededBy) {
    cleanMeta['supersededBy'] = metadata.supersededBy;
  }
  if (metadata.sourceRevision) {
    cleanMeta['sourceRevision'] = metadata.sourceRevision;
  }

  const frontmatter = yamlDump(cleanMeta, {
    lineWidth: 100,
    noRefs: true,
  });
  const normalizedBody = body.endsWith('\n') ? body : `${body}\n`;
  return `---\n${frontmatter.trimEnd()}\n---\n\n${normalizedBody.replace(/^\n+/, '')}`;
}

function extractHeadings(markdownBody: string): string[] {
  return markdownBody
    .split(/\r?\n/)
    .filter((line) => /^#{1,4}\s+/.test(line))
    .map((line) => line.replace(/^#{1,4}\s+/, '').trim());
}

function collectFilesRecursive(
  dir: string,
  baseDir: string,
  results: string[] = [],
): string[] {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      continue;
    }
    if (entry.isDirectory()) {
      collectFilesRecursive(full, baseDir, results);
    } else if (entry.isFile()) {
      results.push(path.relative(baseDir, full).replace(/\\/g, '/'));
    }
  }
  return results.sort();
}

export function inferCategoryFromPath(
  relativePath: string,
): SpaceDocumentCategory {
  if (relativePath.startsWith('product/')) return 'product';
  if (relativePath.startsWith('technology/')) return 'technology';
  if (relativePath.startsWith('discovery/')) return 'discovery';
  if (relativePath.startsWith('delivery/')) return 'delivery';
  if (relativePath.startsWith('governance/')) return 'governance';
  return 'root';
}

export function inferTypeFromPath(relativePath: string): SpaceDocumentType {
  const base = path.posix.basename(relativePath, '.md').toUpperCase();
  if (relativePath.startsWith('discovery/research/')) return 'RESEARCH';
  if (relativePath.startsWith('delivery/work-packages/')) return 'WORK_PACKAGE';
  if (relativePath.startsWith('governance/ADR/')) return 'ADR';
  const knownTypes: readonly SpaceDocumentType[] = [
    'INDEX',
    'CHARTER',
    'VISION',
    'PRD',
    'BRD',
    'PERSONAS',
    'USER_JOURNEYS',
    'FEATURE_CATALOG',
    'PRODUCT_METRICS',
    'TRD',
    'ARCHITECTURE',
    'SYSTEM_DESIGN',
    'DOMAIN_MODEL',
    'DATA_MODEL',
    'API_CONTRACTS',
    'INTEGRATION_SPEC',
    'SECURITY_MODEL',
    'PERFORMANCE_RELIABILITY',
    'RESEARCH_INDEX',
    'MILESTONE_MAP',
    'ACCEPTANCE_MATRIX',
    'QUALITY_PLAN',
    'TEST_STRATEGY',
    'RELEASE_STRATEGY',
    'DEPLOYMENT_GUIDE',
    'OPERATIONS_RUNBOOK',
    'MIGRATION_PLAN',
    'RISK_REGISTER',
    'DECISION_INDEX',
  ];
  const matched = knownTypes.find((t) => t === base);
  return matched ?? 'CUSTOM';
}

export class EngineeringWorkspaceManager {
  constructor(
    readonly projectRoot: string,
    readonly m31aDir: string,
    readonly spaceDir: string,
  ) {}

  async inspectWorkspace(): Promise<SpaceInspectionReport> {
    const m31aDirExists = fs.existsSync(this.m31aDir);
    const existingM31aEntries = m31aDirExists
      ? fs
          .readdirSync(this.m31aDir)
          .filter((name) => name !== '.space')
          .sort()
      : [];

    const spaceDirExists = fs.existsSync(this.spaceDir);
    const existingDocuments = spaceDirExists
      ? await this.discoverDocuments()
      : [];

    const allFiles = spaceDirExists
      ? collectFilesRecursive(this.spaceDir, this.spaceDir)
      : [];
    const untrackedSpaceFiles = allFiles.filter((f) => !f.endsWith('.md'));

    const conflicts: string[] = [];
    for (const doc of existingDocuments) {
      if (!doc.metadata) {
        conflicts.push(
          `Existing document '${doc.relativePath}' lacks valid M31A Engineering Workspace frontmatter (${doc.parseError}).`,
        );
      }
    }
    if (untrackedSpaceFiles.length > 0) {
      conflicts.push(
        `Non-markdown files present inside .m31a/.space/: ${untrackedSpaceFiles.join(', ')}.`,
      );
    }

    const hasIndex = existingDocuments.some(
      (d) => d.relativePath === 'INDEX.md',
    );
    const isValidWorkspace =
      spaceDirExists &&
      hasIndex &&
      existingDocuments.some((d) => d.metadata !== null);

    return {
      m31aDirExists,
      existingM31aEntries,
      spaceDirExists,
      isValidWorkspace,
      existingDocuments,
      untrackedSpaceFiles,
      conflicts,
      gitignoreStatus: inspectGitignoreForSpace(this.projectRoot),
    };
  }

  async initializeWorkspace(
    options: WorkspaceInitOptions = {},
  ): Promise<WorkspaceInitResult> {
    return withPathLock(`space-init:${this.spaceDir}`, async () => {
      const inspection = await this.inspectWorkspace();
      const createdDirectories: string[] = [];
      const createdFiles: string[] = [];
      const preservedSpaceFiles = inspection.existingDocuments.map(
        (d) => d.relativePath,
      );

      if (!fs.existsSync(this.m31aDir)) {
        await fs.promises.mkdir(this.m31aDir, { recursive: true });
        createdDirectories.push('.m31a');
      }

      if (!fs.existsSync(this.spaceDir)) {
        await fs.promises.mkdir(this.spaceDir, { recursive: true });
        createdDirectories.push('.m31a/.space');
      }

      for (const subdir of SPACE_SUBDIRECTORIES) {
        const { absolutePath } = resolveSpaceDocumentPath(
          this.spaceDir,
          subdir,
        );
        if (!fs.existsSync(absolutePath)) {
          await fs.promises.mkdir(absolutePath, { recursive: true });
          createdDirectories.push(`.m31a/.space/${subdir}`);
        }
      }

      let gitignoreUpdated = false;
      let gitignoreAddedRules: string[] = [];
      if (options.configureGitignore !== false) {
        const gitRes = ensureSpaceGitignoreRules(this.projectRoot);
        gitignoreUpdated = gitRes.updated;
        gitignoreAddedRules = gitRes.addedRules;
      }

      if (options.createIndexIfMissing !== false) {
        const indexPath = path.join(this.spaceDir, 'INDEX.md');
        if (!fs.existsSync(indexPath)) {
          await this.syncIndexDocument(
            options.projectName ?? path.basename(this.projectRoot),
          );
          createdFiles.push('INDEX.md');
        }
      }

      return {
        spaceDir: this.spaceDir,
        createdDirectories,
        preservedM31aEntries: inspection.existingM31aEntries,
        preservedSpaceFiles,
        createdFiles,
        conflicts: inspection.conflicts,
        gitignoreUpdated,
        gitignoreAddedRules,
      };
    });
  }

  async discoverDocuments(): Promise<DiscoveredSpaceDocument[]> {
    if (!fs.existsSync(this.spaceDir)) {
      return [];
    }
    const files = collectFilesRecursive(this.spaceDir, this.spaceDir).filter(
      (f) => f.endsWith('.md'),
    );

    const discovered: DiscoveredSpaceDocument[] = [];
    for (const relPath of files) {
      const { normalizedRelative, absolutePath } = resolveSpaceDocumentPath(
        this.spaceDir,
        relPath,
      );
      const raw = await fs.promises.readFile(absolutePath, 'utf8');
      const parsed = parseSpaceDocument(raw);
      const docRefs = new Set<string>();
      for (const match of parsed.body.matchAll(DOC_ID_REF_REGEX)) {
        docRefs.add(match[0]);
      }
      const pathRefs = new Set<string>();
      for (const match of parsed.body.matchAll(SPACE_PATH_REF_REGEX)) {
        pathRefs.add(match[0]);
      }
      if (parsed.metadata) {
        for (const r of parsed.metadata.relatedDocs) {
          if (r.endsWith('.md')) {
            pathRefs.add(r);
          } else {
            docRefs.add(r);
          }
        }
      }

      discovered.push({
        relativePath: normalizedRelative,
        absolutePath,
        metadata: parsed.metadata,
        parseError: parsed.parseError,
        contentHash: sha256Hex(raw),
        lineCount: raw.split(/\r?\n/).length,
        headings: extractHeadings(parsed.body),
        referencedIds: [...docRefs].sort(),
        referencedPaths: [...pathRefs].sort(),
      });
    }

    return discovered;
  }

  async readDocument(relativePath: string): Promise<{
    relativePath: string;
    absolutePath: string;
    rawContent: string;
    metadata: SpaceDocumentMetadata | null;
    body: string;
    contentHash: string;
    parseError?: string;
  } | null> {
    const { normalizedRelative, absolutePath } = resolveSpaceDocumentPath(
      this.spaceDir,
      relativePath,
    );
    if (!fs.existsSync(absolutePath)) {
      return null;
    }
    const rawContent = await fs.promises.readFile(absolutePath, 'utf8');
    const parsed = parseSpaceDocument(rawContent);
    return {
      relativePath: normalizedRelative,
      absolutePath,
      rawContent,
      metadata: parsed.metadata,
      body: parsed.body,
      contentHash: sha256Hex(rawContent),
      parseError: parsed.parseError,
    };
  }

  async writeDocument(
    relativePath: string,
    metadata: SpaceDocumentMetadata,
    body: string,
    options: WriteDocumentOptions = {},
  ): Promise<{
    relativePath: string;
    absolutePath: string;
    metadata: SpaceDocumentMetadata;
    contentHash: string;
    previousVersion?: number;
  }> {
    const { normalizedRelative, absolutePath } = resolveSpaceDocumentPath(
      this.spaceDir,
      relativePath,
    );

    return withPathLock(`space-doc:${absolutePath}`, async () => {
      const exists = fs.existsSync(absolutePath);
      let previousVersion: number | undefined;

      if (exists) {
        const existingRaw = await fs.promises.readFile(absolutePath, 'utf8');
        const existingParsed = parseSpaceDocument(existingRaw);

        if (!existingParsed.metadata && !options.forceUserAuthored) {
          throw new Error(
            `Refusing to silently overwrite user-authored file '${normalizedRelative}' without structured M31A frontmatter.`,
          );
        }

        if (existingParsed.metadata) {
          previousVersion = existingParsed.metadata.version;
          if (
            options.expectedVersion !== undefined &&
            existingParsed.metadata.version !== options.expectedVersion
          ) {
            throw new Error(
              `Version conflict writing '${normalizedRelative}': expected v${options.expectedVersion}, found v${existingParsed.metadata.version}.`,
            );
          }
          if (
            existingParsed.metadata.status === 'approved' &&
            !options.allowApprovedRevision
          ) {
            throw new Error(
              `Refusing to silently overwrite approved document '${normalizedRelative}'. Create a new revision or transition to in_review first.`,
            );
          }
        }

        if (!options.allowOverwrite && options.expectedVersion === undefined) {
          throw new Error(
            `Document '${normalizedRelative}' already exists. Pass allowOverwrite or expectedVersion to update safely.`,
          );
        }
      } else if (options.allowCreate === false) {
        throw new Error(
          `Document '${normalizedRelative}' does not exist and allowCreate is false.`,
        );
      }

      const rendered = renderSpaceDocument(metadata, body);
      const contentHash = sha256Hex(rendered);
      const finalMetadata: SpaceDocumentMetadata = {
        ...metadata,
        contentHash,
      };
      await writeFileAtomic(absolutePath, rendered, 0o644);

      return {
        relativePath: normalizedRelative,
        absolutePath,
        metadata: finalMetadata,
        contentHash,
        previousVersion,
      };
    });
  }

  async transitionDocumentStatus(
    relativePath: string,
    targetStatus: SpaceDocumentStatus,
    actor: string,
    options: { supersededBy?: string } = {},
  ): Promise<{
    previousStatus: SpaceDocumentStatus;
    metadata: SpaceDocumentMetadata;
    contentHash: string;
  }> {
    const existing = await this.readDocument(relativePath);
    if (!existing) {
      throw new Error(`Document '${relativePath}' not found.`);
    }
    if (!existing.metadata) {
      throw new Error(
        `Document '${relativePath}' does not have valid metadata (${existing.parseError}).`,
      );
    }

    const currentStatus = existing.metadata.status;
    const allowed = ALLOWED_DOCUMENT_TRANSITIONS[currentStatus];
    if (!allowed.includes(targetStatus)) {
      throw new Error(
        `Invalid document lifecycle transition for '${relativePath}': '${currentStatus}' -> '${targetStatus}'. Allowed: ${allowed.join(', ') || 'none'}.`,
      );
    }

    if (targetStatus === 'approved' && !actor.trim()) {
      throw new Error('Approving a specification requires an explicit actor.');
    }

    const now = new Date().toISOString();
    const updatedMeta: SpaceDocumentMetadata = {
      ...existing.metadata,
      status: targetStatus,
      version: existing.metadata.version + 1,
      updatedAt: now,
      ...(targetStatus === 'approved'
        ? { approvedBy: actor, approvedAt: now }
        : {}),
      ...(targetStatus === 'superseded' && options.supersededBy
        ? { supersededBy: options.supersededBy }
        : {}),
    };

    const written = await this.writeDocument(
      relativePath,
      updatedMeta,
      existing.body,
      {
        allowOverwrite: true,
        expectedVersion: existing.metadata.version,
        allowApprovedRevision: true,
      },
    );

    return {
      previousStatus: currentStatus,
      metadata: written.metadata,
      contentHash: written.contentHash,
    };
  }

  async validateDocumentReferences(): Promise<DocumentReferenceIssue[]> {
    const docs = await this.discoverDocuments();
    const byId = new Map<string, DiscoveredSpaceDocument>();
    const byPath = new Set<string>();

    for (const doc of docs) {
      byPath.add(doc.relativePath);
      if (doc.metadata) {
        byId.set(doc.metadata.docId, doc);
      }
    }

    const issues: DocumentReferenceIssue[] = [];
    for (const doc of docs) {
      if (!doc.metadata) {
        continue;
      }
      for (const relRef of doc.metadata.relatedDocs) {
        const isPathRef = relRef.endsWith('.md');
        const exists = isPathRef ? byPath.has(relRef) : byId.has(relRef);
        if (!exists) {
          issues.push({
            sourcePath: doc.relativePath,
            sourceDocId: doc.metadata.docId,
            missingReference: relRef,
            reason: isPathRef
              ? `Related document path '${relRef}' does not exist in .m31a/.space/.`
              : `Related document ID '${relRef}' does not match any workspace document.`,
          });
        }
      }
      for (const inlinePath of doc.referencedPaths) {
        if (!byPath.has(inlinePath)) {
          issues.push({
            sourcePath: doc.relativePath,
            sourceDocId: doc.metadata.docId,
            missingReference: inlinePath,
            reason: `Referenced document path '${inlinePath}' does not exist in .m31a/.space/.`,
          });
        }
      }
    }

    return issues;
  }

  async syncIndexDocument(
    projectName?: string,
  ): Promise<SpaceDocumentMetadata> {
    const docs = await this.discoverDocuments();
    const existingIndex = await this.readDocument('INDEX.md');
    const now = new Date().toISOString();
    const resolvedName = projectName ?? path.basename(this.projectRoot);

    const rows = docs
      .filter((d) => d.relativePath !== 'INDEX.md')
      .map((d) => {
        const id = d.metadata?.docId ?? 'UNTRACKED';
        const type = d.metadata?.type ?? inferTypeFromPath(d.relativePath);
        const status = d.metadata?.status ?? 'unstructured';
        const ver = d.metadata ? `v${d.metadata.version}` : '-';
        const related =
          d.metadata && d.metadata.relatedDocs.length > 0
            ? d.metadata.relatedDocs.join(', ')
            : '—';
        return `| \`${id}\` | [${d.relativePath}](./${d.relativePath}) | ${type} | ${status} | ${ver} | ${related} |`;
      });

    const body = [
      `# ${resolvedName} — M31A Engineering Workspace`,
      '',
      '## Workspace Purpose',
      '',
      'This `.m31a/.space/` Engineering Workspace holds long-lived, human-readable product specifications, technical specifications, architecture decisions, discovery research, and delivery definitions for this repository. Operational task queues, transcripts, and validation execution state are stored separately in M31A project runtime storage.',
      '',
      '## Directory Structure',
      '',
      '- `product/` — Charter, PRD, and applicable product specifications',
      '- `technology/` — TRD, architecture, system design, and technical contracts',
      '- `discovery/` — Evidence-backed codebase and technical research (`RESEARCH_INDEX.md`, `research/`)',
      '- `delivery/` — Milestones, acceptance matrix, quality & test strategies, and Work Packages (`work-packages/`)',
      '- `governance/` — Architecture Decision Records (`DECISION_INDEX.md`, `ADR/`)',
      '',
      '## Document Catalogue',
      '',
      '| Document ID | Path | Type | Status | Revision | Related |',
      '| --- | --- | --- | --- | --- | --- |',
      ...(rows.length > 0
        ? rows
        : ['| — | _No specification documents created yet_ | — | — | — | — |']),
      '',
      '## Project References',
      '',
      `- Project Root: \`${this.projectRoot}\``,
      '- Runtime Operational Store: Managed externally by M31A project-scoped storage (not stored in `.m31a/.space/`)',
      '',
    ].join('\n');

    const prevVersion = existingIndex?.metadata?.version ?? 0;
    const metadata: SpaceDocumentMetadata = {
      docId: existingIndex?.metadata?.docId ?? 'DOC-INDEX',
      title: `${resolvedName} Engineering Workspace Index`,
      type: 'INDEX',
      category: 'root',
      version: prevVersion + 1,
      status: existingIndex?.metadata?.status ?? 'draft',
      createdAt: existingIndex?.metadata?.createdAt ?? now,
      updatedAt: now,
      relatedDocs: docs
        .filter((d) => d.relativePath !== 'INDEX.md' && d.metadata)
        .map((d) => d.metadata!.docId),
    };

    const written = await this.writeDocument('INDEX.md', metadata, body, {
      allowCreate: true,
      allowOverwrite: true,
      expectedVersion: existingIndex?.metadata?.version,
      forceUserAuthored: false,
      allowApprovedRevision: true,
    });
    return written.metadata;
  }
}
