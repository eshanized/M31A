import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { GenerateContentResponse } from '@m31a/genai';
import {
  getAvailableSkills,
  resolveSkillReference,
  prepareSkillAttachments,
} from './skillPreparation.js';
import { makeFakeConfig } from '../test-utils/config.js';
import { ApprovalMode, PolicyDecision } from '../policy/types.js';
import { PolicyEngine } from '../policy/policy-engine.js';
import { ACTIVATE_SKILL_TOOL_NAME } from '../tools/tool-names.js';
import { M31aChat, StreamEventType } from '../core/m31aChat.js';
import { convertSessionToClientHistory } from '../utils/sessionUtils.js';
import { loadConversationRecord } from '../services/chatRecordingService.js';
import type { ContentGenerator } from '../core/contentGenerator.js';
import { LlmRole } from '../telemetry/types.js';
import { ActivateSkillTool } from '../tools/activate-skill.js';
import { createMockMessageBus } from '../test-utils/mock-message-bus.js';

describe('skillPreparation', () => {
  let tempRoot: string;
  let workspaceDir: string;
  let userSkillsDir: string;
  let projectSkillsDir: string;
  let builtinSkillsDir: string;

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'skill-prep-test-'));
    workspaceDir = path.join(tempRoot, 'workspace');
    userSkillsDir = path.join(tempRoot, 'user-skills');
    projectSkillsDir = path.join(workspaceDir, '.m31a', 'skills');
    builtinSkillsDir = path.join(tempRoot, 'builtin-skills');

    await Promise.all([
      fs.mkdir(path.join(userSkillsDir, 'docs-writer'), { recursive: true }),
      fs.mkdir(path.join(projectSkillsDir, 'workspace-ci'), {
        recursive: true,
      }),
      fs.mkdir(path.join(builtinSkillsDir, 'code-reviewer'), {
        recursive: true,
      }),
    ]);

    await Promise.all([
      fs.writeFile(
        path.join(builtinSkillsDir, 'code-reviewer', 'SKILL.md'),
        '---\nname: code-reviewer\ndescription: Reviews code\n---\nInspect security issues.',
      ),
      fs.writeFile(
        path.join(userSkillsDir, 'docs-writer', 'SKILL.md'),
        '---\nname: docs-writer\ndescription: Writes documentation\n---\nUpdate docs.',
      ),
      fs.writeFile(
        path.join(projectSkillsDir, 'workspace-ci', 'SKILL.md'),
        '---\nname: workspace-ci\ndescription: CI helper\n---\nVerify workflows.',
      ),
    ]);
  });

  afterEach(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  function createConfiguredSkills(overrides: {
    trustedFolder?: boolean;
    skillsSupport?: boolean;
    adminEnabled?: boolean;
    disabledSkills?: string[];
    approvalMode?: ApprovalMode;
  }) {
    const config = makeFakeConfig({
      targetDir: workspaceDir,
      cwd: workspaceDir,
      trustedFolder: overrides.trustedFolder ?? true,
      skillsSupport: overrides.skillsSupport ?? true,
      adminSkillsEnabled: overrides.adminEnabled ?? true,
      disabledSkills: overrides.disabledSkills ?? [],
      approvalMode: overrides.approvalMode ?? ApprovalMode.DEFAULT,
      interactive: true,
    });
    const skillManager = config.getSkillManager();
    skillManager.setAdminSettings(overrides.adminEnabled ?? true);
    skillManager.addSkills([
      {
        name: 'code-reviewer',
        description: 'Reviews code',
        location: path.join(builtinSkillsDir, 'code-reviewer', 'SKILL.md'),
        body: 'Inspect security issues.',
        isBuiltin: true,
      },
      {
        name: 'docs-writer',
        description: 'Writes documentation',
        location: path.join(userSkillsDir, 'docs-writer', 'SKILL.md'),
        body: 'Update docs.',
        isBuiltin: false,
      },
      {
        name: 'workspace-ci',
        description: 'CI helper',
        location: path.join(projectSkillsDir, 'workspace-ci', 'SKILL.md'),
        body: 'Verify workflows.',
        isBuiltin: false,
      },
    ]);
    skillManager.setDisabledSkills(overrides.disabledSkills ?? []);
    return config;
  }

  describe('getAvailableSkills & resolveSkillReference', () => {
    it('filters disabled skills, respects skillsSupport, admin disablement, and workspace trust', () => {
      const disabledConfig = createConfiguredSkills({
        disabledSkills: ['docs-writer'],
      });
      expect(getAvailableSkills(disabledConfig).map((s) => s.name)).toEqual([
        'code-reviewer',
        'workspace-ci',
      ]);
      const disabledRes = resolveSkillReference(disabledConfig, 'docs-writer');
      expect(disabledRes.ok).toBe(false);
      if (!disabledRes.ok) {
        expect(disabledRes.reason).toBe('disabled');
      }

      const untrustedConfig = createConfiguredSkills({ trustedFolder: false });
      expect(getAvailableSkills(untrustedConfig).map((s) => s.name)).toEqual([
        'code-reviewer',
        'docs-writer',
      ]);
      const untrustedRes = resolveSkillReference(
        untrustedConfig,
        'workspace-ci',
      );
      expect(untrustedRes.ok).toBe(false);
      if (!untrustedRes.ok) {
        expect(untrustedRes.reason).toBe('untrusted_workspace');
      }

      const adminDisabledConfig = createConfiguredSkills({
        adminEnabled: false,
      });
      expect(getAvailableSkills(adminDisabledConfig)).toEqual([]);

      const unsupportedConfig = createConfiguredSkills({
        skillsSupport: false,
      });
      expect(getAvailableSkills(unsupportedConfig)).toEqual([]);
    });

    it('resolves exact names case-insensitively to canonical SkillDefinition', () => {
      const config = createConfiguredSkills({});
      const res = resolveSkillReference(config, 'Code-Reviewer');
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.skill.name).toBe('code-reviewer');
      }
    });
  });

  describe('prepareSkillAttachments', () => {
    it('deduplicates, preserves mention order, formats delimited XML, and stays prompt-scoped', async () => {
      const config = createConfiguredSkills({
        approvalMode: ApprovalMode.YOLO,
      });
      const policyEngine = new PolicyEngine({
        rules: [
          {
            toolName: ACTIVATE_SKILL_TOOL_NAME,
            decision: PolicyDecision.ALLOW,
            priority: 10,
          },
        ],
        approvalMode: ApprovalMode.YOLO,
      });
      vi.spyOn(config, 'getPolicyEngine').mockReturnValue(policyEngine);

      const result = await prepareSkillAttachments(config, [
        'docs-writer',
        'code-reviewer',
        'Docs-Writer',
        'workspace-ci',
      ]);

      expect(result.ok).toBe(true);
      expect(result.skills.map((s) => s.skill.name)).toEqual([
        'docs-writer',
        'code-reviewer',
        'workspace-ci',
      ]);

      const joined = result.formattedParts.map((p) => p.text ?? '').join('\n');
      const docsIdx = joined.indexOf('<activated_skill name="docs-writer">');
      const reviewIdx = joined.indexOf(
        '<activated_skill name="code-reviewer">',
      );
      const ciIdx = joined.indexOf('<activated_skill name="workspace-ci">');
      expect(docsIdx).toBeGreaterThan(-1);
      expect(reviewIdx).toBeGreaterThan(docsIdx);
      expect(ciIdx).toBeGreaterThan(reviewIdx);

      // Should appear only once even though docs-writer was mentioned twice
      expect(
        joined.match(/<activated_skill name="docs-writer">/g)?.length,
      ).toBe(1);

      // Prompt-scoped: SkillManager.activeSkillNames must NOT be globally mutated
      expect(config.getSkillManager().getActiveSkillNames()).toEqual([]);
      expect(config.getSkillManager().isSkillActive('docs-writer')).toBe(false);
    });

    it('requires confirmation for non-builtin skills and avoids partial side effects when cancelled', async () => {
      const config = createConfiguredSkills({});
      const policyEngine = new PolicyEngine({
        rules: [
          {
            toolName: ACTIVATE_SKILL_TOOL_NAME,
            decision: PolicyDecision.ASK_USER,
            priority: 10,
          },
        ],
        approvalMode: ApprovalMode.DEFAULT,
      });
      vi.spyOn(config, 'getPolicyEngine').mockReturnValue(policyEngine);

      const initialDirs = [...config.getWorkspaceContext().getDirectories()];
      const confirmMock = vi.fn().mockResolvedValue({
        approved: false,
        cancelled: true,
        cancelReason: 'User declined',
      });

      const result = await prepareSkillAttachments(
        config,
        ['code-reviewer', 'docs-writer', 'workspace-ci'],
        { confirmSkillActivations: confirmMock },
      );

      expect(result.ok).toBe(false);
      expect(result.cancelled).toBe(true);
      // Only non-built-in skills should require confirmation
      expect(confirmMock).toHaveBeenCalledTimes(1);
      const confirmedItems = confirmMock.mock.calls[0][0];
      expect(
        confirmedItems.map((i: { skill: { name: string } }) => i.skill.name),
      ).toEqual(['docs-writer', 'workspace-ci']);

      // Transactional guarantee: builtin skill dir must NOT have been added either
      expect(config.getWorkspaceContext().getDirectories()).toEqual(
        initialDirs,
      );
    });

    it('fails closed when confirmation is required but unavailable', async () => {
      const config = createConfiguredSkills({});
      const policyEngine = new PolicyEngine({
        rules: [
          {
            toolName: ACTIVATE_SKILL_TOOL_NAME,
            decision: PolicyDecision.ASK_USER,
            priority: 10,
          },
        ],
        approvalMode: ApprovalMode.DEFAULT,
      });
      vi.spyOn(config, 'getPolicyEngine').mockReturnValue(policyEngine);

      const result = await prepareSkillAttachments(config, [
        'code-reviewer',
        'docs-writer',
      ]);

      expect(result.ok).toBe(false);
      expect(result.error).toContain('docs-writer');
      expect(result.error).toContain('confirmation');
    });

    it('rolls back workspace directories if a later skill directory vanishes on disk', async () => {
      const config = createConfiguredSkills({
        approvalMode: ApprovalMode.YOLO,
      });
      const policyEngine = new PolicyEngine({
        rules: [
          {
            toolName: ACTIVATE_SKILL_TOOL_NAME,
            decision: PolicyDecision.ALLOW,
            priority: 10,
          },
        ],
        approvalMode: ApprovalMode.YOLO,
      });
      vi.spyOn(config, 'getPolicyEngine').mockReturnValue(policyEngine);

      const initialDirs = [...config.getWorkspaceContext().getDirectories()];
      // Simulate skill directory removed after discovery ("revoked")
      await fs.rm(path.join(userSkillsDir, 'docs-writer'), {
        recursive: true,
        force: true,
      });

      const result = await prepareSkillAttachments(config, [
        'code-reviewer',
        'docs-writer',
      ]);

      expect(result.ok).toBe(false);
      expect(result.failedSkillName).toBe('docs-writer');
      expect(config.getWorkspaceContext().getDirectories()).toEqual(
        initialDirs,
      );
    });

    it('prevents ActivateSkillTool from activating disabled skills', async () => {
      const config = createConfiguredSkills({
        disabledSkills: ['docs-writer'],
      });
      const tool = new ActivateSkillTool(config, createMockMessageBus());
      const invocation = tool.build({ name: 'code-reviewer' });
      // Verify disabled skill fails in execute even if constructed
      config.getSkillManager().setDisabledSkills(['code-reviewer']);
      const result = await invocation.execute({
        abortSignal: new AbortController().signal,
      });
      expect(result.error).toBeDefined();
      expect(result.llmContent).toContain('disabled');
      expect(config.getSkillManager().isSkillActive('code-reviewer')).toBe(
        false,
      );
    });
  });

  describe('Durable history, retry deduplication, and session resume', () => {
    it('retains attached skills once across retries and restores them on session resume', async () => {
      const config = createConfiguredSkills({
        approvalMode: ApprovalMode.YOLO,
      });
      const policyEngine = new PolicyEngine({
        rules: [
          {
            toolName: ACTIVATE_SKILL_TOOL_NAME,
            decision: PolicyDecision.ALLOW,
            priority: 10,
          },
        ],
        approvalMode: ApprovalMode.YOLO,
      });
      vi.spyOn(config, 'getPolicyEngine').mockReturnValue(policyEngine);

      const chatsDir = path.join(config.storage.getProjectTempDir(), 'chats');
      await fs.mkdir(chatsDir, { recursive: true });

      const recordedRequests: unknown[] = [];
      let callAttempt = 0;
      const mockContentGenerator: ContentGenerator = {
        generateContent: vi.fn(),
        generateContentStream: vi.fn().mockImplementation(async (req) => {
          recordedRequests.push(req);
          callAttempt++;
          if (callAttempt === 1) {
            return (async function* () {
              // Empty stream without finishReason triggers InvalidStreamError -> RETRY
              yield { candidates: [] } as unknown as GenerateContentResponse;
            })();
          }
          return (async function* () {
            yield {
              candidates: [
                {
                  content: {
                    role: 'model',
                    parts: [{ text: 'Reviewed code and docs.' }],
                  },
                  finishReason: 'STOP',
                },
              ],
            } as unknown as GenerateContentResponse;
          })();
        }),
        countTokens: vi.fn().mockResolvedValue({ totalTokens: 100 }),
        embedContent: vi.fn(),
      } as unknown as ContentGenerator;

      vi.spyOn(config, 'getContentGenerator').mockReturnValue(
        mockContentGenerator,
      );
      vi.spyOn(config, 'getMaxAttempts').mockReturnValue(3);

      const chat = new M31aChat(config, 'system prompt', [], []);
      await chat.initialize();

      const prep = await prepareSkillAttachments(config, [
        'code-reviewer',
        'docs-writer',
      ]);
      expect(prep.ok).toBe(true);

      const displayPrompt = '@code-reviewer @docs-writer Review auth.';
      const queryParts = [{ text: displayPrompt }, ...prep.formattedParts];

      const stream = await chat.sendMessageStream(
        { model: 'test-model' },
        queryParts,
        'prompt-1',
        new AbortController().signal,
        LlmRole.MAIN,
        displayPrompt,
      );

      const events: string[] = [];
      for await (const ev of stream) {
        events.push(ev.type);
      }

      expect(events).toContain(StreamEventType.RETRY);
      expect(events).toContain(StreamEventType.CHUNK);
      expect(callAttempt).toBe(2);

      // Verify retry did NOT duplicate skill instructions in the outgoing request
      const secondReq = recordedRequests[1] as {
        contents: Array<{ role: string; parts: Array<{ text?: string }> }>;
      };
      const allRequestText = secondReq.contents
        .flatMap((c) => c.parts.map((p) => p.text ?? ''))
        .join('\n');
      expect(
        allRequestText.match(/<activated_skill name="code-reviewer">/g)?.length,
      ).toBe(1);
      expect(
        allRequestText.match(/<activated_skill name="docs-writer">/g)?.length,
      ).toBe(1);

      // Verify durable conversation record keeps both content (with skills) & displayContent
      const recFile = chat.getChatRecordingService().getConversationFilePath()!;
      const loaded = await loadConversationRecord(recFile);
      expect(loaded).not.toBeNull();
      const userMsg = loaded!.messages.find((m) => m.type === 'user');
      expect(userMsg?.displayContent).toEqual([{ text: displayPrompt }]);

      // Verify session resume reconstructs full skill context in client history
      const resumedHistory = convertSessionToClientHistory(loaded!.messages);
      const resumedText = resumedHistory
        .flatMap((turn) => turn.content.parts?.map((p) => p.text ?? '') ?? [])
        .join('\n');
      expect(resumedText).toContain('<activated_skill name="code-reviewer">');
      expect(resumedText).toContain('<activated_skill name="docs-writer">');
      expect(resumedText).toContain('Inspect security issues.');
      expect(resumedText).toContain('Update docs.');
    });
  });
});
