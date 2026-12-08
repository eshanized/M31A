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

import { Storage } from '../config/storage.js';
import {
  EngineeringRuntimeStore,
  EngineeringStateError,
  EngineeringWorkspaceManager,
  ensureSpaceGitignoreRules,
  inspectGitignoreForSpace,
  normalizeSpaceRelativePath,
  parseSpaceDocument,
  renderSpaceDocument,
  resolveAuthoritativeProjectRoot,
  resolveEngineeringPaths,
  resolveSpaceDocumentPath,
} from './index.js';

describe('M31A Engineering Workspace Foundation', () => {
  let tempRoot: string;
  let homeDir: string;
  let projectDir: string;

  beforeEach(async () => {
    tempRoot = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'm31a-space-foundation-'),
    );
    homeDir = path.join(tempRoot, 'home');
    projectDir = path.join(tempRoot, 'sample-repo');
    await fs.promises.mkdir(homeDir, { recursive: true });
    await fs.promises.mkdir(projectDir, { recursive: true });
    vi.stubEnv('M31A_HOME', homeDir);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await fs.promises.rm(tempRoot, { recursive: true, force: true });
  });

  it('resolves canonical .m31a/.space/ location and separates runtime storage', async () => {
    const storage = new Storage(projectDir);
    await storage.initialize();

    const paths = resolveEngineeringPaths(storage);
    expect(paths.spaceDir).toBe(path.join(projectDir, '.m31a', '.space'));
    expect(paths.runtimeEngineeringDir).toBe(
      path.join(storage.getProjectTempDir(), 'engineering'),
    );
    expect(paths.runtimeEngineeringDir.startsWith(paths.spaceDir)).toBe(false);
    expect(fs.existsSync(path.join(projectDir, 'space'))).toBe(false);
  });

  it('rejects filesystem root, home directory, path traversal, blocked segments, and symlinks', async () => {
    expect(() =>
      resolveAuthoritativeProjectRoot(path.parse(projectDir).root),
    ).toThrow(/filesystem root/i);
    expect(() => resolveAuthoritativeProjectRoot(homeDir)).toThrow(
      /home directory/i,
    );

    const spaceDir = path.join(projectDir, '.m31a', '.space');
    await fs.promises.mkdir(spaceDir, { recursive: true });

    expect(() => normalizeSpaceRelativePath('../outside.md')).toThrow(
      /traversal/i,
    );
    expect(() => normalizeSpaceRelativePath('/etc/passwd')).toThrow(
      /relative/i,
    );
    expect(() => normalizeSpaceRelativePath('product/.env')).toThrow(
      /Blocked path segment/i,
    );
    expect(() => normalizeSpaceRelativePath('product/key.secret')).toThrow(
      /secret/i,
    );

    const outsideFile = path.join(tempRoot, 'outside.md');
    await fs.promises.writeFile(outsideFile, '# Outside', 'utf8');
    const symlinkPath = path.join(spaceDir, 'escape.md');
    await fs.promises.symlink(outsideFile, symlinkPath);

    expect(() => resolveSpaceDocumentPath(spaceDir, 'escape.md')).toThrow(
      /Symlink containment check failed|Symbolic links/i,
    );
  });

  it('preserves existing .m31a/ files and existing .space/ user-authored content on initialization', async () => {
    const m31aDir = path.join(projectDir, '.m31a');
    await fs.promises.mkdir(path.join(m31aDir, 'commands'), {
      recursive: true,
    });
    await fs.promises.mkdir(path.join(m31aDir, 'skills'), { recursive: true });
    await fs.promises.writeFile(
      path.join(m31aDir, 'settings.json'),
      '{"general":{"devtools":true}}\n',
      'utf8',
    );
    await fs.promises.writeFile(
      path.join(m31aDir, 'config.yaml'),
      'have_fun: false\n',
      'utf8',
    );
    await fs.promises.writeFile(
      path.join(m31aDir, 'commands', 'custom.toml'),
      'prompt = "hi"\n',
      'utf8',
    );

    const spaceDir = path.join(m31aDir, '.space');
    await fs.promises.mkdir(path.join(spaceDir, 'product'), {
      recursive: true,
    });
    const userNotePath = path.join(spaceDir, 'product', 'USER_NOTES.md');
    await fs.promises.writeFile(
      userNotePath,
      '# User Authored Notes\nKeep me.',
      'utf8',
    );

    const manager = new EngineeringWorkspaceManager(
      projectDir,
      m31aDir,
      spaceDir,
    );
    const result = await manager.initializeWorkspace({
      projectName: 'SampleRepo',
      configureGitignore: false,
    });

    expect(result.preservedM31aEntries).toEqual([
      'commands',
      'config.yaml',
      'settings.json',
      'skills',
    ]);
    expect(result.preservedSpaceFiles).toContain('product/USER_NOTES.md');
    expect(result.conflicts.length).toBeGreaterThan(0);

    // Existing files remain untouched
    expect(
      await fs.promises.readFile(path.join(m31aDir, 'settings.json'), 'utf8'),
    ).toBe('{"general":{"devtools":true}}\n');
    expect(await fs.promises.readFile(userNotePath, 'utf8')).toBe(
      '# User Authored Notes\nKeep me.',
    );

    // Cannot silently overwrite user-authored file without forceUserAuthored
    await expect(
      manager.writeDocument(
        'product/USER_NOTES.md',
        {
          docId: 'DOC-NOTES',
          title: 'Notes',
          type: 'CUSTOM',
          category: 'product',
          version: 1,
          status: 'draft',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          relatedDocs: [],
        },
        '# Overwritten',
        { allowOverwrite: true },
      ),
    ).rejects.toThrow(/user-authored/i);

    // Idempotent second run creates no new directories or files
    const second = await manager.initializeWorkspace({
      projectName: 'SampleRepo',
      configureGitignore: false,
    });
    expect(second.createdDirectories).toEqual([]);
    expect(second.createdFiles).toEqual([]);
  });

  it('enforces document lifecycle, protects approved specs, validates references, and keeps INDEX.md accurate', async () => {
    const m31aDir = path.join(projectDir, '.m31a');
    const spaceDir = path.join(m31aDir, '.space');
    const manager = new EngineeringWorkspaceManager(
      projectDir,
      m31aDir,
      spaceDir,
    );
    await manager.initializeWorkspace({
      projectName: 'LifecycleRepo',
      configureGitignore: false,
    });

    const now = new Date().toISOString();
    await manager.writeDocument(
      'product/PRD.md',
      {
        docId: 'DOC-PRD',
        title: 'Product Requirements',
        type: 'PRD',
        category: 'product',
        version: 1,
        status: 'draft',
        createdAt: now,
        updatedAt: now,
        relatedDocs: ['DOC-MISSING'],
      },
      '# PRD\n\n- **PRD-001**: Sample requirement.\n',
      { allowCreate: true },
    );

    // Broken reference is reported
    const refIssues = await manager.validateDocumentReferences();
    expect(refIssues).toHaveLength(1);
    expect(refIssues[0].missingReference).toBe('DOC-MISSING');

    // Invalid transition draft -> approved directly fails
    await expect(
      manager.transitionDocumentStatus('product/PRD.md', 'approved', 'alice'),
    ).rejects.toThrow(/Invalid document lifecycle transition/i);

    // Valid transitions draft -> in_review -> approved
    await manager.transitionDocumentStatus(
      'product/PRD.md',
      'in_review',
      'alice',
    );
    const approved = await manager.transitionDocumentStatus(
      'product/PRD.md',
      'approved',
      'alice',
    );
    expect(approved.metadata.status).toBe('approved');
    expect(approved.metadata.approvedBy).toBe('alice');

    // Approved document cannot be overwritten silently
    await expect(
      manager.writeDocument('product/PRD.md', approved.metadata, '# Tampered', {
        allowOverwrite: true,
        expectedVersion: approved.metadata.version,
      }),
    ).rejects.toThrow(/approved document/i);

    await manager.syncIndexDocument('LifecycleRepo');
    const indexDoc = await manager.readDocument('INDEX.md');
    expect(indexDoc?.rawContent).toContain('product/PRD.md');
    expect(indexDoc?.rawContent).toContain('DOC-PRD');

    const roundTrip = renderSpaceDocument(approved.metadata, '# Body');
    const parsed = parseSpaceDocument(roundTrip);
    expect(parsed.metadata?.docId).toBe('DOC-PRD');
  });

  it('handles narrow .gitignore integration safely without exposing local .m31a runtime files', async () => {
    const gitignorePath = path.join(projectDir, '.gitignore');
    await fs.promises.writeFile(
      gitignorePath,
      ['**/.m31a/', '!/.m31a/', '.m31a/*', '!.m31a/settings.json'].join('\n') +
        '\n',
      'utf8',
    );

    const before = inspectGitignoreForSpace(projectDir);
    expect(before.spaceDirIgnored).toBe(true);

    const updated = ensureSpaceGitignoreRules(projectDir);
    expect(updated.updated).toBe(true);
    expect(updated.addedRules).toContain('!.m31a/.space/');

    const after = inspectGitignoreForSpace(projectDir);
    expect(after.spaceDirIgnored).toBe(false);

    const finalContent = await fs.promises.readFile(gitignorePath, 'utf8');
    expect(finalContent).toContain('.m31a/*');
    expect(finalContent).toContain('!.m31a/settings.json');
    expect(finalContent).toContain('!.m31a/.space/');
  });

  it('persists runtime state atomically with checksums, v0->v1 migration, corruption quarantine, and cross-project isolation', async () => {
    const storage = new Storage(projectDir);
    await storage.initialize();
    const paths = resolveEngineeringPaths(storage);

    const store = new EngineeringRuntimeStore(
      paths.runtimeEngineeringDir,
      'proj-1',
      projectDir,
      paths.spaceDir,
    );

    const state1 = await store.update((draft) => {
      draft.counters.milestone += 1;
    });
    expect(state1.counters.milestone).toBe(1);
    expect(fs.existsSync(store.stateFilePath)).toBe(true);

    // Reload from disk succeeds
    const store2 = new EngineeringRuntimeStore(
      paths.runtimeEngineeringDir,
      'proj-1',
      projectDir,
      paths.spaceDir,
    );
    const loaded = await store2.load();
    expect(loaded.counters.milestone).toBe(1);

    // Cross-project check rejects mismatched projectRoot
    const otherProject = path.join(tempRoot, 'other-repo');
    await fs.promises.mkdir(otherProject, { recursive: true });
    const crossStore = new EngineeringRuntimeStore(
      paths.runtimeEngineeringDir,
      'proj-1',
      otherProject,
      path.join(otherProject, '.m31a', '.space'),
    );
    await expect(crossStore.load()).rejects.toMatchObject({
      code: 'PROJECT_MISMATCH',
    });

    // Legacy v0 payload migrates cleanly to v1
    await fs.promises.writeFile(
      store.stateFilePath,
      JSON.stringify({
        schemaVersion: 0,
        projectId: 'proj-1',
        projectRoot: projectDir,
        spaceDir: paths.spaceDir,
        updatedAt: new Date().toISOString(),
      }),
      'utf8',
    );
    const migrated = await store2.load();
    expect(migrated.schemaVersion).toBe(1);
    expect(store2.getLastMigration()?.migrated).toBe(true);

    // Corrupted JSON is quarantined instead of silently discarded
    await fs.promises.writeFile(store.stateFilePath, '{bad json', 'utf8');
    let caughtError: unknown;
    try {
      await store2.load();
    } catch (error) {
      caughtError = error;
    }
    expect(caughtError).toBeInstanceOf(EngineeringStateError);
    const err = caughtError as EngineeringStateError;
    expect(err.code).toBe('CORRUPT_STATE');
    expect(err.quarantinePath).toBeTruthy();
    expect(fs.existsSync(err.quarantinePath!)).toBe(true);
  });
});
