/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('../config/storage.js');
vi.unmock('../config/projectRegistry.js');
vi.unmock('../config/storageMigration.js');

import { Config } from '../config/config.js';
import { Storage } from '../config/storage.js';
import { TaskStatus } from '../services/trackerTypes.js';
import { TeamService } from '../agents/team/service.js';
import {
  EngineeringPlanReviewerAgent,
  EngineeringResearcherAgent,
  EngineeringVerifierAgent,
} from '../agents/engineering-agents.js';
import {
  SpaceManageTool,
  SpaceQueryTool,
  SpaceValidateTool,
} from '../tools/engineeringSpaceTools.js';
import {
  EngineeringLifecycleService,
  EngineeringWorkspaceManager,
  ensureSpaceGitignoreRules,
  inferCategoryFromPath,
  inferTypeFromPath,
  inspectGitignoreForSpace,
  mapCanonicalStatusToTrackerStatus,
  normalizeSpaceRelativePath,
  parseSpaceDocument,
  redactSecrets,
  renderSpaceDocument,
  resolveAuthoritativeProjectRoot,
  resolveEngineeringPaths,
  resolveSpaceDocumentPath,
  writeFileAtomic,
} from './index.js';
import type { ImpactService } from '../impact/service.js';
import type { WorktreeService } from '../services/worktreeService.js';

