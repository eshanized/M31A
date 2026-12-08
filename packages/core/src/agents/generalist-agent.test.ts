import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GeneralistAgent } from './generalist-agent.js';
import { EngineeringResearcherAgent } from './engineering-agents.js';
import { makeFakeConfig } from '../test-utils/config.js';
import { ApprovalMode } from '../policy/types.js';
import type { ToolRegistry } from '../tools/tool-registry.js';
import type { AgentRegistry } from './registry.js';
import { WEB_FETCH_TOOL_NAME } from '../tools/tool-names.js';

describe('GeneralistAgent', () => {
  beforeEach(() => {
    vi.stubEnv('M31A_SYSTEM_MD', '');
    vi.stubEnv('M31A_WRITE_SYSTEM_MD', '');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('should create a valid generalist agent definition', () => {
    const config = makeFakeConfig();
    const mockToolRegistry = {
      getAllToolNames: () => ['tool1', 'tool2', 'agent-tool'],
    } as unknown as ToolRegistry;
    vi.spyOn(config, 'getToolRegistry').mockReturnValue(mockToolRegistry);
    Object.defineProperty(config, 'toolRegistry', {
      get: () => mockToolRegistry,
    });
    Object.defineProperty(config, 'config', {
      get() {
        return this;
      },
    });

    vi.spyOn(config, 'getAgentRegistry').mockReturnValue({
      getDirectoryContext: () => 'mock directory context',
      getAllAgentNames: () => ['agent-tool'],
      getAllDefinitions: () => [],
      getDefinition: () => undefined,
    } as unknown as AgentRegistry);

    const agent = GeneralistAgent(config);

    expect(agent.name).toBe('generalist');
    expect(agent.kind).toBe('local');
    expect(agent.modelConfig.model).toBe('inherit');
    expect(agent.toolConfig?.tools).toBeDefined();
    expect(agent.toolConfig?.tools).toContain('agent-tool');
    expect(agent.toolConfig?.tools).toContain('tool1');
    expect(agent.promptConfig.systemPrompt).toContain('CLI agent');
    // Ensure it's non-interactive
    expect(agent.promptConfig.systemPrompt).toContain('non-interactive');
  });

  it('should adjust its description dynamically based on the approval mode', () => {
    const config = makeFakeConfig();
    const mockToolRegistry = {
      getAllToolNames: () => ['tool1'],
    } as unknown as ToolRegistry;
    Object.defineProperty(config, 'toolRegistry', {
      get: () => mockToolRegistry,
    });
    Object.defineProperty(config, 'config', {
      get() {
        return this;
      },
    });

    const agent = GeneralistAgent(config);

    // Default description
    vi.spyOn(config, 'getApprovalMode').mockReturnValue(ApprovalMode.DEFAULT);
    expect(agent.description).toContain('batch refactoring/error fixing');
    expect(agent.description).not.toContain(
      'large-scale investigation and batch planning',
    );

    // Plan Mode description
    vi.spyOn(config, 'getApprovalMode').mockReturnValue(ApprovalMode.PLAN);
    expect(agent.description).not.toContain('batch refactoring/error fixing');
    expect(agent.description).toContain(
      'large-scale investigation and batch planning',
    );
  });

  it('inherits Web Retrieval guidelines and web_fetch only when web_fetch is enabled', () => {
    const config = makeFakeConfig();
    let registeredTools = ['read_file', WEB_FETCH_TOOL_NAME];
    const mockToolRegistry = {
      getAllToolNames: () => registeredTools,
      getAllTools: () => [],
    } as unknown as ToolRegistry;
    Object.defineProperty(config, 'toolRegistry', {
      get: () => mockToolRegistry,
    });
    Object.defineProperty(config, 'config', {
      get() {
        return this;
      },
    });
    vi.spyOn(config, 'getAgentRegistry').mockReturnValue({
      getAllDefinitions: () => [],
      getDefinition: () => undefined,
    } as unknown as AgentRegistry);

    const agentWithWebFetch = GeneralistAgent(config);
    expect(agentWithWebFetch.promptInheritance).toBe('full-primary');
    expect(agentWithWebFetch.toolConfig?.tools).toContain(WEB_FETCH_TOOL_NAME);
    expect(agentWithWebFetch.promptConfig.systemPrompt).toContain(
      '## Web Retrieval',
    );

    registeredTools = ['read_file'];
    const agentWithoutWebFetch = GeneralistAgent(config);
    expect(agentWithoutWebFetch.toolConfig?.tools).not.toContain(
      WEB_FETCH_TOOL_NAME,
    );
    expect(agentWithoutWebFetch.promptConfig.systemPrompt).not.toContain(
      '## Web Retrieval',
    );
  });

  it('keeps EngineeringResearcherAgent isolated from WebFetch tools and guidelines', () => {
    const config = makeFakeConfig();
    const researcher = EngineeringResearcherAgent(config);

    expect(researcher.promptInheritance).toBe('shared-core');
    expect(researcher.toolConfig?.tools).not.toContain(WEB_FETCH_TOOL_NAME);
    expect(researcher.promptConfig.systemPrompt).not.toContain(
      '## Web Retrieval',
    );
  });
});
