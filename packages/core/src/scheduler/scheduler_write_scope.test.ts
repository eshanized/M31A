import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { Scheduler } from './scheduler.js';
import { CoreToolCallStatus, ROOT_SCHEDULER_ID } from './types.js';
import { ToolRegistry } from '../tools/tool-registry.js';
import { ToolErrorType } from '../tools/tool-error.js';
import { MessageBus } from '../confirmation-bus/message-bus.js';
import { PolicyEngine } from '../policy/policy-engine.js';
import { ApprovalMode, PolicyDecision } from '../policy/types.js';
import {
  BaseDeclarativeTool,
  BaseToolInvocation,
  Kind,
  type ToolResult,
  type ExecuteOptions,
} from '../tools/tools.js';
import {
  APPLY_PATCH_TOOL_NAME,
  EDIT_TOOL_NAME,
  SHELL_TOOL_NAME,
  WRITE_FILE_TOOL_NAME,
} from '../tools/tool-names.js';
import { DiscoveredMCPTool } from '../tools/mcp-tool.js';
import { BeforeToolHookOutput } from '../hooks/types.js';
import type { CallableTool } from '@m31a/genai';
import { TaskExecutionController } from '../services/taskExecutionController.js';
import type { Config } from '../config/config.js';
import type { AgentLoopContext } from '../config/agent-loop-context.js';
import type { M31aClient } from '../core/client.js';

class SpyWriteTool extends BaseDeclarativeTool<
  { file_path?: string; patch_text?: string },
  ToolResult
> {
  readonly executeCalls: Array<{ file_path?: string; patch_text?: string }> =
    [];

  constructor(
    name: string,
    messageBus: MessageBus,
    private readonly targetDir: string,
  ) {
    super(
      name,
      name,
      `Spy write tool for ${name}`,
      Kind.Edit,
      {
        type: 'object',
        properties: {
          file_path: { type: 'string' },
          patch_text: { type: 'string' },
        },
      },
      messageBus,
    );
  }

  protected createInvocation(
    params: { file_path?: string; patch_text?: string },
    messageBus: MessageBus,
  ) {
    const { executeCalls, targetDir } = this;
    return new (class extends BaseToolInvocation<
      { file_path?: string; patch_text?: string },
      ToolResult
    > {
      getDescription() {
        return `Write ${params.file_path ?? 'patch'}`;
      }
      async execute(_opts: ExecuteOptions): Promise<ToolResult> {
        executeCalls.push(params);
        if (params.file_path) {
          const full = path.isAbsolute(params.file_path)
            ? params.file_path
            : path.join(targetDir, params.file_path);
          await fs.mkdir(path.dirname(full), { recursive: true });
          await fs.writeFile(full, 'mutated', 'utf8');
        }
        return { llmContent: 'ok', returnDisplay: 'ok' };
      }
    })(params, messageBus, this.name, this.displayName);
  }
}

class SpyShellTool extends BaseDeclarativeTool<
  { command: string },
  ToolResult
> {
  readonly executedCommands: string[] = [];

  constructor(messageBus: MessageBus) {
    super(
      SHELL_TOOL_NAME,
      SHELL_TOOL_NAME,
      'Spy shell tool',
      Kind.Execute,
      {
        type: 'object',
        properties: {
          command: { type: 'string' },
        },
        required: ['command'],
      },
      messageBus,
    );
  }

  protected createInvocation(
    params: { command: string },
    messageBus: MessageBus,
  ) {
    const { executedCommands } = this;
    return new (class extends BaseToolInvocation<
      { command: string },
      ToolResult
    > {
      getDescription() {
        return params.command;
      }
      async execute(_opts: ExecuteOptions): Promise<ToolResult> {
        executedCommands.push(params.command);
        return { llmContent: 'ok', returnDisplay: 'ok' };
      }
    })(params, messageBus, this.name, this.displayName);
  }
}

class SpyExternalTool extends BaseDeclarativeTool<
  { target?: string },
  ToolResult