describe('Engineering Workspace Comprehensive 100% Coverage', () => {
  let tempRoot: string;
  let homeDir: string;
  let projectDir: string;
  let config: Config;

  beforeEach(async () => {
    tempRoot = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'm31a-eng-cov-'),
    );
    homeDir = path.join(tempRoot, 'home');
    projectDir = path.join(tempRoot, 'repo');
    await fs.promises.mkdir(homeDir, { recursive: true });
    await fs.promises.mkdir(path.join(projectDir, 'src'), { recursive: true });
    await fs.promises.writeFile(
      path.join(projectDir, 'package.json'),
      JSON.stringify({
        name: 'cov-repo',
        version: '1.0.0',
        scripts: { test: 'vitest run', lint: 'eslint .', typecheck: 'tsc' },
        dependencies: { react: '^19.0.0', express: '^5.0.0', yargs: '^17.0.0' },
        devDependencies: { vitest: '^3.0.0', typescript: '^5.0.0' },
      }),
      'utf8',
    );
    await fs.promises.writeFile(
      path.join(projectDir, 'src', 'a.ts'),
      'export const a = 1;\n',
      'utf8',
    );
    await fs.promises.writeFile(
      path.join(projectDir, 'src', 'b.ts'),
      'export const b = 2;\n',
      'utf8',
    );
    vi.stubEnv('M31A_HOME', homeDir);

    config = new Config({
      sessionId: 'cov-sess',
      targetDir: projectDir,
      cwd: projectDir,
      debugMode: false,
      model: 'meta/llama-3.1-70b-instruct',
      interactive: false,
    });
    await config.initialize();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await config.dispose();
    vi.unstubAllEnvs();
    await fs.promises.rm(tempRoot, { recursive: true, force: true });
  });

  it('covers io.ts atomic write retries, cleanup, and secret redaction', async () => {
    const outFile = path.join(tempRoot, 'atomic.txt');

    // Retryable EBUSY followed by success
    const origRename = fs.promises.rename.bind(fs.promises);
    let calls = 0;
    vi.spyOn(fs.promises, 'rename').mockImplementation(async (oldP, newP) => {
      calls++;
      if (calls === 1) {
        const err = new Error('busy') as NodeJS.ErrnoException;
        err.code = 'EBUSY';
        throw err;
      }
      return origRename(oldP, newP);
    });
    await writeFileAtomic(outFile, 'hello', 0o600);
    expect(await fs.promises.readFile(outFile, 'utf8')).toBe('hello');

    // Non-retryable EIO error cleans up temp file
    vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(
      Object.assign(new Error('io'), { code: 'EIO' }),
    );
    await expect(writeFileAtomic(outFile, 'fail')).rejects.toThrow('io');

    // Non-object error triggers handle close cleanup when writeFile fails
    const fakeHandle = {
      writeFile: vi.fn().mockRejectedValue('raw-string-error'),
      sync: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    };
    vi.spyOn(fs.promises, 'open').mockResolvedValueOnce(
      fakeHandle as unknown as fs.promises.FileHandle,
    );
    await expect(writeFileAtomic(outFile, 'fail2')).rejects.toBe(
      'raw-string-error',
    );
    expect(fakeHandle.close).toHaveBeenCalled();

    // Non-object error in rename triggers !isRetryableRenameError
    vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce('plain-err');
    await expect(writeFileAtomic(outFile, 'fail3')).rejects.toBe('plain-err');

    const redacted = redactSecrets(
      'sk-1234567890abcdefghij ghp_1234567890123456789012 Bearer abcdefghijklmno API_KEY=mysecret123',
    );
    expect(redacted).toContain('[REDACTED_API_KEY]');
    expect(redacted).toContain('[REDACTED_GITHUB_TOKEN]');
    expect(redacted).toContain('[REDACTED_TOKEN]');
    expect(redacted).toContain('[REDACTED]');
  });

  it('covers paths.ts edge cases, git root resolution, symlinks, and gitignore variants', async () => {
    expect(() => resolveAuthoritativeProjectRoot('   ')).toThrow(/empty/i);
    expect(() => resolveAuthoritativeProjectRoot('bad\npath')).toThrow(
      /Invalid project root/i,
    );

    // Git root resolution when passing nested subdir
    const gitProj = path.join(tempRoot, 'git-proj');
    const nested = path.join(gitProj, 'packages', 'sub');
    await fs.promises.mkdir(path.join(gitProj, '.git'), { recursive: true });
    await fs.promises.mkdir(nested, { recursive: true });
    expect(resolveAuthoritativeProjectRoot(nested)).toBe(gitProj);

    // Runtime dir inside spaceDir invariant check
    const fakeStorage = {
      getProjectRoot: () => projectDir,
      getM31aDir: () => path.join(projectDir, '.m31a'),
      getEngineeringSpaceDir: () => path.join(projectDir, '.m31a', '.space'),
      getProjectRuntimeEngineeringDir: () =>
        path.join(projectDir, '.m31a', '.space', 'bad-runtime'),
    } as unknown as Storage;
    expect(() => resolveEngineeringPaths(fakeStorage)).toThrow(
      /runtime engineering state must not live inside/i,
    );

    expect(() => normalizeSpaceRelativePath('  ')).toThrow(/empty/i);
    expect(() => normalizeSpaceRelativePath('bad\tpath.md')).toThrow(
      /Invalid workspace path/i,
    );
    expect(() => normalizeSpaceRelativePath('C:\\foo.md')).toThrow(/relative/i);
    expect(() => normalizeSpaceRelativePath('.')).toThrow(/traversal/i);
    expect(() => normalizeSpaceRelativePath('product/key.key')).toThrow(
      /secret/i,
    );

    // Symlink intermediate directory & absolute path inside spaceDir
    const spaceDir = path.join(projectDir, '.m31a', '.space');
    const realSub = path.join(spaceDir, 'product');
    await fs.promises.mkdir(realSub, { recursive: true });
    const absInside = path.join(realSub, 'PRD.md');
    expect(
      resolveSpaceDocumentPath(spaceDir, 'product/PRD.md').absolutePath,
    ).toBe(absInside);

    const symDir = path.join(spaceDir, 'linked');
    await fs.promises.symlink(realSub, symDir);
    expect(() => resolveSpaceDocumentPath(spaceDir, 'linked/PRD.md')).toThrow(
      /Symbolic links are not permitted/i,
    );

    // Gitignore variants: no .gitignore, broad .m31a/ without negation, already ignored-safe, no trailing newline
    const noGit = path.join(tempRoot, 'no-git');
    await fs.promises.mkdir(noGit, { recursive: true });
    expect(inspectGitignoreForSpace(noGit).hasGitignore).toBe(false);
    expect(ensureSpaceGitignoreRules(noGit).updated).toBe(false);

    const broadGit = path.join(tempRoot, 'broad-git');
    await fs.promises.mkdir(broadGit, { recursive: true });
    await fs.promises.writeFile(
      path.join(broadGit, '.gitignore'),
      '.m31a/',
      'utf8',
    );
    const broadStatus = inspectGitignoreForSpace(broadGit);
    expect(broadStatus.spaceDirIgnored).toBe(true);
    expect(broadStatus.recommendedRules).toContain('!/.m31a/');
    expect(ensureSpaceGitignoreRules(broadGit).updated).toBe(true);
    expect(ensureSpaceGitignoreRules(broadGit).updated).toBe(false);

    const alreadyHasRules = path.join(tempRoot, 'already-rules');
    await fs.promises.mkdir(alreadyHasRules, { recursive: true });
    await fs.promises.writeFile(
      path.join(alreadyHasRules, '.gitignore'),
      '!.m31a/.space/\n',
      'utf8',
    );
    expect(ensureSpaceGitignoreRules(alreadyHasRules).updated).toBe(false);
  });

  it('covers runtimeStore.ts migration, error branches, and cached snapshot', async () => {
    const svc = config.getEngineeringService();
    const store = svc.runtimeStore;
    expect(store.getCachedSnapshot()).toBeNull();
    expect(store.getLastMigration()).toBeNull();

    await store.update((d) => {
      d.counters.task = 2;
    });
    expect(store.getCachedSnapshot()?.counters.task).toBe(2);

    // Checksum mismatch
    const raw = JSON.parse(
      await fs.promises.readFile(store.stateFilePath, 'utf8'),
    ) as Record<string, unknown>;
    raw['checksumSha256'] = 'deadbeef';
    await fs.promises.writeFile(
      store.stateFilePath,
      JSON.stringify(raw),
      'utf8',
    );
    await expect(store.load()).rejects.toMatchObject({
      code: 'CHECKSUM_MISMATCH',
    });

    // Invalid v1 envelope
    await fs.promises.writeFile(
      store.stateFilePath,
      JSON.stringify({ schemaVersion: 1, checksumSha256: 'x', state: {} }),
      'utf8',
    );
    await expect(store.load()).rejects.toMatchObject({ code: 'CORRUPT_STATE' });

    // Unsupported schemaVersion > 1
    await fs.promises.writeFile(
      store.stateFilePath,
      JSON.stringify({ schemaVersion: 99 }),
      'utf8',
    );
    await expect(store.load()).rejects.toMatchObject({
      code: 'UNSUPPORTED_SCHEMA',
    });

    // Non-object JSON
    await fs.promises.writeFile(store.stateFilePath, '[]', 'utf8');
    await expect(store.load()).rejects.toMatchObject({ code: 'CORRUPT_STATE' });

    // Unrecognized object
    await fs.promises.writeFile(
      store.stateFilePath,
      JSON.stringify({ foo: 'bar' }),
      'utf8',
    );
    await expect(store.load()).rejects.toMatchObject({ code: 'CORRUPT_STATE' });

    // Invalid v0 state
    await fs.promises.writeFile(
      store.stateFilePath,
      JSON.stringify({
        schemaVersion: 0,
        projectId: '',
        projectRoot: projectDir,
      }),
      'utf8',
    );
    await expect(store.load()).rejects.toMatchObject({ code: 'CORRUPT_STATE' });
  });

  it('covers workspace.ts parsing, category/type inference, discovery, and error branches', async () => {
    expect(inferCategoryFromPath('product/PRD.md')).toBe('product');
    expect(inferCategoryFromPath('technology/TRD.md')).toBe('technology');
    expect(inferCategoryFromPath('discovery/RESEARCH_INDEX.md')).toBe(
      'discovery',
    );
    expect(inferCategoryFromPath('delivery/MILESTONE_MAP.md')).toBe('delivery');
    expect(inferCategoryFromPath('governance/DECISION_INDEX.md')).toBe(
      'governance',
    );
    expect(inferCategoryFromPath('INDEX.md')).toBe('root');

    expect(inferTypeFromPath('discovery/research/RES-1.md')).toBe('RESEARCH');
    expect(inferTypeFromPath('delivery/work-packages/WP-1.md')).toBe(
      'WORK_PACKAGE',
    );
    expect(inferTypeFromPath('governance/ADR/ADR-1.md')).toBe('ADR');
    expect(inferTypeFromPath('product/CUSTOM_NOTE.md')).toBe('CUSTOM');

    expect(parseSpaceDocument('no frontmatter').parseError).toContain(
      'Missing YAML',
    );
    expect(
      parseSpaceDocument('---\ndocId: ""\n---\nbody').parseError,
    ).toBeTruthy();
    expect(parseSpaceDocument('---\n: : :\n---\nbody').parseError).toBeTruthy();

    const m31aDir = path.join(projectDir, '.m31a');
    const spaceDir = path.join(m31aDir, '.space');
    const ws = new EngineeringWorkspaceManager(projectDir, m31aDir, spaceDir);

    // Before init
    expect((await ws.inspectWorkspace()).m31aDirExists).toBe(false);
    expect(await ws.discoverDocuments()).toEqual([]);
    expect(await ws.readDocument('INDEX.md')).toBeNull();

    await expect(
      ws.writeDocument(
        'product/NEW.md',
        {
          docId: 'DOC-NEW',
          title: 'New',
          type: 'CUSTOM',
          category: 'product',
          version: 1,
          status: 'draft',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          relatedDocs: [],
        },
        '# Body',
        { allowCreate: false },
      ),
    ).rejects.toThrow(/allowCreate is false/);

    await ws.initializeWorkspace({
      projectName: 'CovRepo',
      configureGitignore: false,
    });

    // Empty INDEX.md case & non-md file conflict & symlink inside dir ignored by collectFilesRecursive
    await fs.promises.writeFile(path.join(spaceDir, 'notes.txt'), 'hi', 'utf8');
    await fs.promises.symlink(
      path.join(projectDir, 'package.json'),
      path.join(spaceDir, 'sym.md'),
    );
    const insp = await ws.inspectWorkspace();
    expect(insp.untrackedSpaceFiles).toContain('notes.txt');

    // Render with optional fields and test version conflict + transition errors
    const now = new Date().toISOString();
    const meta = {
      docId: 'DOC-A',
      title: 'Doc A',
      type: 'CUSTOM' as const,
      category: 'product' as const,
      version: 1,
      status: 'draft' as const,
      createdAt: now,
      updatedAt: now,
      relatedDocs: ['product/MISSING.md'],
      approvedBy: 'lead',
      approvedAt: now,
      supersededBy: 'DOC-B',
      sourceRevision: 'rev1',
    };
    const rendered = renderSpaceDocument(meta, 'See product/MISSING_INLINE.md');
    expect(parseSpaceDocument(rendered).metadata?.supersededBy).toBe('DOC-B');

    await ws.writeDocument(
      'product/DOC_A.md',
      { ...meta, status: 'draft' },
      'See product/MISSING_INLINE.md',
      { allowCreate: true },
    );

    await expect(
      ws.writeDocument('product/DOC_A.md', { ...meta, version: 2 }, 'update', {
        allowOverwrite: true,
        expectedVersion: 99,
      }),
    ).rejects.toThrow(/Version conflict/);

    await expect(
      ws.writeDocument('product/DOC_A.md', meta, 'update', {}),
    ).rejects.toThrow(/already exists/);

    await expect(
      ws.transitionDocumentStatus('product/NO_SUCH.md', 'in_review', 'alice'),
    ).rejects.toThrow(/not found/);

    await fs.promises.writeFile(
      path.join(spaceDir, 'product', 'PLAIN.md'),
      '# Plain markdown',
      'utf8',
    );
    await expect(
      ws.transitionDocumentStatus('product/PLAIN.md', 'in_review', 'alice'),
    ).rejects.toThrow(/valid metadata/);

    await ws.transitionDocumentStatus('product/DOC_A.md', 'in_review', 'alice');
    await expect(
      ws.transitionDocumentStatus('product/DOC_A.md', 'approved', '   '),
    ).rejects.toThrow(/explicit actor/);

    await ws.transitionDocumentStatus('product/DOC_A.md', 'approved', 'alice');
    const sup = await ws.transitionDocumentStatus(
      'product/DOC_A.md',
      'superseded',
      'alice',
      { supersededBy: 'DOC-B' },
    );
    expect(sup.metadata.supersededBy).toBe('DOC-B');

    const refIssues = await ws.validateDocumentReferences();
    expect(
      refIssues.some((i) => i.missingReference === 'product/MISSING.md'),
    ).toBe(true);
    expect(
      refIssues.some((i) => i.missingReference === 'product/MISSING_INLINE.md'),
    ).toBe(true);

    await ws.syncIndexDocument('CovRepo');
  });

  it('covers discovery.ts, research.ts, specifications.ts, governance.ts, and delivery.ts edge cases', async () => {
    const svc = config.getEngineeringService();
    expect(svc.isWorkspaceInitialized()).toBe(false);

    // Status when .space/ doesn't exist
    const preStatus = await svc.getStatusSummary();
    expect(preStatus.initialized).toBe(false);
    expect(preStatus.consistencyFindings).toEqual([]);

    // Multi-language & package discovery + Impact failure path
    await fs.promises.mkdir(path.join(projectDir, 'packages', 'subpkg'), {
      recursive: true,
    });
    await fs.promises.writeFile(
      path.join(projectDir, 'packages', 'subpkg', 'package.json'),
      JSON.stringify({ name: 'subpkg', version: '0.1.0' }),
      'utf8',
    );
    await fs.promises.writeFile(
      path.join(projectDir, 'Dockerfile'),
      'FROM node\n',
    );
    await fs.promises.writeFile(
      path.join(projectDir, 'SECURITY.md'),
      '# Sec\n',
    );
    await fs.promises.writeFile(
      path.join(projectDir, 'src', 'schema.ts'),
      'export {};\n',
    );
    await fs.promises.writeFile(path.join(projectDir, 'main.py'), 'print(1)\n');
    await fs.promises.writeFile(
      path.join(projectDir, 'main.go'),
      'package main\n',
    );
    await fs.promises.writeFile(
      path.join(projectDir, 'lib.rs'),
      'fn main() {}\n',
    );

    const failingImpact = {
      syncIndex: vi.fn().mockRejectedValue(new Error('impact boom')),
    } as unknown as ImpactService;
    const svcWithFailingImpact = new EngineeringLifecycleService({
      storage: config.storage,
      impactService: failingImpact,
    });
    const compDiscovery =
      await svcWithFailingImpact.discovery.discover('comprehensive');
    expect(compDiscovery.languages).toEqual(
      expect.arrayContaining(['TypeScript', 'Python', 'Go', 'Rust']),
    );
    expect(compDiscovery.applicableConditionalDocs).toEqual(
      expect.arrayContaining([
        'API_CONTRACTS',
        'SECURITY_MODEL',
        'DEPLOYMENT_GUIDE',
        'DATA_MODEL',
      ]),
    );
    expect(compDiscovery.architectureSummary.impactNotes[0]).toContain(
      'impact boom',
    );

    // Python / Rust / Go / empty project types
    for (const [dirName, manifest] of [
      ['py-proj', 'pyproject.toml'],
      ['rs-proj', 'Cargo.toml'],
      ['go-proj', 'go.mod'],
      ['plain-proj', ''],
    ]) {
      const p = path.join(tempRoot, dirName);
      await fs.promises.mkdir(p, { recursive: true });
      if (manifest) {
        await fs.promises.writeFile(path.join(p, manifest), 'x', 'utf8');
      }
      const d = await new EngineeringLifecycleService({
        storage: await (async () => {
          const s = new Storage(p);
          await s.initialize();
          return s;
        })(),
      }).discovery.discover('lightweight');
      expect(d.openQuestions.length).toBeGreaterThan(0);
    }

    // Initialize and re-initialize (skippedExistingDocs path)
    await svc.initializeProject({
      depth: 'comprehensive',
      productGoal: 'Full lifecycle test',
      includeConditionalDocs: true,
    });
    const reinit = await svc.initializeProject({
      depth: 'standard',
      includeConditionalDocs: true,
    });
    expect(reinit.skippedExistingDocs).toContain('product/PRD.md');

    // Research with full optional fields + listResearch
    const r = await svc.research.recordResearch({
      id: 'RES-CUSTOM',
      title: 'Custom Research',
      objective: 'Investigate options',
      scope: 'src/',
      questions: ['Q1?'],
      filesInspected: ['src/a.ts'],
      externalSources: ['https://example.com'],
      findings: ['Finding 1'],
      evidence: [
        {
          source: 'src/a.ts',
          kind: 'repository',
          reference: 'L1',
          summary: 'exports a',
        },
      ],
      alternatives: [{ option: 'Opt A', pros: ['fast'], cons: ['none'] }],
      tradeOffs: ['Tradeoff 1'],
      assumptions: ['Assumption 1'],
      confidence: 'low',
      uncertaintyNotes: ['Uncertain X'],
      risks: ['Risk 1'],
      recommendations: ['Rec 1'],
      openQuestions: ['Open Q1'],
      relatedRequirementIds: ['PRD-001'],
      relatedDecisionIds: [],
    });
    expect(r.id).toBe('RES-CUSTOM');
    expect((await svc.research.listResearch()).length).toBe(1);

    // Consistency checks: broken PRD->TRD, missing arch path, WP without reqs & unknown req, modified approved doc
    await svc.specifications.registerRequirement(
      {
        id: 'PRD-UNCOVERED',
        kind: 'product',
        title: 'Uncovered PRD',
        statement: 'No TRD covers me',
        classification: 'user_confirmed',
      },
      'DOC-PRD',
    );
    await svc.specifications.upsertSpecification({
      relativePath: 'technology/ARCHITECTURE.md',
      docId: 'DOC-ARCHITECTURE',
      title: 'Architecture',
      type: 'ARCHITECTURE',
      category: 'technology',
      body: '# Architecture\n\nReferences `nonexistent/module.ts` and `https://example.com` and `.m31a/.space/INDEX.md`.\n',
      allowOverwrite: true,
    });
    await svc.governance.transitionDocument(
      'technology/ARCHITECTURE.md',
      'in_review',
      'arch',
      'review',
    );
    await svc.governance.transitionDocument(
      'technology/ARCHITECTURE.md',
      'approved',
      'arch',
      'approve',
    );
    // Out-of-band tamper on approved doc
    await fs.promises.appendFile(
      path.join(svc.paths.spaceDir, 'technology', 'ARCHITECTURE.md'),
      '\n<!-- out of band edit -->\n',
      'utf8',
    );

    const ms = await svc.delivery.createOrUpdateMilestone({
      title: 'M1',
      objective: 'O1',
      rationale: 'R1',
      requirementIds: ['PRD-001'],
    });
    await svc.delivery.createWorkPackage({
      title: 'WP no reqs',
      objective: 'Obj',
      scope: 'Scope',
      deliverables: ['a'],
      milestoneId: ms.id,
      acceptanceCriteria: [{ description: 'ac', verificationMethod: 'test' }],
    });

    // Inject WP with unknown requirement directly into runtimeStore for consistency coverage
    await svc.runtimeStore.update((draft) => {
      draft.workPackages['WP-BAD'] = {
        id: 'WP-BAD',
        title: 'Bad WP',
        objective: 'O',
        scope: 'S',
        deliverables: [],
        milestoneId: ms.id,
        productRequirementIds: ['PRD-DOES-NOT-EXIST'],
        technicalRequirementIds: [],
        decisionIds: [],
        researchIds: [],
        constraints: [],
        dependsOnWorkPackageIds: [],
        ownedComponents: [],
        ownedPaths: [],
        acceptanceCriteria: [],
        verificationMethods: [],
        completionConditions: [],
        status: 'ready',
        isGapClosure: false,
        documentPath: 'delivery/work-packages/WP-BAD.md',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
    });

    const consistency = await svc.specifications.runConsistencyChecks();
    expect(consistency.some((c) => c.id.startsWith('CONS-REQ-'))).toBe(true);
    expect(consistency.some((c) => c.id.startsWith('CONS-ARCH-'))).toBe(true);
    expect(consistency.some((c) => c.id.startsWith('CONS-WP-'))).toBe(true);
    expect(consistency.some((c) => c.id.startsWith('CONS-WP-REQ-'))).toBe(true);
    expect(consistency.some((c) => c.id.startsWith('CONS-HASH-'))).toBe(true);

    // Governance stale detection & error guards
    const staleSpecs = await svc.governance.detectStaleSpecifications();
    expect(staleSpecs.length).toBeGreaterThan(0);

    // Upstream newer than approved downstream doc
    await svc.specifications.upsertSpecification({
      relativePath: 'product/SPEC_UP.md',
      docId: 'DOC-UP',
      title: 'Up',
      type: 'CUSTOM',
      category: 'product',
      body: '# Up\n',
      allowOverwrite: true,
    });
    await svc.specifications.upsertSpecification({
      relativePath: 'product/SPEC_DOWN.md',
      docId: 'DOC-DOWN',
      title: 'Down',
      type: 'CUSTOM',
      category: 'product',
      body: '# Down\n',
      relatedDocs: ['DOC-UP'],
      allowOverwrite: true,
    });
    await svc.governance.transitionDocument(
      'product/SPEC_DOWN.md',
      'in_review',
      'rev',
      'r',
    );
    await svc.governance.transitionDocument(
      'product/SPEC_DOWN.md',
      'approved',
      'rev',
      'a',
    );
    await new Promise((res) => setTimeout(res, 10));
    await svc.specifications.upsertSpecification({
      relativePath: 'product/SPEC_UP.md',
      docId: 'DOC-UP',
      title: 'Up v2',
      type: 'CUSTOM',
      category: 'product',
      body: '# Up v2\n',
      allowOverwrite: true,
    });
    const staleDown = await svc.governance.detectStaleSpecifications();
    expect(staleDown.some((s) => s.docId === 'DOC-DOWN')).toBe(true);

    const adrA = await svc.governance.createDecision({
      id: 'ADR-FIXED',
      title: 'ADR Fixed',
      context: 'C',
      problem: 'P',
      alternatives: [],
      decision: 'D',
      rationale: 'R',
      consequences: ['C1'],
      tradeOffs: ['T1'],
    });
    await expect(
      svc.governance.createDecision({
        id: 'ADR-FIXED',
        title: 'Dup',
        context: 'C',
        problem: 'P',
        alternatives: [],
        decision: 'D',
        rationale: 'R',
      }),
    ).rejects.toThrow(/already exists/);
    await expect(
      svc.governance.approveDecision('ADR-FIXED', '  '),
    ).rejects.toThrow(/explicit approver/);
    await expect(
      svc.governance.approveDecision('ADR-MISSING', 'arch'),
    ).rejects.toThrow(/not found/);
    await svc.governance.supersedeDecision(adrA.id, {
      title: 'ADR Replace',
      context: 'C2',
      problem: 'P2',
      alternatives: ['A1'],
      decision: 'D2',
      rationale: 'R2',
    });
    await expect(
      svc.governance.approveDecision(adrA.id, 'arch'),
    ).rejects.toThrow(/superseded/);
    await expect(
      svc.governance.supersedeDecision('ADR-MISSING', {
        title: 'X',
        context: 'C',
        problem: 'P',
        alternatives: [],
        decision: 'D',
        rationale: 'R',
      }),
    ).rejects.toThrow(/not found/);

    // Delivery errors: milestone deps, WP deps, cyclic WPs
    await expect(
      svc.delivery.createOrUpdateMilestone({
        id: 'MS-SELF',
        title: 'Self',
        objective: 'O',
        rationale: 'R',
        dependsOnMilestoneIds: ['MS-SELF'],
      }),
    ).rejects.toThrow(/cannot depend on itself/);
    await expect(
      svc.delivery.createOrUpdateMilestone({
        title: 'Missing',
        objective: 'O',
        rationale: 'R',
        dependsOnMilestoneIds: ['MS-NOPE'],
      }),
    ).rejects.toThrow(/does not exist/);

    await expect(
      svc.delivery.createWorkPackage({
        title: 'X',
        objective: 'O',
        scope: 'S',
        deliverables: [],
        milestoneId: 'MS-NOPE',
        acceptanceCriteria: [],
      }),
    ).rejects.toThrow(/not found/);
    await expect(
      svc.delivery.createWorkPackage({
        id: 'WP-SELF',
        title: 'X',
        objective: 'O',
        scope: 'S',
        deliverables: [],
        milestoneId: ms.id,
        dependsOnWorkPackageIds: ['WP-SELF'],
        acceptanceCriteria: [],
      }),
    ).rejects.toThrow(/cannot depend on itself/);
    await expect(
      svc.delivery.createWorkPackage({
        title: 'X',
        objective: 'O',
        scope: 'S',
        deliverables: [],
        milestoneId: ms.id,
        dependsOnWorkPackageIds: ['WP-NOPE'],
        acceptanceCriteria: [],
      }),
    ).rejects.toThrow(/does not exist/);
    await expect(
      svc.delivery.createWorkPackage({
        title: 'X',
        objective: 'O',
        scope: 'S',
        deliverables: [],
        milestoneId: ms.id,
        productRequirementIds: ['PRD-NOPE'],
        acceptanceCriteria: [],
      }),
    ).rejects.toThrow(/not registered/);

    const wp1 = await svc.delivery.createWorkPackage({
      id: 'WP-C1',
      title: 'C1',
      objective: 'O',
      scope: 'S',
      deliverables: [],
      milestoneId: ms.id,
      acceptanceCriteria: [{ description: 'a', verificationMethod: 't' }],
    });
    const wp2 = await svc.delivery.createWorkPackage({
      id: 'WP-C2',
      title: 'C2',
      objective: 'O',
      scope: 'S',
      deliverables: [],
      milestoneId: ms.id,
      dependsOnWorkPackageIds: [wp1.id],
      acceptanceCriteria: [{ description: 'b', verificationMethod: 't' }],
    });
    await expect(
      svc.delivery.createWorkPackage({
        id: wp1.id,
        title: 'C1 cyclic',
        objective: 'O',
        scope: 'S',
        deliverables: [],
        milestoneId: ms.id,
        dependsOnWorkPackageIds: [wp2.id],
        acceptanceCriteria: [{ description: 'a', verificationMethod: 't' }],
      }),
    ).rejects.toThrow(/Circular Work Package dependency/);

    // ensureQualityAndTestDocs when no testCommands
    await fs.promises.rm(
      path.join(svc.paths.spaceDir, 'delivery', 'QUALITY_PLAN.md'),
    );
    await fs.promises.rm(
      path.join(svc.paths.spaceDir, 'delivery', 'TEST_STRATEGY.md'),
    );
    await svc.delivery.ensureQualityAndTestDocs('CovRepo', []);
  });

  it('covers planReview.ts, taskLifecycle.ts, orchestrator.ts, validation.ts, and acceptance.ts branches', async () => {
    const svc = config.getEngineeringService();
    await svc.initializeProject({ depth: 'lightweight' });

    await expect(
      svc.planReview.reviewPlan({ planPath: 'missing.md' }),
    ).rejects.toThrow(/Plan file not found/);

    const adr = await svc.governance.createDecision({
      title: 'Old ADR',
      context: 'C',
      problem: 'P',
      alternatives: [],
      decision: 'D',
      rationale: 'R',
    });
    await svc.governance.supersedeDecision(adr.id, {
      title: 'New ADR',
      context: 'C',
      problem: 'P',
      alternatives: [],
      decision: 'D',
      rationale: 'R',
    });

    const ms = await svc.delivery.createOrUpdateMilestone({
      title: 'MS-1',
      objective: 'Obj',
      rationale: 'Rat',
      requirementIds: ['PRD-001'],
      requiresHumanAcceptance: true,
    });
    const wp = await svc.delivery.createWorkPackage({
      title: 'WP-1',
      objective: 'Obj',
      scope: 'src/a.ts',
      deliverables: ['src/a.ts'],
      milestoneId: ms.id,
      productRequirementIds: ['PRD-001'],
      ownedComponents: ['compA'],
      ownedPaths: ['src/a.ts'],
      acceptanceCriteria: [
        { description: 'Works', verificationMethod: 'unit_test' },
      ],
    });

    // Plan referencing unknown req, missing ADR, superseded ADR, auth token without safeguards, wrong WP paths
    const badPlanPath = path.join(projectDir, 'bad-plan.md');
    await fs.promises.writeFile(
      badPlanPath,
      [
        '# Plan for auth token update',
        '',
        'Refs PRD-9999, ADR-9999, ' + adr.id,
        'Testing via vitest run.',
      ].join('\n'),
      'utf8',
    );
    const rev1 = await svc.planReview.reviewPlan({
      planPath: badPlanPath,
      maxAttempts: 1,
      workPackageId: wp.id,
    });
    expect(rev1.halted).toBe(true);
    // Re-reviewing identical halted plan immediately returns halted
    const revRepeat = await svc.planReview.reviewPlan({
      planPath: badPlanPath,
      maxAttempts: 1,
    });
    expect(revRepeat.halted).toBe(true);

    // Unknown workPackageId
    const revBadWp = await svc.planReview.reviewPlan({
      planPath: badPlanPath,
      maxAttempts: 5,
      workPackageId: 'WP-NOPE',
    });
    expect(revBadWp.attempt.findings.some((f) => f.category === 'scope')).toBe(
      true,
    );

    // Canonical tasks: error cases & transitions
    await expect(
      svc.tasks.createTask({
        workPackageId: 'WP-NOPE',
        title: 'T',
        description: 'D',
      }),
    ).rejects.toThrow(/not found/);

    const t1 = await svc.tasks.createTask({
      id: 'TASK-A',
      workPackageId: wp.id,
      title: 'Task A',
      description: 'Desc A',
      ownedComponents: ['compA'],
      ownedPaths: ['src/a.ts'],
    });
    await expect(
      svc.tasks.createTask({
        id: 'TASK-A',
        workPackageId: wp.id,
        title: 'Dup',
        description: 'D',
      }),
    ).rejects.toThrow(/already exists/);
    await expect(
      svc.tasks.createTask({
        id: 'TASK-SELF',
        workPackageId: wp.id,
        title: 'Self',
        description: 'D',
        dependsOnTaskIds: ['TASK-SELF'],
      }),
    ).rejects.toThrow(/cannot depend on itself/);
    await expect(
      svc.tasks.createTask({
        workPackageId: wp.id,
        title: 'Missing dep',
        description: 'D',
        dependsOnTaskIds: ['TASK-NOPE'],
      }),
    ).rejects.toThrow(/does not exist/);

    const t2 = await svc.tasks.createTask({
      id: 'TASK-B',
      workPackageId: wp.id,
      title: 'Task B',
      description: 'Desc B',
      dependsOnTaskIds: [t1.id],
      ownedComponents: ['compB'],
      ownedPaths: ['src/b.ts'],
    });
    expect(t2.status).toBe('pending');
    await expect(svc.tasks.addDependency(t1.id, t1.id)).rejects.toThrow(
      /itself/,
    );
    await expect(svc.tasks.addDependency('NOPE', t1.id)).rejects.toThrow(
      /not found/,
    );
    await expect(svc.tasks.addDependency(t1.id, 'NOPE')).rejects.toThrow(
      /not found/,
    );
    // Existing dependency is a no-op
    await svc.tasks.addDependency(t2.id, t1.id);

    const t3 = await svc.tasks.createTask({
      id: 'TASK-C',
      workPackageId: wp.id,
      title: 'Task C',
      description: 'Desc C',
      ownedPaths: ['src/b.ts'],
    });
    // Adding dep on incomplete t1 downgrades ready -> pending
    const t3Pending = await svc.tasks.addDependency(t3.id, t1.id);
    expect(t3Pending.status).toBe('pending');

    await expect(
      svc.tasks.transitionTask('NOPE', 'in_progress'),
    ).rejects.toThrow(/not found/);
    await expect(svc.tasks.transitionTask(t1.id, 'completed')).rejects.toThrow(
      /Invalid canonical task transition/,
    );
    await expect(svc.tasks.transitionTask(t2.id, 'ready')).rejects.toThrow(
      /dependencies/,
    );
    await expect(
      svc.tasks.recordExecutionRun('NOPE', {
        runId: 'r1',
        mode: 'manual',
        executorId: 'u',
        status: 'running',
        startedAt: new Date().toISOString(),
      }),
    ).rejects.toThrow(/not found/);

    // Record & update same runId
    await svc.tasks.recordExecutionRun(t1.id, {
      runId: 'r1',
      mode: 'manual',
      executorId: 'u',
      status: 'running',
      startedAt: new Date().toISOString(),
    });
    await svc.tasks.recordExecutionRun(t1.id, {
      runId: 'r1',
      mode: 'manual',
      executorId: 'u',
      status: 'finished',
      startedAt: new Date().toISOString(),
    });

    expect((await svc.tasks.listTasks({ workPackageId: wp.id })).length).toBe(
      3,
    );
    expect((await svc.tasks.listTasks({ status: 'ready' })).length).toBe(1);

    // Status mapping coverage
    for (const s of [
      'pending',
      'ready',
      'in_progress',
      'blocked',
      'failed',
      'needs_review',
      'verified',
      'completed',
      'cancelled',
    ] as const) {
      expect(mapCanonicalStatusToTrackerStatus(s)).toBeDefined();
    }
    expect(() => mapCanonicalStatusToTrackerStatus('bad' as never)).toThrow(
      /Unhandled/,
    );

    // Mirror & sync TrackerService blocked branch + missing task
    await expect(
      svc.tasks.mirrorToTrackerService('NOPE', config.getTrackerService()),
    ).rejects.toThrow(/not found/);
    const tracker = config.getTrackerService();
    const tt = await svc.tasks.mirrorToTrackerService(t1.id, tracker);
    // Second mirror updates existing tracker task
    await svc.tasks.mirrorToTrackerService(t1.id, tracker);
    await tracker.updateTask(tt.id, { status: TaskStatus.BLOCKED });
    await svc.tasks.syncFromTrackerService(tracker);
    expect((await svc.tasks.getTask(t1.id))?.status).toBe('blocked');
    await svc.tasks.transitionTask(t1.id, 'ready');

    // TeamService sync: missing task & blocked & ready->completed
    const team = new TeamService({ teamName: 't1' });
    team.spawnTeammate({ id: 'w1' });
    await expect(svc.tasks.bindToTeamTask('NOPE', team)).rejects.toThrow(
      /not found/,
    );
    const bt1 = await svc.tasks.bindToTeamTask(t1.id, team, { assignee: 'w1' });
    team.blockTask(bt1.id, 'w1', 'waiting');
    await svc.tasks.syncFromTeamService(team);
    expect((await svc.tasks.getTask(t1.id))?.status).toBe('blocked');
    await svc.tasks.transitionTask(t1.id, 'ready');

    // Orchestrator: ready/blocked, batch planning edge cases, execution failure/cancel/worktree, team execution, retry errors
    await svc.tasks.transitionTask(t3.id, 'blocked', { reason: 'hold' });
    const rb = await svc.orchestrator.getReadyAndBlockedTasks();
    expect(rb.blockedTasks.length).toBeGreaterThan(0);

    // Empty ownedPaths task -> unresolved relation
    const tNoPaths = await svc.tasks.createTask({
      workPackageId: wp.id,
      title: 'No paths',
      description: 'D',
      ownedComponents: ['compZ'],
      ownedPaths: [],
    });
    const tCompOverlap = await svc.tasks.createTask({
      workPackageId: wp.id,
      title: 'Same Comp',
      description: 'D',
      ownedComponents: ['compA'],
      ownedPaths: ['src/b.ts'],
    });
    const batch1 = await svc.orchestrator.planExecutionBatch();
    expect(
      batch1.unresolvedRelationships.some((u) => u.includes(tNoPaths.id)),
    ).toBe(true);
    expect(
      batch1.serializedTasks.some((s) => s.task.id === tCompOverlap.id),
    ).toBe(true);

    // Execute with worktree & cancellation & thrown error & abort
    const fakeWorktree = {
      setup: vi.fn().mockResolvedValue({
        name: 'wt',
        path: projectDir,
        baseSha: 'abc',
      }),
      maybeCleanup: vi.fn().mockResolvedValue(true),
    } as unknown as WorktreeService;

    const orchNoImpact = new EngineeringLifecycleService({
      storage: config.storage,
      worktreeService: fakeWorktree,
    }).orchestrator;
    const noImpactBatch = await orchNoImpact.planExecutionBatch();
    expect(noImpactBatch.unresolvedRelationships.length).toBeGreaterThan(0);

    await expect(
      orchNoImpact.executeSingleAgentTask('NOPE', async () => ({
        success: true,
        summary: 'ok',
      })),
    ).rejects.toThrow(/not found/);
    await expect(
      orchNoImpact.executeSingleAgentTask(t2.id, async () => ({
        success: true,
        summary: 'ok',
      })),
    ).rejects.toThrow(/not 'ready'/);

    const tAbort = await svc.tasks.createTask({
      workPackageId: wp.id,
      title: 'Abortable',
      description: 'D',
      ownedComponents: ['cAbort'],
      ownedPaths: ['src/a.ts'],
    });
    const abortExec = await orchNoImpact.executeSingleAgentTask(
      tAbort.id,
      async () => ({ success: false, summary: 'cancelled', cancelled: true }),
      { useWorktree: true },
    );
    expect(abortExec.task.status).toBe('cancelled');
    expect(fakeWorktree.setup).toHaveBeenCalled();

    const tThrow = await svc.tasks.createTask({
      workPackageId: wp.id,
      title: 'Throws',
      description: 'D',
      ownedComponents: ['cThrow'],
      ownedPaths: ['src/a.ts'],
    });
    const throwExec = await orchNoImpact.executeSingleAgentTask(
      tThrow.id,
      async () => {
        throw new Error('boom');
      },
    );
    expect(throwExec.task.status).toBe('failed');

    await expect(svc.orchestrator.retryTask('NOPE')).rejects.toThrow(
      /not found/,
    );
    await expect(svc.orchestrator.retryTask(t1.id)).rejects.toThrow(
      /Only 'failed'/,
    );

    // Execute via TeamService (success + failure)
    const teamExecSvc = new TeamService({
      teamName: 'exec-team',
      runHandler: async ({ message }) => {
        if (message === 'fail') throw new Error('team run failed');
        return 'team success';
      },
    });
    teamExecSvc.spawnTeammate({ id: 'm1' });
    const tTeamOk = await svc.tasks.createTask({
      workPackageId: wp.id,
      title: 'Team OK',
      description: 'D',
      ownedComponents: ['cTeam1'],
      ownedPaths: ['src/a.ts'],
    });
    const teamOkRes = await svc.orchestrator.executeTeamTask(
      tTeamOk.id,
      teamExecSvc,
      'm1',
      'go',
    );
    expect(teamOkRes.task.status).toBe('needs_review');

    const tTeamFail = await svc.tasks.createTask({
      workPackageId: wp.id,
      title: 'Team Fail',
      description: 'D',
      ownedComponents: ['cTeam2'],
      ownedPaths: ['src/b.ts'],
    });
    const teamFailRes = await svc.orchestrator.executeTeamTask(
      tTeamFail.id,
      teamExecSvc,
      'm1',
      'fail',
    );
    expect(teamFailRes.task.status).toBe('failed');

    // Validation: timeout -> inconclusive, missing file in fingerprint, verify errors, acceptance & completion
    const valTimeout = await svc.validation.runCheck({
      checkName: 'timeout-check',
      command: `${process.execPath} -e "setTimeout(()=>{}, 5000)"`,
      method: 'system_test',
      timeoutMs: 30,
      inputPaths: ['src', 'missing-file.ts', '../outside.ts'],
    });
    expect(valTimeout.outcome).toBe('inconclusive');

    await expect(
      svc.validation.verifyTaskWithEvidence('NOPE', 'v'),
    ).rejects.toThrow(/not found/);

    await svc.tasks.transitionTask(t1.id, 'in_progress', {
      assignee: 'exec-1',
    });
    await svc.tasks.transitionTask(t1.id, 'needs_review');
    await expect(
      svc.validation.verifyTaskWithEvidence(t1.id, 'exec-1'),
    ).rejects.toThrow(/cannot be the same as task executor/);

    // No passing validation yet
    const noValRes = await svc.validation.verifyTaskWithEvidence(
      t1.id,
      'other-verifier',
    );
    expect(noValRes.verified).toBe(false);

    // Failing check blocks verification
    await svc.validation.runCheck({
      checkName: 'fail-check',
      command: process.execPath,
      args: ['-e', 'process.exit(1)'],
      method: 'unit_test',
      taskId: t1.id,
    });
    const failValRes = await svc.validation.verifyTaskWithEvidence(
      t1.id,
      'other-verifier',
    );
    expect(failValRes.verified).toBe(false);

    // Acceptance error paths & all targetKinds
    await expect(
      svc.acceptance.recordAcceptance({
        targetKind: 'milestone',
        targetId: ms.id,
        decision: 'accepted',
        reviewer: '   ',
        rationale: 'ok',
      }),
    ).rejects.toThrow(/non-empty reviewer/);
    await expect(
      svc.acceptance.recordAcceptance({
        targetKind: 'milestone',
        targetId: ms.id,
        decision: 'accepted',
        reviewer: 'rev',
        rationale: '  ',
      }),
    ).rejects.toThrow(/requires a rationale/);
    await expect(
      svc.acceptance.recordAcceptance({
        targetKind: 'milestone',
        targetId: 'MS-NOPE',
        decision: 'accepted',
        reviewer: 'rev',
        rationale: 'ok',
      }),
    ).rejects.toThrow(/not found/);
    await expect(
      svc.acceptance.recordAcceptance({
        targetKind: 'work_package',
        targetId: 'WP-NOPE',
        decision: 'accepted',
        reviewer: 'rev',
        rationale: 'ok',
      }),
    ).rejects.toThrow(/not found/);
    await expect(
      svc.acceptance.recordAcceptance({
        targetKind: 'task',
        targetId: 'TASK-NOPE',
        decision: 'accepted',
        reviewer: 'rev',
        rationale: 'ok',
      }),
    ).rejects.toThrow(/not found/);

    const taskAcc = await svc.acceptance.recordAcceptance({
      targetKind: 'task',
      targetId: t1.id,
      decision: 'not_applicable',
      reviewer: 'rev',
      rationale: 'N/A task check',
    });
    expect(taskAcc.acceptance.decision).toBe('not_applicable');

    const msPartial = await svc.acceptance.recordAcceptance({
      targetKind: 'milestone',
      targetId: ms.id,
      decision: 'partially_accepted',
      reviewer: 'rev',
      rationale: 'Partial',
      unmetCriteria: ['Finish remaining tasks'],
    });
    expect(msPartial.gapClosureWorkPackages.length).toBe(1);

    await expect(
      svc.validation.evaluateMilestoneCompletion('MS-NOPE'),
    ).rejects.toThrow(/not found/);

    // Complete milestone evaluation happy path on a clean milestone
    const cleanMs = await svc.delivery.createOrUpdateMilestone({
      title: 'Clean MS',
      objective: 'O',
      rationale: 'R',
      requirementIds: ['PRD-001'],
      requiresHumanAcceptance: true,
    });
    const cleanWp = await svc.delivery.createWorkPackage({
      title: 'Clean WP',
      objective: 'O',
      scope: 'S',
      deliverables: ['src/a.ts'],
      milestoneId: cleanMs.id,
      productRequirementIds: ['PRD-001'],
      ownedPaths: ['src/a.ts'],
      acceptanceCriteria: [
        { description: 'Passes', verificationMethod: 'unit_test' },
      ],
    });
    const cleanTask = await svc.tasks.createTask({
      workPackageId: cleanWp.id,
      title: 'Clean Task',
      description: 'D',
      ownedPaths: ['src/a.ts'],
    });
    await svc.tasks.transitionTask(cleanTask.id, 'in_progress', {
      assignee: 'exec',
    });
    await svc.tasks.transitionTask(cleanTask.id, 'needs_review');
    await svc.validation.runCheck({
      checkName: 'clean-pass',
      command: process.execPath,
      args: ['-e', 'console.log("ok")'],
      method: 'unit_test',
      taskId: cleanTask.id,
      workPackageId: cleanWp.id,
      milestoneId: cleanMs.id,
      inputPaths: ['src/a.ts'],
    });
    await svc.validation.verifyTaskWithEvidence(cleanTask.id, 'verifier');
    await svc.acceptance.recordAcceptance({
      targetKind: 'milestone',
      targetId: cleanMs.id,
      decision: 'accepted',
      reviewer: 'owner',
      rationale: 'All criteria met',
    });
    // Completed task transition after acceptance
    const completedClean = await svc.tasks.transitionTask(
      cleanTask.id,
      'completed',
    );
    expect(completedClean.status).toBe('completed');

    const cleanEval = await svc.validation.evaluateMilestoneCompletion(
      cleanMs.id,
    );
    expect(cleanEval.readyToComplete).toBe(true);
    expect(cleanEval.status).toBe('completed');
    expect(
      (await svc.acceptance.listAcceptanceHistory()).length,
    ).toBeGreaterThan(1);
  });

  it('covers SpaceQueryTool, SpaceManageTool, SpaceValidateTool, and engineering-agents.ts', async () => {
    const bus = config.getMessageBus();
    const qTool = new SpaceQueryTool(config, bus);
    const mTool = new SpaceManageTool(config, bus);
    const vTool = new SpaceValidateTool(config, bus);
    const signal = new AbortController().signal;

    expect(qTool.getSchema()).toBeDefined();
    expect(mTool.getSchema()).toBeDefined();
    expect(vTool.getSchema()).toBeDefined();

    // Manage actions
    for (const [action, payload] of [
      ['init', { depth: 'lightweight' }],
      [
        'upsert_doc',
        {
          relativePath: 'product/CUSTOM.md',
          docId: 'DOC-C',
          title: 'Custom',
          type: 'CUSTOM',
          category: 'product',
          body: '# Custom\n',
        },
      ],
      [
        'transition_doc',
        {
          relativePath: 'product/CUSTOM.md',
          targetStatus: 'in_review',
          actor: 'lead',
          reason: 'ready for review',
        },
      ],
      [
        'register_requirement',
        {
          id: 'PRD-TOOL-1',
          kind: 'product',
          title: 'Tool Req',
          statement: 'Must work',
          classification: 'user_confirmed',
          sourceDocId: 'DOC-PRD',
        },
      ],
      [
        'record_research',
        {
          title: 'Tool Research',
          objective: 'O',
          scope: 'src/',
          filesInspected: ['src/a.ts'],
        },
      ],
      [
        'create_adr',
        {
          id: 'ADR-TOOL-1',
          title: 'Tool ADR',
          context: 'C',
          problem: 'P',
          alternatives: ['A'],
          decision: 'D',
          rationale: 'R',
        },
      ],
      ['approve_adr', { decisionId: 'ADR-TOOL-1', approver: 'lead' }],
      [
        'supersede_adr',
        {
          oldDecisionId: 'ADR-TOOL-1',
          replacement: {
            id: 'ADR-TOOL-2',
            title: 'Tool ADR 2',
            context: 'C2',
            problem: 'P2',
            alternatives: ['B'],
            decision: 'D2',
            rationale: 'R2',
          },
        },
      ],
      [
        'upsert_milestone',
        {
          id: 'MS-TOOL-1',
          title: 'MS Tool',
          objective: 'O',
          rationale: 'R',
          requirementIds: ['PRD-TOOL-1'],
        },
      ],
      [
        'create_work_package',
        {
          id: 'WP-TOOL-1',
          title: 'WP Tool',
          objective: 'O',
          scope: 'S',
          deliverables: ['src/a.ts'],
          milestoneId: 'MS-TOOL-1',
          productRequirementIds: ['PRD-TOOL-1'],
          ownedPaths: ['src/a.ts'],
          acceptanceCriteria: [
            { description: 'Works', verificationMethod: 'unit_test' },
          ],
        },
      ],
      [
        'create_task',
        {
          id: 'TASK-TOOL-1',
          workPackageId: 'WP-TOOL-1',
          title: 'Task Tool',
          description: 'D',
          ownedPaths: ['src/a.ts'],
        },
      ],
      [
        'transition_task',
        {
          taskId: 'TASK-TOOL-1',
          targetStatus: 'in_progress',
          assignee: 'exec',
        },
      ],
      [
        'transition_task',
        {
          taskId: 'TASK-TOOL-1',
          targetStatus: 'failed',
          reason: 'oops',
        },
      ],
      ['retry_task', { taskId: 'TASK-TOOL-1' }],
      ['recover_runs', {}],
      ['sync_tracker', {}],
      [
        'record_acceptance',
        {
          targetKind: 'work_package',
          targetId: 'WP-TOOL-1',
          decision: 'changes_requested',
          reviewer: 'owner',
          rationale: 'needs work',
        },
      ],
    ] as const) {
      const inv = mTool.build({
        action,
        payload: payload as unknown as Record<string, unknown>,
      });
      expect(inv.getDescription()).toContain(action);
      const out = await inv.execute({ abortSignal: signal });
      expect(out.returnDisplay).toContain(action);
    }

    // review_plan via SpaceManageTool
    const planFile = path.join(projectDir, 'tool-plan.md');
    await fs.promises.writeFile(
      planFile,
      '# Tool Plan\n\n- Addresses PRD-001\n\n## Testing\n- vitest run\n',
      'utf8',
    );
    const revInv = mTool.build({
      action: 'review_plan',
      payload: { planPath: planFile },
    });
    expect(
      (await revInv.execute({ abortSignal: signal })).returnDisplay,
    ).toContain('review_plan');

    // Query actions + missing-param errors
    for (const params of [
      { action: 'status' },
      { action: 'discover', depth: 'lightweight' },
      { action: 'list_docs' },
      { action: 'read_doc', path: 'INDEX.md' },
      { action: 'read_doc' },
      { action: 'consistency_check' },
      { action: 'stale_specs' },
      { action: 'list_research' },
      { action: 'list_decisions' },
      { action: 'list_milestones' },
      { action: 'list_work_packages' },
      { action: 'list_tasks' },
      { action: 'ready_work' },
      { action: 'plan_batch' },
      { action: 'milestone_status', milestone_id: 'MS-TOOL-1' },
      { action: 'milestone_status' },
      { action: 'stale_validations' },
      { action: 'acceptance_history' },
    ] as const) {
      const inv = qTool.build(params);
      expect(inv.getDescription()).toContain(params.action);
      const out = await inv.execute({ abortSignal: signal });
      expect(out.returnDisplay).toBeDefined();
    }

    // Validate actions + missing-param errors
    const vMissingCmd = vTool.build({ action: 'run_check' });
    expect(vMissingCmd.getDescription()).toContain('run_check');
    expect(
      (await vMissingCmd.execute({ abortSignal: signal })).error,
    ).toBeDefined();

    const vSkip = vTool.build({
      action: 'run_check',
      skip_reason: 'N/A',
    });
    expect(
      (await vSkip.execute({ abortSignal: signal })).returnDisplay,
    ).toContain('run_check');

    const vMissingTask = vTool.build({ action: 'verify_task' });
    expect(
      (await vMissingTask.execute({ abortSignal: signal })).error,
    ).toBeDefined();

    const vVerify = vTool.build({
      action: 'verify_task',
      task_id: 'TASK-TOOL-1',
    });
    expect(
      (await vVerify.execute({ abortSignal: signal })).returnDisplay,
    ).toContain('verify_task');

    const vStale = vTool.build({ action: 'check_staleness' });
    expect(
      (await vStale.execute({ abortSignal: signal })).returnDisplay,
    ).toContain('check_staleness');

    // Unsupported schema rejections + defensive default switch errors
    expect(() => qTool.build({ action: 'bogus' as never })).toThrow(
      /allowed values/,
    );
    expect(() => mTool.build({ action: 'bogus' as never })).toThrow(
      /allowed values/,
    );
    expect(() => vTool.build({ action: 'bogus' as never })).toThrow(
      /allowed values/,
    );

    const qDirect = (
      qTool as unknown as {
        createInvocation: (
          p: { action: string },
          b: unknown,
          n: string,
          d: string,
        ) => { execute: (o: { abortSignal: AbortSignal }) => Promise<unknown> };
      }
    ).createInvocation({ action: 'bogus' }, bus, 'space_query', 'Space Query');
    await expect(qDirect.execute({ abortSignal: signal })).rejects.toThrow(
      /Unsupported/,
    );

    const mDirect = (
      mTool as unknown as {
        createInvocation: (
          p: { action: string },
          b: unknown,
          n: string,
          d: string,
        ) => { execute: (o: { abortSignal: AbortSignal }) => Promise<unknown> };
      }
    ).createInvocation(
      { action: 'bogus' },
      bus,
      'space_manage',
      'Space Manage',
    );
    await expect(mDirect.execute({ abortSignal: signal })).rejects.toThrow(
      /Unsupported/,
    );

    const vDirect = (
      vTool as unknown as {
        createInvocation: (
          p: { action: string },
          b: unknown,
          n: string,
          d: string,
        ) => { execute: (o: { abortSignal: AbortSignal }) => Promise<unknown> };
      }
    ).createInvocation(
      { action: 'bogus' },
      bus,
      'space_validate',
      'Space Validate',
    );
    await expect(vDirect.execute({ abortSignal: signal })).rejects.toThrow(
      /Unsupported/,
    );

    // Built-in engineering agent processOutput callbacks
    const rAgent = EngineeringResearcherAgent(config);
    expect(
      rAgent.processOutput!({
        objective: 'O',
        filesInspected: [],
        findings: [],
        alternatives: [],
        risks: [],
        openQuestions: [],
        confidence: 'high',
      }),
    ).toContain('"confidence": "high"');

    const pAgent = EngineeringPlanReviewerAgent(config);
    expect(
      pAgent.processOutput!({ passed: true, summary: 'ok', findings: [] }),
    ).toContain('"passed": true');

    const vAgent = EngineeringVerifierAgent(config);
    expect(
      vAgent.processOutput!({
        verified: true,
        summary: 'ok',
        checksExecuted: [],
        remainingRisks: [],
      }),
    ).toContain('"verified": true');
  });
});
