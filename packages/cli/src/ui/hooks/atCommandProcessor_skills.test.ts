import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  ApprovalMode,
  Config,
  GlobTool,
  MessageBus,
  PolicyDecision,
  PolicyEngine,
  ReadManyFilesTool,
  SkillManager,
  StandardFileSystemService,
  ToolConfirmationOutcome,
  ToolRegistry,
  TrustLevel,
  WorkspaceContext,
  ACTIVATE_SKILL_TOOL_NAME,
  classifyTaskIntent,
  extractUserIntentText,
  resetTrustedFoldersForTesting,
} from '@m31a/core';
import { handleAtCommand, checkPermissions } from './atCommandProcessor.js';

function partToText(part: unknown): string {
  if (typeof part === 'string') return part;
  if (part && typeof part === 'object' && 'text' in part) {
    return String((part as { text?: string }).text ?? '');
  }
  return '';
}

describe('atCommandProcessor multi-skill support', () => {
  let tempRoot: string;
  let workspaceDir: string;
  let srcDir: string;
  let userSkillsDir: string;
  let projectSkillsDir: string;
  let builtinSkillsDir: string;
  let skillManager: SkillManager;
  let workspaceContext: WorkspaceContext;
  let policyEngine: PolicyEngine;
  let messageBus: MessageBus;
  let addItem: ReturnType<typeof vi.fn>;
  let onDebugMessage: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'at-proc-skills-'));
    workspaceDir = path.join(tempRoot, 'workspace');
    srcDir = path.join(workspaceDir, 'src');
    userSkillsDir = path.join(tempRoot, 'user-skills');
    projectSkillsDir = path.join(workspaceDir, '.m31a', 'skills');
    builtinSkillsDir = path.join(tempRoot, 'builtin-skills');

    await Promise.all([
      fs.mkdir(srcDir, { recursive: true }),
      fs.mkdir(path.join(builtinSkillsDir, 'code-reviewer'), {
        recursive: true,
      }),
      fs.mkdir(path.join(userSkillsDir, 'docs-writer'), { recursive: true }),
      fs.mkdir(path.join(userSkillsDir, 'spaced-docs'), { recursive: true }),
      fs.mkdir(path.join(projectSkillsDir, 'ci'), { recursive: true }),
      fs.mkdir(path.join(builtinSkillsDir, 'disabled-skill'), {
        recursive: true,
      }),
    ]);

    await Promise.all([
      fs.writeFile(
        path.join(srcDir, 'auth.ts'),
        'export const authOk = true;\n',
      ),
      fs.writeFile(
        path.join(builtinSkillsDir, 'code-reviewer', 'SKILL.md'),
        '---\nname: code-reviewer\ndescription: Reviews code\n---\nCheck security and correctness.',
      ),
      fs.writeFile(
        path.join(userSkillsDir, 'docs-writer', 'SKILL.md'),
        '---\nname: docs-writer\ndescription: Writes docs\n---\nKeep README updated.',
      ),
      fs.writeFile(
        path.join(userSkillsDir, 'spaced-docs', 'SKILL.md'),
        '---\nname: docs writer\ndescription: Spaced docs skill\n---\nWrite structured docs.',
      ),
      fs.writeFile(
        path.join(projectSkillsDir, 'ci', 'SKILL.md'),
        '---\nname: ci\ndescription: Checks CI\n---\nInspect workflow YAML.',
      ),
      fs.writeFile(
        path.join(builtinSkillsDir, 'disabled-skill', 'SKILL.md'),
        '---\nname: disabled-skill\ndescription: Disabled\n---\nShould not load.',
      ),
    ]);

    skillManager = new SkillManager();
    skillManager.setAdminSettings(true);
    skillManager.addSkills([
      {
        name: 'code-reviewer',
        description: 'Reviews code',
        location: path.join(builtinSkillsDir, 'code-reviewer', 'SKILL.md'),
        body: 'Check security and correctness.',
        isBuiltin: true,
      },
      {
        name: 'docs-writer',
        description: 'Writes docs',
        location: path.join(userSkillsDir, 'docs-writer', 'SKILL.md'),
        body: 'Keep README updated.',
        isBuiltin: false,
      },
      {
        name: 'docs writer',
        description: 'Spaced docs skill',
        location: path.join(userSkillsDir, 'spaced-docs', 'SKILL.md'),
        body: 'Write structured docs.',
        isBuiltin: false,
      },
      {
        name: 'ci',
        description: 'Checks CI',
        location: path.join(projectSkillsDir, 'ci', 'SKILL.md'),
        body: 'Inspect workflow YAML.',
        isBuiltin: false,
      },
      {
        name: 'disabled-skill',
        description: 'Disabled',
        location: path.join(builtinSkillsDir, 'disabled-skill', 'SKILL.md'),
        body: 'Should not load.',
        isBuiltin: true,
      },
    ]);
    skillManager.setDisabledSkills(['disabled-skill']);

    workspaceContext = new WorkspaceContext(workspaceDir);
    policyEngine = new PolicyEngine({
      rules: [
        {
          toolName: ACTIVATE_SKILL_TOOL_NAME,
          decision: PolicyDecision.ASK_USER,
          priority: 10,
        },
      ],
      approvalMode: ApprovalMode.DEFAULT,
    });
    messageBus = new MessageBus(policyEngine);
    addItem = vi.fn();
    onDebugMessage = vi.fn();
  });

  afterEach(async () => {
    resetTrustedFoldersForTesting();
    vi.unstubAllEnvs();
    await fs.rm(tempRoot, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  function createConfig(overrides?: {
    trustedFolder?: boolean;
    skillsSupport?: boolean;
    adminEnabled?: boolean;
    policyEngine?: PolicyEngine;
    interactive?: boolean;
  }): Config {
    if (overrides?.adminEnabled !== undefined) {
      skillManager.setAdminSettings(overrides.adminEnabled);
    }
    const engine = overrides?.policyEngine ?? policyEngine;
    const mcpReadResource = vi.fn().mockResolvedValue({
      contents: [{ uri: 'resource://logs', text: 'LOG LINE 1' }],
    });

    const toolRegistryRef: { current?: ToolRegistry } = {};
    const config = {
      isSandboxed: () => false,
      getTargetDir: () => workspaceDir,
      getProjectRoot: () => workspaceDir,
      getWorkspaceContext: () => workspaceContext,
      getToolRegistry: () => toolRegistryRef.current!,
      validatePathAccess: () => null,
      getFileService: () => ({
        filterFilesWithReport: (files: string[]) => ({
          filteredPaths: files,
          gitIgnoredCount: 0,
          m31aIgnoredCount: 0,
        }),
        shouldIgnoreFile: () => false,
      }),
      getFileSystemService: () => new StandardFileSystemService(),
      getEnableRecursiveFileSearch: () => true,
      getFileFilteringRespectGitIgnore: () => false,
      getFileFilteringRespectM31aIgnore: () => false,
      getFileFilteringEnableFuzzySearch: () => true,
      getFileExclusions: () => ({
        getGlobExcludes: () => [],
        getReadManyFilesExcludes: () => [],
      }),
      getFileFilteringOptions: () => ({
        respectGitIgnore: false,
        respectM31aIgnore: false,
      }),
      getSkillManager: () => skillManager,
      isSkillsSupportEnabled: () => overrides?.skillsSupport ?? true,
      isTrustedFolder: () => overrides?.trustedFolder ?? true,
      storage: {
        getProjectSkillsDir: () => projectSkillsDir,
      },
      getPolicyEngine: () => engine,
      getMessageBus: () => messageBus,
      getApprovalMode: () => ApprovalMode.DEFAULT,
      isInteractive: () => overrides?.interactive ?? true,
      getAgentRegistry: () => ({
        getDefinition: (name: string) =>
          name === 'security-agent'
            ? {
                name: 'security-agent',
                displayName: 'Security Agent',
                description: 'Audits security',
              }
            : undefined,
      }),
      getResourceRegistry: () => ({
        findResourceByUri: (id: string) =>
          id === 'server:resource://logs'
            ? { serverName: 'server', uri: 'resource://logs', name: 'logs' }
            : undefined,
      }),
      getMcpClientManager: () => ({
        findResourceByUri: (uri: string) =>
          uri === 'server:resource://logs'
            ? { serverName: 'server', uri: 'resource://logs', name: 'logs' }
            : undefined,
        getClient: (serverName: string) =>
          serverName === 'server'
            ? { readResource: mcpReadResource }
            : undefined,
      }),
      getMemoryContextManager: () => undefined,
      getExcludeTools: () => [],
      getEnableShellOutputEfficiency: () => true,
      getDebugMode: () => false,
      getSessionId: () => 'test-session-id',
      getExperiments: () => undefined,
      getSanitizedConfig: () => ({}),
    } as unknown as Config;

    const registry = new ToolRegistry(config, messageBus);
    registry.registerTool(new ReadManyFilesTool(config, messageBus));
    registry.registerTool(new GlobTool(config, messageBus));
    toolRegistryRef.current = registry;
    return config;
  }

  it('resolves multiple skills in order, deduplicates repeats, and attaches delimited XML in one prompt', async () => {
    const config = createConfig();
    const confirmSkillActivations = vi
      .fn()
      .mockImplementation(async (items) => ({
        approved: true as const,
        decisions: items.map((item: { skill: { name: string } }) => ({
          skillName: item.skill.name,
          outcome: ToolConfirmationOutcome.ProceedOnce,
        })),
      }));

    const res = await handleAtCommand({
      query:
        '@docs-writer @code-reviewer @docs-writer Review auth and update docs.',
      config,
      addItem,
      onDebugMessage,
      messageId: 1,
      signal: new AbortController().signal,
      confirmSkillActivations,
    });

    expect(res.error).toBeUndefined();
    expect(res.cancelled).toBeUndefined();
    expect(res.processedQuery).not.toBeNull();

    const partsText = (res.processedQuery as unknown[]).map(partToText);
    const fullText = partsText.join('\n');

    const docsIdx = fullText.indexOf('<activated_skill name="docs-writer">');
    const reviewIdx = fullText.indexOf(
      '<activated_skill name="code-reviewer">',
    );
    expect(docsIdx).toBeGreaterThan(-1);
    expect(reviewIdx).toBeGreaterThan(docsIdx);
    // Deduplicated
    expect(
      fullText.match(/<activated_skill name="docs-writer">/g),
    ).toHaveLength(1);
    expect(fullText).toContain('Review auth and update docs.');
    // Built-in skill skipped confirmation; only docs-writer required confirmation
    expect(confirmSkillActivations).toHaveBeenCalledTimes(1);
    expect(confirmSkillActivations.mock.calls[0][0]).toHaveLength(1);
    expect(confirmSkillActivations.mock.calls[0][0][0].skill.name).toBe(
      'docs-writer',
    );
    // Prompt-scoped: SkillManager global active list is NOT mutated
    expect(skillManager.isSkillActive('code-reviewer')).toBe(false);
    expect(skillManager.isSkillActive('docs-writer')).toBe(false);
  });

  it('supports mixed skill, file, agent, and MCP resource references in one prompt', async () => {
    const config = createConfig();
    const confirmSkillActivations = vi
      .fn()
      .mockImplementation(async (items) => ({
        approved: true as const,
        decisions: items.map((item: { skill: { name: string } }) => ({
          skillName: item.skill.name,
          outcome: ToolConfirmationOutcome.ProceedOnce,
        })),
      }));

    const res = await handleAtCommand({
      query:
        '@code-reviewer @src/auth.ts @docs-writer @server:resource://logs @security-agent Audit everything.',
      config,
      addItem,
      onDebugMessage,
      messageId: 2,
      signal: new AbortController().signal,
      confirmSkillActivations,
    });

    expect(res.error).toBeUndefined();
    const joined = (res.processedQuery as unknown[]).map(partToText).join('\n');
    expect(joined).toContain('<activated_skill name="code-reviewer">');
    expect(joined).toContain('<activated_skill name="docs-writer">');
    expect(joined).toContain('export const authOk = true;');
    expect(joined).toContain('LOG LINE 1');
    expect(joined).toContain('Audit everything.');
  });

  it('records explicit @skill attachments as prompt-scoped without activating them', async () => {
    const config = createConfig();
    const recordSkillActivity = vi.fn();
    Object.defineProperty(config, 'getM31aClient', {
      configurable: true,
      value: () => ({
        getChatRecordingService: () => ({ recordSkillActivity }),
      }),
    });

    const confirmSkillActivations = vi
      .fn()
      .mockImplementation(async (items) => ({
        approved: true as const,
        decisions: items.map((item: { skill: { name: string } }) => ({
          skillName: item.skill.name,
          outcome: ToolConfirmationOutcome.ProceedOnce,
        })),
      }));

    const result = await handleAtCommand({
      query: '@docs-writer attach these instructions',
      config,
      addItem,
      onDebugMessage,
      messageId: 88,
      promptId: 'prompt-attachment-1',
      signal: new AbortController().signal,
      confirmSkillActivations,
    });

    expect(result.error).toBeUndefined();
    expect(recordSkillActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        skillName: 'docs-writer',
        source: 'user-attachment',
        status: 'attached',
        promptId: 'prompt-attachment-1',
        agentId: 'main',
      }),
    );
    expect(skillManager.getActiveSkillNames()).toEqual([]);
  });

  it('supports quoted/escaped skill names and ignores literal \\@, partial paths, and unknown names', async () => {
    const config = createConfig();
    const confirmSkillActivations = vi
      .fn()
      .mockImplementation(async (items) => ({
        approved: true as const,
        decisions: items.map((item: { skill: { name: string } }) => ({
          skillName: item.skill.name,
          outcome: ToolConfirmationOutcome.ProceedOnce,
        })),
      }));

    const quotedRes = await handleAtCommand({
      query: '@docs\\ writer @"code-reviewer" Check docs.',
      config,
      addItem,
      onDebugMessage,
      messageId: 3,
      signal: new AbortController().signal,
      confirmSkillActivations,
    });

    expect(quotedRes.error).toBeUndefined();
    const quotedText = (quotedRes.processedQuery as unknown[])
      .map(partToText)
      .join('\n');
    expect(quotedText).toContain('<activated_skill name="docs writer">');
    expect(quotedText).toContain('<activated_skill name="code-reviewer">');

    // Literal \@code-reviewer should NOT trigger skill resolution
    const escapedRes = await handleAtCommand({
      query: '\\@code-reviewer explain this literal text',
      config,
      addItem,
      onDebugMessage,
      messageId: 4,
      signal: new AbortController().signal,
      escapePastedAtSymbols: true,
    });
    expect(escapedRes.error).toBeUndefined();
    expect(
      (escapedRes.processedQuery as unknown[]).map(partToText).join('\n'),
    ).not.toContain('<activated_skill');

    // Unknown or partial filename @auth falls back to file lookup, NOT skill error
    const partialRes = await handleAtCommand({
      query: '@code-rev check partial',
      config,
      addItem,
      onDebugMessage,
      messageId: 5,
      signal: new AbortController().signal,
    });
    expect(partialRes.error).toBeUndefined();
    expect(
      (partialRes.processedQuery as unknown[]).map(partToText).join('\n'),
    ).not.toContain('<activated_skill');
  });

  it('ignores @skill mentions during file checkPermissions validation', async () => {
    const config = createConfig();
    const blocked = await checkPermissions(
      '@code-reviewer @docs-writer Review cleanly.',
      config,
    );
    expect(blocked).toEqual([]);
  });

  it('blocks disabled/untrusted/policy-denied skills and cancels cleanly without partial workspace mutations', async () => {
    const config = createConfig();
    const recordSkillActivity = vi.fn();
    Object.defineProperty(config, 'getM31aClient', {
      configurable: true,
      value: () => ({
        getChatRecordingService: () => ({ recordSkillActivity }),
      }),
    });
    const initialDirs = [...workspaceContext.getDirectories()];

    // Disabled skill
    const disabledRes = await handleAtCommand({
      query: '@code-reviewer @disabled-skill Check',
      config,
      addItem,
      onDebugMessage,
      messageId: 6,
      signal: new AbortController().signal,
    });
    expect(disabledRes.processedQuery).toBeNull();
    expect(disabledRes.error).toContain('disabled-skill');
    expect(recordSkillActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        skillName: 'disabled-skill',
        source: 'user-attachment',
        status: 'failed',
      }),
    );
    expect(workspaceContext.getDirectories()).toEqual(initialDirs);

    // Untrusted workspace skill
    const untrustedConfig = createConfig({ trustedFolder: false });
    const untrustedRes = await handleAtCommand({
      query: '@code-reviewer @ci Check CI',
      config: untrustedConfig,
      addItem,
      onDebugMessage,
      messageId: 7,
      signal: new AbortController().signal,
    });
    expect(untrustedRes.processedQuery).toBeNull();
    expect(untrustedRes.error).toContain('ci');
    expect(workspaceContext.getDirectories()).toEqual(initialDirs);

    // Cancelled confirmation leaves no partial workspace dirs and rejects submission
    const cancelRes = await handleAtCommand({
      query: '@code-reviewer @docs-writer Check docs',
      config,
      addItem,
      onDebugMessage,
      messageId: 8,
      signal: new AbortController().signal,
      confirmSkillActivations: vi.fn().mockResolvedValue({
        approved: false,
        cancelled: true,
        cancelReason: 'User cancelled.',
      }),
    });
    expect(cancelRes.processedQuery).toBeNull();
    expect(cancelRes.cancelled).toBe(true);
    expect(recordSkillActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        skillName: 'docs-writer',
        source: 'user-attachment',
        status: 'cancelled',
      }),
    );
    expect(workspaceContext.getDirectories()).toEqual(initialDirs);

    // Policy DENY rejects without prompting
    const denyEngine = new PolicyEngine({
      rules: [
        {
          toolName: ACTIVATE_SKILL_TOOL_NAME,
          decision: PolicyDecision.DENY,
          priority: 100,
        },
      ],
      approvalMode: ApprovalMode.DEFAULT,
    });
    const denyConfirm = vi.fn();
    const denyRes = await handleAtCommand({
      query: '@code-reviewer Check',
      config: createConfig({ policyEngine: denyEngine }),
      addItem,
      onDebugMessage,
      messageId: 9,
      signal: new AbortController().signal,
      confirmSkillActivations: denyConfirm,
    });
    expect(denyRes.processedQuery).toBeNull();
    expect(denyRes.error).toBeDefined();
    expect(denyConfirm).not.toHaveBeenCalled();

    // skillsSupport disabled still allows ordinary file lookup without classifying skills
    const supportOffRes = await handleAtCommand({
      query: '@src/auth.ts check auth',
      config: createConfig({ skillsSupport: false }),
      addItem,
      onDebugMessage,
      messageId: 10,
      signal: new AbortController().signal,
    });
    expect(supportOffRes.error).toBeUndefined();
    expect(
      (supportOffRes.processedQuery as unknown[]).map(partToText).join('\n'),
    ).toContain('export const authOk = true;');
  });

  it('orders skill context, skills, agents, user task, then MCP/file contents while keeping UI display intact', async () => {
    const config = createConfig();
    const confirmSkillActivations = vi
      .fn()
      .mockImplementation(async (items) => ({
        approved: true as const,
        decisions: items.map((item: { skill: { name: string } }) => ({
          skillName: item.skill.name,
          outcome: ToolConfirmationOutcome.ProceedOnce,
        })),
      }));

    const res = await handleAtCommand({
      query:
        '@code-reviewer @docs-writer @security-agent @src/auth.ts @server:resource://logs Audit all.',
      config,
      addItem,
      onDebugMessage,
      messageId: 11,
      signal: new AbortController().signal,
      confirmSkillActivations,
    });

    expect(res.error).toBeUndefined();
    expect(Array.isArray(res.processedQuery)).toBe(true);
    const parts = (res.processedQuery as unknown[]).map(partToText);
    const joined = parts.join('\n');

    const skillNoteIdx = joined.indexOf(
      'explicitly attached the following skill(s)',
    );
    const skill1Idx = joined.indexOf('<activated_skill name="code-reviewer">');
    const skill2Idx = joined.indexOf('<activated_skill name="docs-writer">');
    const agentNoteIdx = joined.indexOf(
      'explicitly selected the following agent(s)',
    );
    const userTaskIdx = joined.indexOf('Audit all.');
    const mcpIdx = joined.indexOf('LOG LINE 1');
    const fileIdx = joined.indexOf('export const authOk = true;');

    expect(skillNoteIdx).toBeGreaterThan(-1);
    expect(skill1Idx).toBeGreaterThan(skillNoteIdx);
    expect(skill2Idx).toBeGreaterThan(skill1Idx);
    expect(agentNoteIdx).toBeGreaterThan(skill2Idx);
    expect(userTaskIdx).toBeGreaterThan(agentNoteIdx);
    expect(mcpIdx).toBeGreaterThan(userTaskIdx);
    expect(fileIdx).toBeGreaterThan(userTaskIdx);
    // Original query task appears once, not duplicated
    expect(joined.match(/Audit all\./g)).toHaveLength(1);
  });

  it('rolls back bundled-resource skill directories on downstream @ failure and retains them on success', async () => {
    // Give docs-writer a bundled resource file so directory access is required
    await fs.mkdir(path.join(userSkillsDir, 'docs-writer', 'references'), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(userSkillsDir, 'docs-writer', 'references', 'style.md'),
      '# Style Guide',
    );

    const config = createConfig();
    const confirmSkillActivations = vi
      .fn()
      .mockImplementation(async (items) => ({
        approved: true as const,
        decisions: items.map((item: { skill: { name: string } }) => ({
          skillName: item.skill.name,
          outcome: ToolConfirmationOutcome.ProceedOnce,
        })),
      }));
    const initialDirs = [...workspaceContext.getDirectories()];

    // Registered MCP resource failure downstream AFTER skill preparation -> rolls back dir
    vi.spyOn(config, 'getMcpClientManager').mockReturnValue({
      findResourceByUri: (uri: string) =>
        uri === 'server:resource://logs'
          ? { serverName: 'server', uri: 'resource://logs', name: 'logs' }
          : undefined,
      getClient: () => ({
        readResource: vi.fn().mockRejectedValue(new Error('MCP failure')),
      }),
    } as unknown as ReturnType<Config['getMcpClientManager']>);

    const mcpFailRes = await handleAtCommand({
      query: '@docs-writer @server:resource://logs Check docs.',
      config,
      addItem,
      onDebugMessage,
      messageId: 12,
      signal: new AbortController().signal,
      confirmSkillActivations,
    });
    expect(mcpFailRes.error).toContain('MCP failure');
    expect(mcpFailRes.processedQuery).toBeNull();
    expect(workspaceContext.getDirectories()).toEqual(initialDirs);

    // Succeeding prompt retains directory permission for ongoing bundled-resource access
    const okRes = await handleAtCommand({
      query: '@docs-writer Check docs.',
      config,
      addItem,
      onDebugMessage,
      messageId: 13,
      signal: new AbortController().signal,
      confirmSkillActivations,
    });
    expect(okRes.error).toBeUndefined();
    expect(workspaceContext.getDirectories()).toContain(
      await fs.realpath(path.join(userSkillsDir, 'docs-writer')),
    );
  });

  it('enforces real Config folderTrust in handleAtCommand for .agents/skills and .m31a/skills', async () => {
    const realWorkspaceDir = await fs.realpath(workspaceDir);
    const agentProjectSkillsDir = path.join(
      realWorkspaceDir,
      '.agents',
      'skills',
    );
    await fs.mkdir(path.join(agentProjectSkillsDir, 'agent-ci'), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(agentProjectSkillsDir, 'agent-ci', 'SKILL.md'),
      '---\nname: agent-ci\ndescription: Agent dir CI\n---\nRun agent CI.',
    );

    const trustedFile = path.join(tempRoot, 'trustedFolders.json');
    await fs.writeFile(trustedFile, '{}', 'utf8');
    resetTrustedFoldersForTesting();
    vi.stubEnv('M31A_TRUST_WORKSPACE', '');
    vi.stubEnv('M31A_RESTRICTED_MODE', '');
    vi.stubEnv('M31A_TRUSTED_FOLDERS_PATH', trustedFile);

    const realConfig = new Config({
      sessionId: 'cli-real-trust',
      targetDir: realWorkspaceDir,
      cwd: realWorkspaceDir,
      debugMode: false,
      model: 'test-model',
      folderTrust: true,
      skillsSupport: true,
      interactive: true,
    });
    realConfig.getSkillManager().addSkills([
      {
        name: 'code-reviewer',
        description: 'Reviews code',
        location: path.join(builtinSkillsDir, 'code-reviewer', 'SKILL.md'),
        body: 'Builtin instructions.',
        isBuiltin: true,
      },
      {
        name: 'agent-ci',
        description: 'Agent dir CI',
        location: path.join(agentProjectSkillsDir, 'agent-ci', 'SKILL.md'),
        body: 'Run agent CI.',
        isBuiltin: false,
      },
    ]);

    const blockedRes = await handleAtCommand({
      query: '@agent-ci Check CI',
      config: realConfig,
      addItem,
      onDebugMessage,
      messageId: 14,
      signal: new AbortController().signal,
    });
    expect(blockedRes.processedQuery).toBeNull();
    expect(blockedRes.error).toContain('agent-ci');

    // Built-in skill remains usable in the untrusted workspace
    const builtinRes = await handleAtCommand({
      query: '@code-reviewer Review code',
      config: realConfig,
      addItem,
      onDebugMessage,
      messageId: 15,
      signal: new AbortController().signal,
    });
    expect(builtinRes.error).toBeUndefined();
    expect(
      (builtinRes.processedQuery as unknown[]).map(partToText).join('\n'),
    ).toContain('<activated_skill name="code-reviewer">');

    // Once workspace is explicitly trusted via TRUST_FOLDER, .agents/skills becomes usable
    await fs.writeFile(
      trustedFile,
      JSON.stringify({ [realWorkspaceDir]: TrustLevel.TRUST_FOLDER }),
      'utf8',
    );
    resetTrustedFoldersForTesting();
    const trustedRes = await handleAtCommand({
      query: '@agent-ci Check CI',
      config: realConfig,
      addItem,
      onDebugMessage,
      messageId: 16,
      signal: new AbortController().signal,
      confirmSkillActivations: vi.fn().mockResolvedValue({
        approved: true,
        decisions: [
          {
            skillName: 'agent-ci',
            outcome: ToolConfirmationOutcome.ProceedOnce,
          },
        ],
      }),
    });
    expect(trustedRes.error).toBeUndefined();
    expect(
      (trustedRes.processedQuery as unknown[]).map(partToText).join('\n'),
    ).toContain('<activated_skill name="agent-ci">');
  });

  it('Test A: wraps user request separately after a >4000 char external skill so intent classifies as implementation', async () => {
    const longSkillBody = 'EXTERNAL_METHODOLOGY_GUIDANCE '.repeat(250); // > 7,500 chars
    expect(longSkillBody.length).toBeGreaterThan(4000);

    const longSkillDir = path.join(userSkillsDir, 'long-external');
    await fs.mkdir(longSkillDir, { recursive: true });
    await fs.writeFile(
      path.join(longSkillDir, 'SKILL.md'),
      `---\nname: long-external\ndescription: Long external methodology\n---\n${longSkillBody}`,
    );
    skillManager.addSkills([
      {
        name: 'long-external',
        description: 'Long external methodology',
        location: path.join(longSkillDir, 'SKILL.md'),
        body: longSkillBody,
        isBuiltin: false,
      },
    ]);

    const directive =
      'We have not updated the information and logo according to https://github.com/eshanized/M31A, you update the information and logo on the website.';
    const res = await handleAtCommand({
      query: `@long-external ${directive}`,
      config: createConfig(),
      addItem,
      onDebugMessage,
      messageId: 17,
      signal: new AbortController().signal,
      confirmSkillActivations: vi.fn().mockResolvedValue({
        approved: true,
        decisions: [
          {
            skillName: 'long-external',
            outcome: ToolConfirmationOutcome.ProceedOnce,
          },
        ],
      }),
    });

    expect(res.error).toBeUndefined();
    expect(Array.isArray(res.processedQuery)).toBe(true);
    const parts = res.processedQuery as Array<{ text?: string }>;
    const joined = parts.map(partToText).join('\n');

    // Full skill instructions remain present in model context.
    expect(joined).toContain('EXTERNAL_METHODOLOGY_GUIDANCE');
    expect(joined).toContain('<activated_skill name="long-external">');
    // Original user directive is explicitly wrapped and extractable.
    expect(joined).toContain('<user_request>');
    const extracted = extractUserIntentText(parts);
    expect(extracted).toBe(`@long-external ${directive}`);
    expect(classifyTaskIntent(extracted!)).toBe('implementation');
  });
});
