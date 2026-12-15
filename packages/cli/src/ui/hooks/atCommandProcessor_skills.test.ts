import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  ApprovalMode,
  GlobTool,
  MessageBus,
  PolicyDecision,
  PolicyEngine,
  ReadManyFilesTool,
  SkillManager,
  StandardFileSystemService,
  ToolConfirmationOutcome,
  ToolRegistry,
  WorkspaceContext,
  type Config,
  ACTIVATE_SKILL_TOOL_NAME,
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
});