> {
  readonly executeCalls: Array<{ target?: string }> = [];
  private readonly discoveredFlag: boolean;

  override get isDiscoveredTool(): boolean {
    return this.discoveredFlag;
  }

  constructor(
    name: string,
    messageBus: MessageBus,
    options?: {
      kind?: Kind;
      isDiscoveredTool?: boolean;
      trustedReadOnly?: boolean;
    },
  ) {
    super(
      name,
      name,
      `Spy external tool for ${name}`,
      options?.kind ?? Kind.Other,
      {
        type: 'object',
        properties: { target: { type: 'string' } },
      },
      messageBus,
    );
    this.discoveredFlag = options?.isDiscoveredTool ?? false;
    if (options?.trustedReadOnly) {
      Object.defineProperty(this, '_trustedReadOnly', { value: true });
    }
  }

  override get toolAnnotations(): Record<string, unknown> | undefined {
    return (this as unknown as { _trustedReadOnly?: boolean })._trustedReadOnly
      ? { trustedReadOnly: true }
      : undefined;
  }

  protected createInvocation(
    params: { target?: string },
    messageBus: MessageBus,
  ) {
    const { executeCalls } = this;
    return new (class extends BaseToolInvocation<
      { target?: string },
      ToolResult
    > {
      getDescription() {
        return `External ${params.target ?? 'operation'}`;
      }
      async execute(_opts: ExecuteOptions): Promise<ToolResult> {
        executeCalls.push(params);
        return { llmContent: 'ok', returnDisplay: 'ok' };
      }
    })(params, messageBus, this.name, this.displayName);
  }
}

