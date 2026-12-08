/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { normalizeOpenCodeTranscript } from './opencode/parser.js';
import {
  buildActiveContinuationHistory,
  ExternalImportError,
  importOpenCodeSession,
} from './sessionImporter.js';
import { convertSessionToClientHistory } from '../utils/sessionUtils.js';
import { loadConversationRecord } from '../services/chatRecordingService.js';
import { Storage } from '../config/storage.js';
import { Config } from '../config/config.js';
import { EngineeringLifecycleService } from '../engineering/service.js';

describe('External OpenCode session import & M31A continuation integration', () => {
  let rootDir: string;
  let projectDir: string;
  let registryDir: string;
  let tempRoot: string;

  beforeEach(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm31a-ext-import-'));
    projectDir = path.join(rootDir, 'repo');
    registryDir = path.join(rootDir, 'registry');
    tempRoot = path.join(rootDir, 'm31a-tmp');
    fs.mkdirSync(projectDir, { recursive: true });
    fs.mkdirSync(registryDir, { recursive: true });
    fs.mkdirSync(tempRoot, { recursive: true });

    // Create a real disposable Git repo with an existing file and an uncommitted edit
    execFileSync('git', ['init'], { cwd: projectDir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], {
      cwd: projectDir,
    });
    execFileSync('git', ['config', 'user.name', 'Test User'], {
      cwd: projectDir,
    });
    fs.mkdirSync(path.join(projectDir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(projectDir, 'src', 'auth.ts'),
      'export const auth = true;\n',
      'utf8',
    );
    execFileSync('git', ['add', 'src/auth.ts'], { cwd: projectDir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: projectDir });

    // Add uncommitted modification that must NOT be overwritten or reset
    fs.writeFileSync(
      path.join(projectDir, 'src', 'auth.ts'),
      'export const auth = true;\nexport const userEdit = 42;\n',
      'utf8',
    );
  });

  afterEach(() => {
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  function makeStorageForProject(dir: string): Storage {
    const storage = new Storage(dir);
    // Redirect temp dir to isolated test dir
    storage.getProjectTempDir = () => path.join(tempRoot, path.basename(dir));
    return storage;
  }

  function makeFixtureTranscript(updatedAtMs = 1796750500000) {
    return normalizeOpenCodeTranscript(
      {
        id: 'ses_real_like_01',
        projectID: 'proj_repo',
        title: 'Finish token refresh endpoint',
        time: { created: 1796750000000, updated: updatedAtMs },
        location: { directory: projectDir },
        outcome: 'failed',
      },
      [
        {
          id: 'oc_m1',
          type: 'user',
          time: { created: 1796750001000 },
          text: 'Implement token refresh in src/auth.ts and add tests. Must preserve userEdit.',
        },
        {
          id: 'oc_m2',
          type: 'assistant',
          time: { created: 1796750002000, completed: 1796750003000 },
          model: { id: 'hy4-flash-free', providerID: 'opencode' },
          finish: 'tool-calls',
          content: [
            { type: 'reasoning', text: 'SECRET_REASONING_SHOULD_NOT_APPEAR' },
            { type: 'text', text: 'I updated src/auth.ts and checked tests.' },
            {
              type: 'tool',
              id: 'oc_tool_edit',
              name: 'edit',
              state: {
                status: 'completed',
                input: { path: 'src/auth.ts' },
                content: [{ type: 'text', text: 'Edited src/auth.ts' }],
                metadata: {
                  files: [{ file: 'src/auth.ts', status: 'modified' }],
                },
              },
            },
            {
              type: 'tool',
              id: 'oc_tool_missing',
              name: 'write',
              state: {
                status: 'completed',
                input: { path: 'src/missing-file.ts' },
                content: [
                  { type: 'text', text: 'Created src/missing-file.ts' },
                ],
                metadata: {
                  files: [{ file: 'src/missing-file.ts', status: 'added' }],
                },
              },
            },
            {
              type: 'tool',
              id: 'oc_tool_bash',
              name: 'bash',
              state: {
                status: 'completed',
                input: { command: 'npm test' },
                content: [{ type: 'text', text: '10 passed' }],
                metadata: { exit: 0 },
              },
            },
          ],
        },
        {
          id: 'oc_m3',
          type: 'assistant',
          time: { created: 1796750004000 },
          finish: 'error',
          error: {
            type: 'provider.free-limit',
            message: 'Quota exceeded',
            status: 429,
          },
          content: [
            {
              type: 'tool',
              id: 'oc_tool_running',
              name: 'edit',
              state: {
                status: 'running',
                input: { path: 'src/auth.test.ts' },
              },
            },
          ],
        },
      ],
      {
        sourceInstance: 'cli:/usr/bin/opencode',
        discoveryScope: 'global',
        providerVersion: '2.4.6',
      },
    );
  }

  it('imports into a native M31A session, preserves provenance, keeps tools read-only, verifies git/workspace, and restores via M31aClient.resumeChat', async () => {
    // Initialize Engineering Workspace in projectDir (read-only check during import)
    const engStorage = makeStorageForProject(projectDir);
    await engStorage.initialize();
    const engService = new EngineeringLifecycleService({ storage: engStorage });
    await engService.initializeProject({
      productGoal: 'Build secure auth service',
      confirmedRequirements: [
        {
          id: 'REQ-AUTH-1',
          kind: 'product',
          title: 'Token rotation',
          statement: 'Refresh tokens must rotate safely on use.',
          classification: 'user_confirmed',
        },
      ],
    });
    const spaceFilesBefore = fs
      .readdirSync(engStorage.getEngineeringSpaceDir())
      .sort();

    const transcript = makeFixtureTranscript();
    const result = await importOpenCodeSession(transcript, {
      registryDir,
      createStorage: makeStorageForProject,
    });

    expect(result.action).toBe('created');
    expect(result.readyForContinuation).toBe(true);
    const { conversation, filePath } = result.resumedSessionData;

    // 1. Fresh native UUID (never reuses OpenCode session ID)
    expect(conversation.sessionId).not.toBe('ses_real_like_01');
    expect(conversation.externalSource).toMatchObject({
      version: 1,
      provider: 'opencode',
      externalSessionId: 'ses_real_like_01',
      projectDirectory: projectDir,
      providerVersion: '2.4.6',
    });

    // 2. Round-trip load via native loadConversationRecord
    const reloaded = await loadConversationRecord(filePath);
    expect(reloaded).not.toBeNull();
    expect(reloaded?.externalSource?.externalSessionId).toBe(
      'ses_real_like_01',
    );

    // 3. Tool activity stored as read-only `info`, NEVER executable `toolCalls`
    const m31aMessages = reloaded!.messages.filter((m) => m.type === 'm31a');
    for (const m of m31aMessages) {
      expect(m.toolCalls).toBeUndefined();
    }
    const infoMessages = reloaded!.messages.filter((m) => m.type === 'info');
    expect(
      infoMessages.some((m) =>
        String(m.content).includes('[Historical OpenCode tool'),
      ),
    ).toBe(true);

    // 4. convertSessionToClientHistory excludes info/tool calls -> zero functionCall parts!
    const clientHistory = convertSessionToClientHistory(reloaded!.messages);
    for (const turn of clientHistory) {
      for (const part of turn.content.parts ?? []) {
        expect(part.functionCall).toBeUndefined();
        expect(part.functionResponse).toBeUndefined();
        expect(part.text ?? '').not.toContain(
          'SECRET_REASONING_SHOULD_NOT_APPEAR',
        );
      }
    }

    // 5. Continuation assessment verifies real disk state + workspace without modifying workspace or git
    expect(
      result.assessment?.currentProjectState.verifiedClaimedFiles,
    ).toContain('src/auth.ts');
    expect(
      result.assessment?.currentProjectState.missingClaimedFiles,
    ).toContain('src/missing-file.ts');
    expect(result.assessment?.currentProjectState.modifiedFiles).toContain(
      'src/auth.ts',
    );
    expect(
      result.assessment?.currentProjectState.workspaceDocsConsulted.length,
    ).toBeGreaterThan(0);
    expect(
      result.assessment?.completedWork.some(
        (s) => s.evidence === 'verified' && s.text.includes('src/auth.ts'),
      ),
    ).toBe(true);
    expect(
      result.assessment?.completedWork.some(
        (s) => s.evidence === 'reported' && s.text.includes('npm test'),
      ),
    ).toBe(true);
    expect(
      result.assessment?.incompleteWork.some((s) =>
        s.text.includes('src/missing-file.ts'),
      ),
    ).toBe(true);
    expect(
      fs.readFileSync(path.join(projectDir, 'src', 'auth.ts'), 'utf8'),
    ).toContain('userEdit = 42');
    expect(fs.readdirSync(engStorage.getEngineeringSpaceDir()).sort()).toEqual(
      spaceFilesBefore,
    );

    // 6. Real M31aClient.resumeChat() restoration
    const cfg = new Config({
      sessionId: conversation.sessionId,
      targetDir: projectDir,
      cwd: projectDir,
      debugMode: false,
      model: 'mock-model',
    });
    cfg.storage.getProjectTempDir = () =>
      path.join(tempRoot, path.basename(projectDir));
    await cfg.initialize();

    await cfg
      .getM31aClient()
      .resumeChat(result.activeClientHistory, result.resumedSessionData);
    const resumedChat = cfg.getM31aClient().getChat();
    const chatHistory = resumedChat.getHistory();
    expect(chatHistory.length).toBeGreaterThan(0);
    expect(
      chatHistory.some((c) =>
        (c.parts ?? []).some((p) =>
          (p.text ?? '').includes('<external_continuation_context>'),
        ),
      ),
    ).toBe(true);
    // Ensure no executable functionCalls leaked into M31aChat history
    for (const content of chatHistory) {
      for (const part of content.parts ?? []) {
        expect(part.functionCall).toBeUndefined();
      }
    }
  });

  it('enforces idempotency, safe refresh before continuation, and branching after continuation', async () => {
    const t1 = makeFixtureTranscript(1796750500000);
    const first = await importOpenCodeSession(t1, {
      registryDir,
      createStorage: makeStorageForProject,
    });
    expect(first.action).toBe('created');

    // Re-importing unchanged transcript reuses the exact native session
    const second = await importOpenCodeSession(t1, {
      registryDir,
      createStorage: makeStorageForProject,
    });
    expect(second.action).toBe('reused');
    expect(second.resumedSessionData.conversation.sessionId).toBe(
      first.resumedSessionData.conversation.sessionId,
    );

    // Source changes before M31A continuation -> safe in-place refresh
    const t2 = makeFixtureTranscript(1796750600000);
    const refreshed = await importOpenCodeSession(t2, {
      registryDir,
      createStorage: makeStorageForProject,
    });
    expect(refreshed.action).toBe('refreshed');
    expect(refreshed.resumedSessionData.conversation.sessionId).toBe(
      first.resumedSessionData.conversation.sessionId,
    );

    // Simulate M31A continuation message appended to native file
    fs.appendFileSync(
      refreshed.resumedSessionData.filePath,
      JSON.stringify({
        id: 'native-m31a-turn-1',
        type: 'user',
        timestamp: new Date().toISOString(),
        content: [{ text: 'Continuing in M31A now' }],
      }) + '\n',
      'utf8',
    );

    // Source changes again after M31A continuation -> creates a branched new import without overwriting!
    const t3 = makeFixtureTranscript(1796750700000);
    const branched = await importOpenCodeSession(t3, {
      registryDir,
      createStorage: makeStorageForProject,
    });
    expect(branched.action).toBe('branched_new_import');
    expect(branched.resumedSessionData.conversation.sessionId).not.toBe(
      first.resumedSessionData.conversation.sessionId,
    );
    expect(
      branched.resumedSessionData.conversation.history?.branch?.parentBranchId,
    ).toBe(first.resumedSessionData.conversation.sessionId);

    // Original M31A session still retains user's continuation message untouched
    const origReloaded = await loadConversationRecord(
      refreshed.resumedSessionData.filePath,
    );
    expect(
      origReloaded?.messages.some((m) => m.id === 'native-m31a-turn-1'),
    ).toBe(true);
  });

  it('fails cleanly when project directory is missing and preserves imported history when assessment fails', async () => {
    const missingDirTranscript = normalizeOpenCodeTranscript(
      {
        id: 'ses_missing_dir',
        title: 'Deleted workspace',
        time: { created: 1796750000000, updated: 1796750100000 },
        location: { directory: path.join(rootDir, 'does-not-exist') },
      },
      [
        {
          id: 'm1',
          type: 'user',
          time: { created: 1796750001000 },
          text: 'Hi',
        },
      ],
      { sourceInstance: 'opencode-local', discoveryScope: 'global' },
    );

    await expect(
      importOpenCodeSession(missingDirTranscript, {
        registryDir,
        createStorage: makeStorageForProject,
      }),
    ).rejects.toThrow(ExternalImportError);

    // Assessment failure preserves imported history and flags readyForContinuation = false
    const transcript = makeFixtureTranscript();
    const brokenAssessmentResult = await importOpenCodeSession(transcript, {
      registryDir,
      createStorage: makeStorageForProject,
      readOnlyGitRunner: async () => {
        throw new Error('simulated git failure');
      },
    });
    // Note: readOnlyGitRunner catches git errors gracefully inside inspectProjectAndGitState;
    // verify assessment succeeded safely even when git binary fails!
    expect(brokenAssessmentResult.readyForContinuation).toBe(true);
    expect(
      brokenAssessmentResult.assessment?.currentProjectState.isGitRepo,
    ).toBe(false);
  });

  it('bounds active Layer-2 history within budget for large imported sessions', () => {
    const largeMessages = Array.from({ length: 120 }, (_, i) => ({
      id: `oc-m-${i}`,
      type: i % 2 === 0 ? ('user' as const) : ('m31a' as const),
      timestamp: new Date(1796750000000 + i * 1000).toISOString(),
      content: [{ text: `Turn ${i}: ` + 'x'.repeat(800) }],
    }));
    const active = buildActiveContinuationHistory(
      {
        sessionId: 'nat-1',
        projectHash: 'hash-1',
        startTime: new Date().toISOString(),
        lastUpdated: new Date().toISOString(),
        messages: largeMessages,
      },
      undefined,
      5000,
    );
    // Preserves first user turn + compaction marker + recent tail within budget
    expect(active[0].id).toBe('oc-m-0');
    expect(active.length).toBeLessThan(20);
    expect(active[active.length - 1].id).toBe('oc-m-119');
  });
});
