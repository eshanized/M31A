import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, useState } from 'react';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { renderHook } from '../../test-utils/render.js';
import { waitFor } from '../../test-utils/async.js';
import { useAtCompletion } from './useAtCompletion.js';
import { CommandKind } from '../commands/types.js';
import type { Suggestion } from '../components/SuggestionsDisplay.js';
import {
  Config,
  SkillManager,
  TrustLevel,
  WorkspaceContext,
  resetTrustedFoldersForTesting,
} from '@m31a/core';

function useTestAtCompletion(
  enabled: boolean,
  pattern: string,
  config: Config,
  cwd: string,
) {
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [isLoadingSuggestions, setIsLoadingSuggestions] = useState(false);

  useAtCompletion({
    enabled,
    pattern,
    config,
    cwd,
    setSuggestions,
    setIsLoadingSuggestions,
  });

  return { suggestions, isLoadingSuggestions };
}

describe('useAtCompletion skills', () => {
  let tempRoot: string;
  let workspaceDir: string;
  let projectSkillsDir: string;
  let userSkillsDir: string;
  let builtinSkillsDir: string;

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'use-at-skills-'));
    workspaceDir = path.join(tempRoot, 'workspace');
    projectSkillsDir = path.join(workspaceDir, '.m31a', 'skills');
    userSkillsDir = path.join(tempRoot, 'user-skills');
    builtinSkillsDir = path.join(tempRoot, 'builtin-skills');
    await Promise.all([
      fs.mkdir(workspaceDir, { recursive: true }),
      fs.mkdir(projectSkillsDir, { recursive: true }),
      fs.mkdir(userSkillsDir, { recursive: true }),
      fs.mkdir(builtinSkillsDir, { recursive: true }),
    ]);
    await fs.writeFile(path.join(workspaceDir, 'README.md'), '# Test\n');
  });

  afterEach(async () => {
    resetTrustedFoldersForTesting();
    vi.unstubAllEnvs();
    await fs.rm(tempRoot, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  function createConfig(options?: {
    skillsSupport?: boolean;
    adminEnabled?: boolean;
    trustedFolder?: boolean;
    disabledSkills?: string[];
  }) {
    const skillManager = new SkillManager();
    skillManager.setAdminSettings(options?.adminEnabled ?? true);
    skillManager.addSkills([
      {
        name: 'code-reviewer',
        description: 'Reviews code for security and bugs',
        location: path.join(builtinSkillsDir, 'code-reviewer', 'SKILL.md'),
        body: 'Review body',
        isBuiltin: true,
      },
      {
        name: 'docs writer',
        description: 'Updates technical documentation',
        location: path.join(userSkillsDir, 'docs-writer', 'SKILL.md'),
        body: 'Docs body',
        isBuiltin: false,
      },
      {
        name: 'workspace-ci',
        description: 'Verifies CI pipeline',
        location: path.join(projectSkillsDir, 'workspace-ci', 'SKILL.md'),
        body: 'CI body',
        isBuiltin: false,
      },
    ]);
    if (options?.disabledSkills) {
      skillManager.setDisabledSkills(options.disabledSkills);
    }

    const workspaceContext = new WorkspaceContext(workspaceDir);

    return {
      getSessionId: () => 'test-session-id',
      getDebugMode: () => false,
      getTargetDir: () => workspaceDir,
      getFileService: () => undefined,
      getEnableRecursiveFileSearch: () => true,
      getFileFilteringEnableFuzzySearch: () => true,
      getFileFilteringRespectGitIgnore: () => false,
      getFileFilteringRespectM31aIgnore: () => false,
      getFileFilteringOptions: () => ({
        respectGitIgnore: false,
        respectM31aIgnore: false,
      }),
      getWorkspaceContext: () => workspaceContext,
      getMcpClientManager: () => undefined,
      getAgentRegistry: () => undefined,
      getResourceRegistry: () => undefined,
      getSkillManager: () => skillManager,
      isSkillsSupportEnabled: () => options?.skillsSupport ?? true,
      isTrustedFolder: () => options?.trustedFolder ?? true,
      storage: {
        getProjectSkillsDir: () => projectSkillsDir,
      },
    } as unknown as Config;
  }

  it('includes enabled skills in @ suggestions with fuzzy matching and space escaping', async () => {
    const config = createConfig();
    const { result, rerender } = await renderHook(
      ({ pattern }) => useTestAtCompletion(true, pattern, config, workspaceDir),
      { initialProps: { pattern: 'codrev' } },
    );

    await waitFor(() => {
      expect(
        result.current.suggestions.some(
          (s) =>
            s.commandKind === CommandKind.SKILL &&
            s.label === 'code-reviewer' &&
            s.value === 'code-reviewer',
        ),
      ).toBe(true);
    });

    act(() => {
      rerender({ pattern: 'docswrit' });
    });

    await waitFor(() => {
      expect(
        result.current.suggestions.some(
          (s) =>
            s.commandKind === CommandKind.SKILL &&
            s.label === 'docs writer' &&
            s.value === 'docs\\ writer',
        ),
      ).toBe(true);
    });
  });

  it('excludes disabled skills from @ suggestions', async () => {
    const disabledConfig = createConfig({ disabledSkills: ['docs writer'] });
    const { result } = await renderHook(() =>
      useTestAtCompletion(true, '', disabledConfig, workspaceDir),
    );

    await waitFor(() => {
      const skillNames = result.current.suggestions
        .filter((s) => s.commandKind === CommandKind.SKILL)
        .map((s) => s.label);
      expect(skillNames).toContain('code-reviewer');
      expect(skillNames).toContain('workspace-ci');
      expect(skillNames).not.toContain('docs writer');
    });
  });

  it('hides workspace skills when folder is untrusted while keeping built-in/user skills', async () => {
    const untrustedConfig = createConfig({ trustedFolder: false });
    const { result } = await renderHook(() =>
      useTestAtCompletion(true, '', untrustedConfig, workspaceDir),
    );

    await waitFor(() => {
      const skillNames = result.current.suggestions
        .filter((s) => s.commandKind === CommandKind.SKILL)
        .map((s) => s.label);
      expect(skillNames).toContain('code-reviewer');
      expect(skillNames).toContain('docs writer');
      expect(skillNames).not.toContain('workspace-ci');
    });
  });

  it('excludes all skills when admin is disabled', async () => {
    const adminOffConfig = createConfig({ adminEnabled: false });
    const { result } = await renderHook(() =>
      useTestAtCompletion(true, '', adminOffConfig, workspaceDir),
    );

    await waitFor(() => {
      expect(
        result.current.suggestions.some((s) => s.label === 'README.md'),
      ).toBe(true);
      expect(
        result.current.suggestions.filter(
          (s) => s.commandKind === CommandKind.SKILL,
        ),
      ).toHaveLength(0);
    });
  });

  it('excludes all skills when skillsSupport is disabled', async () => {
    const supportOffConfig = createConfig({ skillsSupport: false });
    const { result } = await renderHook(() =>
      useTestAtCompletion(true, '', supportOffConfig, workspaceDir),
    );

    await waitFor(() => {
      expect(
        result.current.suggestions.some((s) => s.label === 'README.md'),
      ).toBe(true);
      expect(
        result.current.suggestions.filter(
          (s) => s.commandKind === CommandKind.SKILL,
        ),
      ).toHaveLength(0);
    });
  });

  it('enforces real Config folderTrust when untrusted across .m31a/skills and .agents/skills', async () => {
    const realWorkspaceDir = await fs.realpath(workspaceDir);
    const agentProjectSkillsDir = path.join(
      realWorkspaceDir,
      '.agents',
      'skills',
    );
    await fs.mkdir(path.join(agentProjectSkillsDir, 'agent-ws-skill'), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(agentProjectSkillsDir, 'agent-ws-skill', 'SKILL.md'),
      '---\nname: agent-ws-skill\ndescription: Agents skill\n---\nBody',
    );

    const trustedFile = path.join(tempRoot, 'trustedFolders.json');
    await fs.writeFile(trustedFile, '{}', 'utf8');
    resetTrustedFoldersForTesting();
    vi.stubEnv('M31A_TRUST_WORKSPACE', '');
    vi.stubEnv('M31A_RESTRICTED_MODE', '');
    vi.stubEnv('M31A_TRUSTED_FOLDERS_PATH', trustedFile);

    const realConfig = new Config({
      sessionId: 'at-comp-real-untrusted',
      targetDir: realWorkspaceDir,
      cwd: realWorkspaceDir,
      debugMode: false,
      model: 'test-model',
      folderTrust: true,
      skillsSupport: true,
    });
    realConfig.getSkillManager().addSkills([
      {
        name: 'code-reviewer',
        description: 'Builtin reviewer',
        location: path.join(builtinSkillsDir, 'code-reviewer', 'SKILL.md'),
        body: 'Builtin',
        isBuiltin: true,
      },
      {
        name: 'docs writer',
        description: 'User docs skill',
        location: path.join(userSkillsDir, 'docs-writer', 'SKILL.md'),
        body: 'User',
        isBuiltin: false,
      },
      {
        name: 'workspace-ci',
        description: 'M31a ws skill',
        location: path.join(projectSkillsDir, 'workspace-ci', 'SKILL.md'),
        body: 'WS',
        isBuiltin: false,
      },
      {
        name: 'agent-ws-skill',
        description: 'Agents ws skill',
        location: path.join(
          agentProjectSkillsDir,
          'agent-ws-skill',
          'SKILL.md',
        ),
        body: 'Agents WS',
        isBuiltin: false,
      },
    ]);

    const { result } = await renderHook(() =>
      useTestAtCompletion(true, '', realConfig, realWorkspaceDir),
    );

    await waitFor(() => {
      const skillNames = result.current.suggestions
        .filter((s) => s.commandKind === CommandKind.SKILL)
        .map((s) => s.label);
      expect(skillNames).toContain('code-reviewer');
      expect(skillNames).toContain('docs writer');
      expect(skillNames).not.toContain('workspace-ci');
      expect(skillNames).not.toContain('agent-ws-skill');
    });
  });

  it('exposes .m31a/skills and .agents/skills in autocomplete when real Config workspace is trusted', async () => {
    const realWorkspaceDir = await fs.realpath(workspaceDir);
    const agentProjectSkillsDir = path.join(
      realWorkspaceDir,
      '.agents',
      'skills',
    );
    await fs.mkdir(path.join(agentProjectSkillsDir, 'agent-ws-skill'), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(agentProjectSkillsDir, 'agent-ws-skill', 'SKILL.md'),
      '---\nname: agent-ws-skill\ndescription: Agents skill\n---\nBody',
    );

    const trustedFile = path.join(tempRoot, 'trustedFolders.json');
    await fs.writeFile(
      trustedFile,
      JSON.stringify({ [realWorkspaceDir]: TrustLevel.TRUST_FOLDER }),
      'utf8',
    );
    resetTrustedFoldersForTesting();
    vi.stubEnv('M31A_TRUST_WORKSPACE', '');
    vi.stubEnv('M31A_RESTRICTED_MODE', '');
    vi.stubEnv('M31A_TRUSTED_FOLDERS_PATH', trustedFile);

    const realConfig = new Config({
      sessionId: 'at-comp-real-trusted',
      targetDir: realWorkspaceDir,
      cwd: realWorkspaceDir,
      debugMode: false,
      model: 'test-model',
      folderTrust: true,
      skillsSupport: true,
    });
    realConfig.getSkillManager().addSkills([
      {
        name: 'workspace-ci',
        description: 'M31a ws skill',
        location: path.join(projectSkillsDir, 'workspace-ci', 'SKILL.md'),
        body: 'WS',
        isBuiltin: false,
      },
      {
        name: 'agent-ws-skill',
        description: 'Agents ws skill',
        location: path.join(
          agentProjectSkillsDir,
          'agent-ws-skill',
          'SKILL.md',
        ),
        body: 'Agents WS',
        isBuiltin: false,
      },
    ]);

    const { result } = await renderHook(() =>
      useTestAtCompletion(true, '', realConfig, realWorkspaceDir),
    );

    await waitFor(() => {
      const skillNames = result.current.suggestions
        .filter((s) => s.commandKind === CommandKind.SKILL)
        .map((s) => s.label);
      expect(skillNames).toContain('workspace-ci');
      expect(skillNames).toContain('agent-ws-skill');
    });
  });
});