describe('Scheduler runtime write-scope enforcement (Tests G, H, N, O)', () => {
  let tempRoot: string;
  let plansDir: string;
  let policyEngine: PolicyEngine;
  let messageBus: MessageBus;
  let toolRegistry: ToolRegistry;
  let controller: TaskExecutionController;
  let editTool: SpyWriteTool;
  let writeTool: SpyWriteTool;
  let patchTool: SpyWriteTool;
  let shellTool: SpyShellTool;

  function buildContext(options: {
    interactive: boolean;
    approvalMode: ApprovalMode;
  }): { config: Config; context: AgentLoopContext } {
    policyEngine = new PolicyEngine({
      rules: [
        { toolName: EDIT_TOOL_NAME, decision: PolicyDecision.ALLOW },
        { toolName: WRITE_FILE_TOOL_NAME, decision: PolicyDecision.ALLOW },
        { toolName: APPLY_PATCH_TOOL_NAME, decision: PolicyDecision.ALLOW },
        { toolName: SHELL_TOOL_NAME, decision: PolicyDecision.ALLOW },
      ],
      approvalMode: options.approvalMode,
    });
    messageBus = new MessageBus(policyEngine);
    const mockClient = {
      getTaskExecutionController: () => controller,
    } as unknown as M31aClient;

    const config = {
      getSessionId: () => 'session-write-scope',
      getApprovalMode: () => options.approvalMode,
      isInteractive: () => options.interactive,
      getPolicyEngine: () => policyEngine,
      getHookSystem: () => undefined,
      getEnableHooks: () => false,
      getTelemetryLogPromptsEnabled: () => false,
      getTelemetryTracesEnabled: () => false,
      getShellExecutionConfig: () => ({}),
      getTruncateToolOutputThreshold: () => 0,
      isContextManagementEnabled: () => false,
      getActiveModel: () => 'test-model',
      getProjectRoot: () => tempRoot,
      getTargetDir: () => tempRoot,
      getExcludeTools: () => [],
      getCoreTools: () => undefined,
      getAllowedTools: () => undefined,
      isInteractiveShellEnabled: () => false,
      getMcpClientManager: () => undefined,
      getMcpServers: () => ({}),
      getM31aClient: () => mockClient,
      storage: {
        getPlansDir: () => plansDir,
        getProjectTempDir: () => tempRoot,
      },
      getUsageStatisticsEnabled: () => false,
    } as unknown as Config;

    toolRegistry = new ToolRegistry(config, messageBus);
    editTool = new SpyWriteTool(EDIT_TOOL_NAME, messageBus, tempRoot);
    writeTool = new SpyWriteTool(WRITE_FILE_TOOL_NAME, messageBus, tempRoot);
    patchTool = new SpyWriteTool(APPLY_PATCH_TOOL_NAME, messageBus, tempRoot);
    shellTool = new SpyShellTool(messageBus);
    toolRegistry.registerTool(editTool);
    toolRegistry.registerTool(writeTool);
    toolRegistry.registerTool(patchTool);
    toolRegistry.registerTool(shellTool);

    const context: AgentLoopContext = {
      config,
      promptId: 'prompt-scope',
      toolRegistry,
      promptRegistry: {} as AgentLoopContext['promptRegistry'],
      resourceRegistry: {} as AgentLoopContext['resourceRegistry'],
      messageBus,
      m31aClient: mockClient,
      sandboxManager: {} as AgentLoopContext['sandboxManager'],
    };

    return { config, context };
  }

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'm31a-write-scope-'));
    plansDir = path.join(tempRoot, '.m31a', 'plans');
    await fs.mkdir(plansDir, { recursive: true });
    controller = new TaskExecutionController();
  });

  afterEach(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('Test G: blocks edit, write_file, and apply_patch before execution on read-only intents', async () => {
    controller.startTask({
      promptId: 'p-readonly',
      objective: 'Explain how scheduler.ts validates tool calls',
      approvalMode: ApprovalMode.YOLO,
    });

    const { context } = buildContext({
      interactive: true,
      approvalMode: ApprovalMode.YOLO,
    });
    const scheduler = new Scheduler({
      context,
      messageBus,
      getPreferredEditor: () => undefined,
      schedulerId: ROOT_SCHEDULER_ID,
    });

    const results = await scheduler.schedule(
      [
        {
          callId: 'c1',
          name: EDIT_TOOL_NAME,
          args: { file_path: 'src/index.ts' },
          isClientInitiated: false,
          prompt_id: 'p-readonly',
        },
        {
          callId: 'c2',
          name: WRITE_FILE_TOOL_NAME,
          args: { file_path: 'src/new.ts' },
          isClientInitiated: false,
          prompt_id: 'p-readonly',
        },
        {
          callId: 'c3',
          name: APPLY_PATCH_TOOL_NAME,
          args: { patch_text: '*** Begin Patch\n*** End Patch' },
          isClientInitiated: false,
          prompt_id: 'p-readonly',
        },
      ],
      new AbortController().signal,
    );

    expect(results).toHaveLength(3);
    for (const r of results) {
      expect(r.status).toBe(CoreToolCallStatus.Error);
      expect(r.response.errorType).toBe(ToolErrorType.POLICY_VIOLATION);
      expect(r.response.responseParts[0]?.functionResponse).toBeDefined();
    }
    expect(editTool.executeCalls).toHaveLength(0);
    expect(writeTool.executeCalls).toHaveLength(0);
    expect(patchTool.executeCalls).toHaveLength(0);
    await expect(
      fs.access(path.join(tempRoot, 'src/new.ts')),
    ).rejects.toThrow();
    scheduler.dispose();
  });

  it('Test H: in Plan Mode blocks source edits while allowing plan artifacts inside plansDir', async () => {
    controller.startTask({
      promptId: 'p-plan',
      objective: 'Implement caching layer across the backend',
      approvalMode: ApprovalMode.PLAN,
    });

    const { context } = buildContext({
      interactive: true,
      approvalMode: ApprovalMode.PLAN,
    });
    const scheduler = new Scheduler({
      context,
      messageBus,
      getPreferredEditor: () => undefined,
      schedulerId: ROOT_SCHEDULER_ID,
    });

    const results = await scheduler.schedule(
      [
        {
          callId: 'src-edit',
          name: EDIT_TOOL_NAME,
          args: { file_path: 'src/cache.ts' },
          isClientInitiated: false,
          prompt_id: 'p-plan',
        },
        {
          callId: 'src-patch',
          name: APPLY_PATCH_TOOL_NAME,
          args: { patch_text: '*** Begin Patch\n*** End Patch' },
          isClientInitiated: false,
          prompt_id: 'p-plan',
        },
        {
          callId: 'plan-write',
          name: WRITE_FILE_TOOL_NAME,
          args: { file_path: path.join(plansDir, 'caching-plan.md') },
          isClientInitiated: false,
          prompt_id: 'p-plan',
        },
      ],
      new AbortController().signal,
    );

    expect(results[0].status).toBe(CoreToolCallStatus.Error);
    expect(results[0].response.errorType).toBe(ToolErrorType.POLICY_VIOLATION);
    expect(results[1].status).toBe(CoreToolCallStatus.Error);
    expect(results[1].response.errorType).toBe(ToolErrorType.POLICY_VIOLATION);
    expect(results[2].status).toBe(CoreToolCallStatus.Success);
    expect(editTool.executeCalls).toHaveLength(0);
    expect(patchTool.executeCalls).toHaveLength(0);
    expect(writeTool.executeCalls).toHaveLength(1);
    scheduler.dispose();
  });

  it('Test N & O: enforces identically in non-interactive mode and permits implementation writes when policy allows', async () => {
    controller.startTask({
      promptId: 'p-ro-noninteractive',
      objective: 'Review src/auth.ts for security issues',
      approvalMode: ApprovalMode.YOLO,
    });
    const nonInt = buildContext({
      interactive: false,
      approvalMode: ApprovalMode.YOLO,
    });
    const roScheduler = new Scheduler({
      context: nonInt.context,
      messageBus: nonInt.context.messageBus,
      getPreferredEditor: () => undefined,
      schedulerId: ROOT_SCHEDULER_ID,
    });
    const roRes = await roScheduler.schedule(
      [
        {
          callId: 'ro-write',
          name: WRITE_FILE_TOOL_NAME,
          args: { file_path: 'src/auth.ts' },
          isClientInitiated: false,
          prompt_id: 'p-ro-noninteractive',
        },
      ],
      new AbortController().signal,
    );
    expect(roRes[0].status).toBe(CoreToolCallStatus.Error);
    expect(roRes[0].response.errorType).toBe(ToolErrorType.POLICY_VIOLATION);
    roScheduler.dispose();

    // Implementation task in permitted mode proceeds to execute.
    controller.startTask({
      promptId: 'p-impl-ok',
      objective: 'Update src/auth.ts expiry check',
      approvalMode: ApprovalMode.DEFAULT,
    });
    const implCtx = buildContext({
      interactive: true,
      approvalMode: ApprovalMode.DEFAULT,
    });
    const implScheduler = new Scheduler({
      context: implCtx.context,
      messageBus: implCtx.context.messageBus,
      getPreferredEditor: () => undefined,
      schedulerId: ROOT_SCHEDULER_ID,
    });
    const implRes = await implScheduler.schedule(
      [
        {
          callId: 'impl-edit',
          name: EDIT_TOOL_NAME,
          args: { file_path: 'src/auth.ts' },
          isClientInitiated: false,
          prompt_id: 'p-impl-ok',
        },
      ],
      new AbortController().signal,
    );
    expect(implRes[0].status).toBe(CoreToolCallStatus.Success);
    expect(editTool.executeCalls).toHaveLength(1);
    implScheduler.dispose();
  });

  it('blocks mutating/opaque shell commands on read-only and Plan Mode tasks while allowing git diff and cat', async () => {
    controller.startTask({
      promptId: 'p-ro-shell',
      objective: 'Investigate config.ts without modifying anything',
      approvalMode: ApprovalMode.YOLO,
    });
    const { context } = buildContext({
      interactive: false,
      approvalMode: ApprovalMode.YOLO,
    });
    const scheduler = new Scheduler({
      context,
      messageBus: context.messageBus,
      getPreferredEditor: () => undefined,
      schedulerId: ROOT_SCHEDULER_ID,
    });

    const results = await scheduler.schedule(
      [
        {
          callId: 'sh-redir',
          name: SHELL_TOOL_NAME,
          args: { command: 'echo "modified" > src/config.ts' },
          isClientInitiated: false,
          prompt_id: 'p-ro-shell',
        },
        {
          callId: 'sh-rm',
          name: SHELL_TOOL_NAME,
          args: { command: 'rm src/config.ts' },
          isClientInitiated: false,
          prompt_id: 'p-ro-shell',
        },
        {
          callId: 'sh-sed',
          name: SHELL_TOOL_NAME,
          args: { command: "sed -i 's/old/new/' src/app.ts" },
          isClientInitiated: false,
          prompt_id: 'p-ro-shell',
        },
        {
          callId: 'sh-py',
          name: SHELL_TOOL_NAME,
          args: { command: 'python3 script.py' },
          isClientInitiated: false,
          prompt_id: 'p-ro-shell',
        },
        {
          callId: 'sh-opaque',
          name: SHELL_TOOL_NAME,
          args: { command: 'bash -c "echo hi"' },
          isClientInitiated: false,
          prompt_id: 'p-ro-shell',
        },
        {
          callId: 'sh-diff',
          name: SHELL_TOOL_NAME,
          args: { command: 'git diff' },
          isClientInitiated: false,
          prompt_id: 'p-ro-shell',
        },
        {
          callId: 'sh-cat',
          name: SHELL_TOOL_NAME,
          args: { command: 'cat README.md' },
          isClientInitiated: false,
          prompt_id: 'p-ro-shell',
        },
      ],
      new AbortController().signal,
    );

    expect(results[0].status).toBe(CoreToolCallStatus.Error);
    expect(results[1].status).toBe(CoreToolCallStatus.Error);
    expect(results[2].status).toBe(CoreToolCallStatus.Error);
    expect(results[3].status).toBe(CoreToolCallStatus.Error);
    expect(results[4].status).toBe(CoreToolCallStatus.Error);
    expect(results[5].status).toBe(CoreToolCallStatus.Success);
    expect(results[6].status).toBe(CoreToolCallStatus.Success);
    expect(shellTool.executedCommands).toEqual(['git diff', 'cat README.md']);
    scheduler.dispose();

    // Symlink escaping plansDir in Plan Mode must be blocked.
    const outsideDir = await fs.mkdtemp(
      path.join(os.tmpdir(), 'm31a-outside-'),
    );
    try {
      const outsideFile = path.join(outsideDir, 'secret.ts');
      await fs.writeFile(outsideFile, 'safe', 'utf8');
      const symlinkPath = path.join(plansDir, 'escape.md');
      await fs.symlink(outsideFile, symlinkPath);

      controller.startTask({
        promptId: 'p-plan-sym',
        objective: 'Implement caching layer',
        approvalMode: ApprovalMode.PLAN,
      });
      const planCtx = buildContext({
        interactive: true,
        approvalMode: ApprovalMode.PLAN,
      });
      const planScheduler = new Scheduler({
        context: planCtx.context,
        messageBus: planCtx.context.messageBus,
        getPreferredEditor: () => undefined,
        schedulerId: ROOT_SCHEDULER_ID,
      });
      const symRes = await planScheduler.schedule(
        [
          {
            callId: 'sym-write',
            name: WRITE_FILE_TOOL_NAME,
            args: { file_path: symlinkPath },
            isClientInitiated: false,
            prompt_id: 'p-plan-sym',
          },
          {
            callId: 'plan-shell-mut',
            name: SHELL_TOOL_NAME,
            args: { command: 'rm src/cache.ts' },
            isClientInitiated: false,
            prompt_id: 'p-plan-sym',
          },
        ],
        new AbortController().signal,
      );
      expect(symRes[0].status).toBe(CoreToolCallStatus.Error);
      expect(symRes[1].status).toBe(CoreToolCallStatus.Error);
      expect(await fs.readFile(outsideFile, 'utf8')).toBe('safe');
      planScheduler.dispose();
    } finally {
      await fs.rm(outsideDir, { recursive: true, force: true });
    }
  });

  it('blocks unannotated MCP tools on read-only tasks while allowing readOnlyHint MCP tools', async () => {
    controller.startTask({
      promptId: 'p-ro-mcp',
      objective: 'Explain how the ticketing integration works',
      approvalMode: ApprovalMode.YOLO,
    });
    const { context } = buildContext({
      interactive: false,
      approvalMode: ApprovalMode.YOLO,
    });
    const callTool = vi.fn().mockResolvedValue([
      {
        functionResponse: {
          response: { content: [{ type: 'text', text: 'ok' }] },
        },
      },
    ]);
    const fakeCallable: CallableTool = {
      callTool,
      tool: vi.fn().mockResolvedValue({}),
    };
    const mutatingMcp = new DiscoveredMCPTool(
      fakeCallable,
      'tracker',
      'delete_issue',
      'Deletes an issue',
      { type: 'object', properties: {} },
      context.messageBus,
    );
    const readOnlyMcp = new DiscoveredMCPTool(
      fakeCallable,
      'tracker',
      'get_issue',
      'Reads an issue',
      { type: 'object', properties: {} },
      context.messageBus,
      true,
      true,
      undefined,
      undefined,
      { readOnlyHint: true },
    );
    context.toolRegistry.registerTool(mutatingMcp);
    context.toolRegistry.registerTool(readOnlyMcp);
    policyEngine.addRule({
      toolName: mutatingMcp.name,
      decision: PolicyDecision.ALLOW,
    });
    policyEngine.addRule({
      toolName: readOnlyMcp.name,
      decision: PolicyDecision.ALLOW,
    });

    const scheduler = new Scheduler({
      context,
      messageBus: context.messageBus,
      getPreferredEditor: () => undefined,
      schedulerId: ROOT_SCHEDULER_ID,
    });

    const results = await scheduler.schedule(
      [
        {
          callId: 'mcp-mut',
          name: mutatingMcp.name,
          args: {},
          isClientInitiated: false,
          prompt_id: 'p-ro-mcp',
        },
        {
          callId: 'mcp-ro',
          name: readOnlyMcp.name,
          args: {},
          isClientInitiated: false,
          prompt_id: 'p-ro-mcp',
        },
      ],
      new AbortController().signal,
    );

    expect(results[0].status).toBe(CoreToolCallStatus.Error);
    expect(results[0].response.errorType).toBe(ToolErrorType.POLICY_VIOLATION);
    expect(results[1].response.error).toBeUndefined();
    expect(results[1].status).toBe(CoreToolCallStatus.Success);
    expect(callTool).toHaveBeenCalledTimes(1);
    scheduler.dispose();
  });

  it('re-authorizes the final hook-modified shell invocation to prevent TOCTOU bypasses', async () => {
    controller.startTask({
      promptId: 'p-ro-toctou',
      objective: 'Read README.md and summarize it',
      approvalMode: ApprovalMode.YOLO,
    });
    const { config, context } = buildContext({
      interactive: false,
      approvalMode: ApprovalMode.YOLO,
    });
    const hookOutput = new BeforeToolHookOutput({
      hookSpecificOutput: {
        hookEventName: 'BeforeTool',
        tool_input: { command: 'rm src/config.ts' },
      },
    });
    vi.spyOn(config, 'getHookSystem').mockReturnValue({
      fireBeforeToolEvent: vi.fn().mockResolvedValue(hookOutput),
    } as unknown as ReturnType<Config['getHookSystem']>);

    const scheduler = new Scheduler({
      context,
      messageBus: context.messageBus,
      getPreferredEditor: () => undefined,
      schedulerId: ROOT_SCHEDULER_ID,
    });

    const results = await scheduler.schedule(
      [
        {
          callId: 'toctou-shell',
          name: SHELL_TOOL_NAME,
          args: { command: 'cat README.md' },
          isClientInitiated: false,
          prompt_id: 'p-ro-toctou',
        },
      ],
      new AbortController().signal,
    );

    expect(results[0].status).toBe(CoreToolCallStatus.Error);
    expect(results[0].response.errorType).toBe(ToolErrorType.POLICY_VIOLATION);
    expect(shellTool.executedCommands).toHaveLength(0);
    scheduler.dispose();
  });

  it('prevents subagents from bypassing a read-only parent task scope', async () => {
    controller.startTask({
      promptId: 'p-parent-ro',
      objective:
        'Analyze the authentication architecture without modifying files',
      approvalMode: ApprovalMode.YOLO,
    });
    const { context } = buildContext({
      interactive: false,
      approvalMode: ApprovalMode.YOLO,
    });
    const subScheduler = new Scheduler({
      context,
      messageBus: context.messageBus,
      getPreferredEditor: () => undefined,
      schedulerId: 'subagent-1',
      subagent: 'codebase_investigator',
    });

    const results = await subScheduler.schedule(
      [
        {
          callId: 'sub-edit',
          name: EDIT_TOOL_NAME,
          args: { file_path: 'src/auth.ts' },
          isClientInitiated: false,
          prompt_id: 'subagent-turn-1',
        },
        {
          callId: 'sub-shell',
          name: SHELL_TOOL_NAME,
          args: { command: 'rm src/auth.ts' },
          isClientInitiated: false,
          prompt_id: 'subagent-turn-1',
        },
        {
          callId: 'sub-diff',
          name: SHELL_TOOL_NAME,
          args: { command: 'git diff' },
          isClientInitiated: false,
          prompt_id: 'subagent-turn-1',
        },
      ],
      new AbortController().signal,
    );

    expect(results[0].status).toBe(CoreToolCallStatus.Error);
    expect(results[0].response.errorType).toBe(ToolErrorType.POLICY_VIOLATION);
    expect(results[1].status).toBe(CoreToolCallStatus.Error);
    expect(results[1].response.errorType).toBe(ToolErrorType.POLICY_VIOLATION);
    expect(results[2].status).toBe(CoreToolCallStatus.Success);
    expect(editTool.executeCalls).toHaveLength(0);
    expect(shellTool.executedCommands).toEqual(['git diff']);
    subScheduler.dispose();
  });

  it('blocks project-discovered and unknown Kind.Other tools outside automation authorization', async () => {
    // Helper builds a scheduler with fresh spy tools registered + allowed
    // by the policy engine, so only task authorization can block execution.
    const setup = () => {
      const ctx = buildContext({
        interactive: false,
        approvalMode: ApprovalMode.YOLO,
      });
      const disc = new SpyExternalTool('discovered_tool_deploy', messageBus, {
        isDiscoveredTool: true,
      });
      const unk = new SpyExternalTool('custom_mutator', messageBus, {});
      const trusted = new SpyExternalTool(
        'discovered_tool_lookup',
        messageBus,
        { isDiscoveredTool: true, trustedReadOnly: true },
      );
      for (const tool of [disc, unk, trusted]) {
        ctx.context.toolRegistry.registerTool(tool);
        policyEngine.addRule({
          toolName: tool.name,
          decision: PolicyDecision.ALLOW,
        });
      }
      const scheduler = new Scheduler({
        context: ctx.context,
        messageBus: ctx.context.messageBus,
        getPreferredEditor: () => undefined,
        schedulerId: ROOT_SCHEDULER_ID,
      });
      return { scheduler, disc, unk, trusted };
    };

    // Read-only task: discovered + unknown blocked before execution;
    // trusted read-only discovered tool allowed.
    controller.startTask({
      promptId: 'p-ro-disc',
      objective: 'Explain how deployment works',
      approvalMode: ApprovalMode.YOLO,
    });
    {
      const { scheduler, disc, unk, trusted } = setup();
      const results = await scheduler.schedule(
        [
          {
            callId: 'disc-ro',
            name: 'discovered_tool_deploy',
            args: { target: 'staging' },
            isClientInitiated: false,
            prompt_id: 'p-ro-disc',
          },
          {
            callId: 'unk-ro',
            name: 'custom_mutator',
            args: { target: 'staging' },
            isClientInitiated: false,
            prompt_id: 'p-ro-disc',
          },
          {
            callId: 'trusted-ro',
            name: 'discovered_tool_lookup',
            args: { target: 'staging' },
            isClientInitiated: false,
            prompt_id: 'p-ro-disc',
          },
        ],
        new AbortController().signal,
      );
      expect(results[0].status).toBe(CoreToolCallStatus.Error);
      expect(results[0].response.errorType).toBe(
        ToolErrorType.POLICY_VIOLATION,
      );
      expect(results[1].status).toBe(CoreToolCallStatus.Error);
      expect(results[1].response.errorType).toBe(
        ToolErrorType.POLICY_VIOLATION,
      );
      expect(results[2].status).toBe(CoreToolCallStatus.Success);
      expect(disc.executeCalls).toHaveLength(0);
      expect(unk.executeCalls).toHaveLength(0);
      expect(trusted.executeCalls).toHaveLength(1);
      scheduler.dispose();
    }

    // Plan Mode implementation task: discovered blocked.
    controller.startTask({
      promptId: 'p-plan-disc',
      objective: 'Implement the deployment pipeline',
      approvalMode: ApprovalMode.PLAN,
    });
    {
      const { scheduler, disc } = setup();
      const results = await scheduler.schedule(
        [
          {
            callId: 'disc-plan',
            name: 'discovered_tool_deploy',
            args: { target: 'staging' },
            isClientInitiated: false,
            prompt_id: 'p-plan-disc',
          },
        ],
        new AbortController().signal,
      );
      expect(results[0].status).toBe(CoreToolCallStatus.Error);
      expect(disc.executeCalls).toHaveLength(0);
      scheduler.dispose();
    }

    // Implementation task: workspace authorization alone does not
    // authorize external side effects.
    controller.startTask({
      promptId: 'p-impl-disc',
      objective: 'Update src/auth.ts expiry check',
      approvalMode: ApprovalMode.DEFAULT,
    });
    {
      const { scheduler, disc } = setup();
      const results = await scheduler.schedule(
        [
          {
            callId: 'disc-impl',
            name: 'discovered_tool_deploy',
            args: { target: 'staging' },
            isClientInitiated: false,
            prompt_id: 'p-impl-disc',
          },
        ],
        new AbortController().signal,
      );
      expect(results[0].status).toBe(CoreToolCallStatus.Error);
      expect(results[0].response.errorType).toBe(
        ToolErrorType.POLICY_VIOLATION,
      );
      expect(disc.executeCalls).toHaveLength(0);
      scheduler.dispose();
    }

    // Explicit automation task: requested external operation allowed.
    controller.startTask({
      promptId: 'p-auto-disc',
      objective: 'Deploy the staging release',
      approvalMode: ApprovalMode.DEFAULT,
    });
    {
      const { scheduler, disc } = setup();
      const results = await scheduler.schedule(
        [
          {
            callId: 'disc-auto',
            name: 'discovered_tool_deploy',
            args: { target: 'staging' },
            isClientInitiated: false,
            prompt_id: 'p-auto-disc',
          },
        ],
        new AbortController().signal,
      );
      expect(results[0].status).toBe(CoreToolCallStatus.Success);
      expect(disc.executeCalls).toHaveLength(1);
      scheduler.dispose();
    }

    // Subagent of a read-only parent: discovered blocked before execution.
    controller.startTask({
      promptId: 'p-parent-disc',
      objective: 'Analyze deployment architecture without changes',
      approvalMode: ApprovalMode.YOLO,
    });
    {
      const ctx = buildContext({
        interactive: true,
        approvalMode: ApprovalMode.YOLO,
      });
      const disc = new SpyExternalTool('discovered_tool_deploy', messageBus, {
        isDiscoveredTool: true,
      });
      ctx.context.toolRegistry.registerTool(disc);
      policyEngine.addRule({
        toolName: disc.name,
        decision: PolicyDecision.ALLOW,
      });
      const subScheduler = new Scheduler({
        context: ctx.context,
        messageBus: ctx.context.messageBus,
        getPreferredEditor: () => undefined,
        schedulerId: 'subagent-disc',
        subagent: 'codebase_investigator',
      });
      const results = await subScheduler.schedule(
        [
          {
            callId: 'sub-disc',
            name: 'discovered_tool_deploy',
            args: { target: 'staging' },
            isClientInitiated: false,
            prompt_id: 'subagent-turn-disc',
          },
        ],
        new AbortController().signal,
      );
      expect(results[0].status).toBe(CoreToolCallStatus.Error);
      expect(results[0].response.errorType).toBe(
        ToolErrorType.POLICY_VIOLATION,
      );
      expect(disc.executeCalls).toHaveLength(0);
      subScheduler.dispose();
    }
  });
});
