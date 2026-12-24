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
  WRITE_FILE_TOOL_NAME,
} from '../tools/tool-names.js';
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

  function buildContext(options: {
    interactive: boolean;
    approvalMode: ApprovalMode;
  }): { config: Config; context: AgentLoopContext } {
    policyEngine = new PolicyEngine({
      rules: [
        { toolName: EDIT_TOOL_NAME, decision: PolicyDecision.ALLOW },
        { toolName: WRITE_FILE_TOOL_NAME, decision: PolicyDecision.ALLOW },
        { toolName: APPLY_PATCH_TOOL_NAME, decision: PolicyDecision.ALLOW },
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
    toolRegistry.registerTool(editTool);
    toolRegistry.registerTool(writeTool);
    toolRegistry.registerTool(patchTool);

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
});
