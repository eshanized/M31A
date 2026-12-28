import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import {
  BaseDeclarativeTool,
  BaseToolInvocation,
  Kind,
  type ExecuteOptions,
  type ToolResult,
} from '../../tools/tools.js';
import type { MessageBus } from '../../confirmation-bus/message-bus.js';
import type { Config } from '../../config/config.js';
import {
  runWithScopedTargetDir,
  runWithScopedWorkspaceContext,
} from '../../config/scoped-config.js';
import {
  createWorktreeService,
  getProjectRootForWorktree,
  isM31aWorktree,
} from '../../services/worktreeService.js';
import { WorkspaceContext } from '../../utils/workspaceContext.js';
import { isRecord } from '../../utils/markdownUtils.js';
import { LocalAgentExecutor } from '../local-executor.js';
import {
  AgentTerminateMode,
  type AgentDefinition,
  type AgentInputs,
} from '../types.js';
import { TeamService } from './service.js';
import type {
  MissionLogKind,
  TeamEvent,
  TeamRunHandler,
  TeamState,
} from './types.js';
import { inspectSemanticTaskOwnership } from './semanticCoordination.js';

const MISSION_LOG_KINDS: readonly MissionLogKind[] = [
  'progress',
  'blocked',
  'done',
  'error',
  'info',
];

function asMissionLogKind(value: string | undefined): MissionLogKind {
  return MISSION_LOG_KINDS.find((kind) => kind === value) ?? 'info';
}

export function safeWorktreeName(teamId: string, agentId: string): string {
  const hash = createHash('sha256')
    .update(`${teamId}\0${agentId}`)
    .digest('hex')
    .slice(0, 8);
  const cleaned = `${teamId}-${agentId}`
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 51)
    .replace(/-+$/g, '');
  return `${cleaned || 'teammate'}-${hash}`;
}

function isStringCompatibleProperty(property: unknown): boolean {
  if (!isRecord(property)) return true;
  const propType = property['type'];
  return propType === undefined || propType === 'string';
}

/** Map task text into the required string fields of an agent's input schema. */
export function mapTeamAgentInputs(
  schema: unknown,
  message: string,
): AgentInputs {
  if (!isRecord(schema) || !isRecord(schema['properties'])) {
    return { prompt: message };
  }
  const properties = schema['properties'];
  const rawRequired = schema['required'];
  const required = Array.isArray(rawRequired)
    ? rawRequired.filter((key): key is string => typeof key === 'string')
    : [];

  if (required.length > 0) {
    const inputs: AgentInputs = {};
    for (const key of required) {
      if (!isStringCompatibleProperty(properties[key])) {
        throw new Error(
          `Cannot map a text-only teammate task to required non-string input "${key}".`,
        );
      }
      inputs[key] = message;
    }
    return inputs;
  }

  const fallbackKey = Object.keys(properties).find((key) =>
    isStringCompatibleProperty(properties[key]),
  );
  return fallbackKey ? { [fallbackKey]: message } : { prompt: message };
}

export const TEAM_TOOL_NAME = 'agent_team';
export const TEAM_TOOL_DISPLAY_NAME = 'Agent Team';

export interface TeamToolParams {
  action:
    | 'status'
    | 'spawn'
    | 'task_add'
    | 'task_claim'
    | 'task_block'
    | 'task_unblock'
    | 'task_complete'
    | 'message_send'
    | 'mailbox_read'
    | 'mission_log'
    | 'run_start'
    | 'run_await'
    | 'run_cancel'
    | 'runs_list'
    | 'save'
    | 'load';
  teamName?: string;
  agentId?: string;
  agentName?: string;
  description?: string;
  title?: string;
  taskDescription?: string;
  taskId?: string;
  runId?: string;
  reason?: string;
  priority?: number;
  dependsOn?: string[];
  ownedPaths?: string[];
  allowUnverifiedParallel?: boolean;
  summary?: string;
  to?: string;
  subject?: string;
  body?: string;
  kind?: string;
  nextAction?: string;
}

/** Gated tool exposing the durable team board to the agent itself. */
export class TeamTool extends BaseDeclarativeTool<TeamToolParams, ToolResult> {
  static readonly Name = TEAM_TOOL_NAME;

  private readonly services = new Map<string, TeamService>();

  /** Read-only snapshot for a team already registered in this tool instance. */
  getTeamState(teamName = 'default'): TeamState | undefined {
    return this.services.get(teamName)?.exportState();
  }

  /** Subscribe to live service events without mutating team state. */
  subscribeTeam(
    teamName: string,
    listener: (event: TeamEvent) => void,
  ): (() => void) | undefined {
    return this.services.get(teamName)?.subscribe(listener);
  }

  private readonly taskMutationQueues = new WeakMap<
    TeamService,
    Promise<void>
  >();

  constructor(
    private readonly config: Config,
    messageBus: MessageBus,
    private readonly customRunHandler?: TeamRunHandler,
  ) {
    super(
      TeamTool.Name,
      TEAM_TOOL_DISPLAY_NAME,
      [
        'Coordinate a durable team of specialized agents. Each teammate runs',
        'in its own Git worktree; tasks should declare ownedPaths so overlapping',
        'file ownership is rejected.',
        'Actions: status, spawn, task_add, task_claim, task_block,',
        'task_unblock, task_complete, message_send, mailbox_read, mission_log,',
        'run_start, run_await,',
        'run_cancel, runs_list, save, load.',
      ].join(' '),
      Kind.Agent,
      {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: [
              'status',
              'spawn',
              'task_add',
              'task_claim',
              'task_block',
              'task_unblock',
              'task_complete',
              'message_send',
              'mailbox_read',
              'mission_log',
              'run_start',
              'run_await',
              'run_cancel',
              'runs_list',
              'save',
              'load',
            ],
            description: 'The team operation to perform.',
          },
          teamName: {
            type: 'string',
            description: 'Team name for create/load.',
          },
          agentId: { type: 'string', description: 'Teammate id.' },
          agentName: {
            type: 'string',
            description: [
              'Registered local agent definition to execute this teammate',
              '(defaults to generalist).',
            ].join(' '),
          },
          description: {
            type: 'string',
            description: 'Teammate role description.',
          },
          title: { type: 'string', description: 'Task title.' },
          taskDescription: { type: 'string', description: 'Task details.' },
          taskId: { type: 'string', description: 'Task id.' },
          runId: {
            type: 'string',
            description: 'Run id for run_await or run_cancel.',
          },
          reason: {
            type: 'string',
            description:
              'Reason for blocking/unblocking a task or cancelling a run.',
          },
          priority: {
            type: 'number',
            description: 'Run priority (higher runs first).',
          },
          dependsOn: { type: 'array', items: { type: 'string' } },
          ownedPaths: {
            type: 'array',
            items: { type: 'string' },
            description: [
              'Workspace-relative files/directories exclusively owned by this task;',
              'overlapping active ownership is rejected.',
            ].join(' '),
          },
          allowUnverifiedParallel: {
            type: 'boolean',
            description:
              'Explicitly allow parallel assignment when static dependency analysis is unknown, incomplete, or truncated. Defaults to false.',
          },
          summary: { type: 'string', description: 'Completion summary.' },
          to: { type: 'string', description: 'Mailbox recipient.' },
          subject: { type: 'string', description: 'Message subject.' },
          body: {
            type: 'string',
            description: 'Message body or run instruction.',
          },
          kind: { type: 'string', description: 'Mission log entry kind.' },
          nextAction: { type: 'string', description: 'Next planned action.' },
        },
        required: ['action'],
      },
      messageBus,
    );
  }

  private createDefaultRunHandler(getTeam: () => TeamService): TeamRunHandler {
    return async (run, signal) => {
      const team = getTeam();
      const registry = this.config.getAgentRegistry?.();
      const member = team.getMember(run.agentId);
      const selectedAgentName = member?.agentName ?? 'generalist';
      const definition = registry?.getDefinition(selectedAgentName);
      if (!definition || definition.kind !== 'local') {
        throw new Error(
          `Teammate "${run.agentId}" requires a registered local agent definition; ` +
            `"${selectedAgentName}" is unavailable or remote.`,
        );
      }

      // A teammate reuses its own worktree across runs. Different teammates
      // never write into the main checkout or each other's working directory.
      const projectRoot = await getProjectRootForWorktree(
        this.config.getProjectRoot(),
      );
      let workspacePath = member?.workspacePath;
      let recreatedFromMissing = false;
      if (workspacePath) {
        const worktreesRoot = path.resolve(projectRoot, '.m31a', 'worktrees');
        const resolvedWorkspace = path.resolve(workspacePath);
        const relative = path.relative(worktreesRoot, resolvedWorkspace);
        if (
          !relative ||
          relative.startsWith('..') ||
          path.isAbsolute(relative)
        ) {
          throw new Error(
            `Refusing to run teammate "${run.agentId}" outside project worktrees: ` +
              workspacePath,
          );
        }
        const isExistingDir = await fs
          .stat(workspacePath)
          .then((stat) => stat.isDirectory())
          .catch(() => false);
        if (!isExistingDir) {
          workspacePath = undefined;
          recreatedFromMissing = true;
        } else if (!isM31aWorktree(workspacePath, projectRoot)) {
          throw new Error(
            `Refusing to run teammate "${run.agentId}" outside project worktrees: ${workspacePath}`,
          );
        }
      }
      if (!workspacePath) {
        const worktreeService = await createWorktreeService(
          this.config.getProjectRoot(),
        );
        const baseName = safeWorktreeName(
          team.getTeamId() ?? 'team',
          run.agentId,
        );
        const worktreeSuffix = createHash('sha256')
          .update(`${Date.now()}-${Math.random()}`)
          .digest('hex')
          .slice(0, 6);
        const worktreeName = recreatedFromMissing
          ? `${baseName}-${worktreeSuffix}`
          : baseName;
        const worktree = await worktreeService.setup(worktreeName);
        workspacePath = worktree.path;
        team.setMemberWorkspace(run.agentId, workspacePath);
        await team.save();
      }

      const rolePrompt = member?.description?.trim();
      const runDefinition = rolePrompt
        ? {
            ...definition,
            promptConfig: {
              ...definition.promptConfig,
              systemPrompt: [
                definition.promptConfig.systemPrompt,
                '## Teammate role and task constraints',
                rolePrompt,
              ]
                .filter(Boolean)
                .join('\n\n'),
            },
          }
        : definition;

      const workspaceContext = new WorkspaceContext(workspacePath);
      const output = await runWithScopedTargetDir(workspacePath, () =>
        runWithScopedWorkspaceContext(workspaceContext, async () => {
          const executor = await LocalAgentExecutor.create(
            runDefinition,
            this.config,
          );
          return executor.run(
            mapTeamAgentInputs(definition.inputConfig.inputSchema, run.message),
            signal,
          );
        }),
      );
      if (
        output.terminate_reason === AgentTerminateMode.NEEDS_CLARIFICATION &&
        output.clarificationRequest
      ) {
        const req = output.clarificationRequest;
        return (
          `${output.result}\n\n[Subagent BLOCKED pending user clarification — not completed. ` +
          `delegation_id=${req.delegationId ?? '(unknown)'} ` +
          `clarification_request_id=${req.requestId ?? '(unknown)'}. ` +
          `The primary agent must ask the user once via ask_user and forward the verbatim answer to this teammate (team message_send), referencing these IDs.]\n\nIsolated worktree: ${workspacePath}`
        );
      }
      return `${output.result}\n\nIsolated worktree: ${workspacePath}`;
    };
  }

  private getService(params: TeamToolParams): TeamService {
    const requestedName = params.teamName?.trim() || 'default';
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(requestedName)) {
      throw new Error(
        'teamName must be 1-64 characters and contain only letters, numbers, hyphens, or underscores.',
      );
    }
    const teamName = requestedName;
    const existing = this.services.get(teamName);
    if (existing) {
      return existing;
    }

    const teamsDirectory = path.resolve(
      this.config.storage.getProjectTempDir(),
      'teams',
    );
    const statePath = path.resolve(teamsDirectory, `${teamName}.json`);
    if (path.dirname(statePath) !== teamsDirectory) {
      throw new Error('Resolved team state path escaped the teams directory.');
    }

    const serviceRef: { current?: TeamService } = {};
    const service = new TeamService({
      teamName,
      statePath,
      runHandler:
        this.customRunHandler ??
        this.createDefaultRunHandler(() => {
          if (!serviceRef.current) {
            throw new Error('Team service is not initialized.');
          }
          return serviceRef.current;
        }),
    });
    serviceRef.current = service;
    this.services.set(teamName, service);
    return service;
  }

  protected override validateToolParamValues(
    params: TeamToolParams,
  ): string | null {
    const needsAgent = [
      'spawn',
      'task_claim',
      'task_block',
      'task_unblock',
      'task_complete',
      'mission_log',
      'run_start',
    ];
    if (needsAgent.includes(params.action) && !params.agentId) {
      return `agentId is required for ${params.action}.`;
    }
    if (
      params.action === 'task_add' &&
      (!params.title || !params.taskDescription)
    ) {
      return 'title and taskDescription are required for task_add.';
    }
    if (params.action === 'message_send' && (!params.to || !params.body)) {
      return 'to and body are required for message_send.';
    }
    if (
      ['task_claim', 'task_block', 'task_unblock', 'task_complete'].includes(
        params.action,
      ) &&
      !params.taskId
    ) {
      return `taskId is required for ${params.action}.`;
    }
    if (params.action === 'task_block' && !params.reason) {
      return 'reason is required for task_block.';
    }
    if (params.action === 'run_cancel' && !params.runId) {
      return 'runId is required for run_cancel.';
    }
    if (
      params.action === 'run_start' &&
      !params.body &&
      !params.taskDescription
    ) {
      return 'body (or taskDescription) is required for run_start.';
    }
    return null;
  }

  private serializeTaskMutation<T>(
    team: TeamService,
    operation: () => Promise<T>,
  ): Promise<T> {
    const previous = this.taskMutationQueues.get(team) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(operation);
    this.taskMutationQueues.set(
      team,
      current.then(
        () => undefined,
        () => undefined,
      ),
    );
    return current;
  }

  protected createInvocation(
    params: TeamToolParams,
    messageBus: MessageBus,
  ): BaseToolInvocation<TeamToolParams, ToolResult> {
    if (params.action === 'spawn' && !this.customRunHandler) {
      const agentName = params.agentName?.trim() || 'generalist';
      const definition = this.config
        .getAgentRegistry()
        ?.getDefinition(agentName);
      if (!definition || definition.kind !== 'local') {
        throw new Error(
          `Agent "${agentName}" must be a registered local agent ` +
            'to join an isolated team.',
        );
      }
    }

    const service = this.getService(params);
    return new TeamToolInvocation(
      params,
      messageBus,
      service,
      (name) => this.config.getAgentRegistry()?.getDefinition(name),
      this.config,
      (operation) => this.serializeTaskMutation(service, operation),
    );
  }
}

class TeamToolInvocation extends BaseToolInvocation<
  TeamToolParams,
  ToolResult
> {
  constructor(
    params: TeamToolParams,
    messageBus: MessageBus,
    private readonly team: TeamService,
    private readonly getAgentDefinition: (
      name: string,
    ) => AgentDefinition | undefined,
    private readonly config: Config,
    private readonly serializeTaskMutation: <T>(
      operation: () => Promise<T>,
    ) => Promise<T>,
  ) {
    super(params, messageBus, TeamTool.Name, 'Agent Team');
  }

  getDescription(): string {
    return `Team: ${this.params.action}`;
  }

  async execute(_options?: ExecuteOptions): Promise<ToolResult> {
    const p = this.params;
    const team = this.team;
    let output: unknown;

    switch (p.action) {
      case 'status':
        output = {
          teamId: team.getTeamId(),
          members: team.listMembers(),
          tasks: team.listTasks(),
          runs: team.listRuns(),
        };
        break;
      case 'spawn': {
        const requestedName = p.agentName?.trim();
        const agentName = requestedName || 'generalist';
        const definition = this.getAgentDefinition(agentName);
        if (definition && definition.kind !== 'local') {
          throw new Error(
            `Agent "${agentName}" must be a local agent to join an isolated team.`,
          );
        }
        if (requestedName && !definition) {
          throw new Error(`Local agent "${agentName}" is not registered.`);
        }
        output = team.spawnTeammate({
          id: p.agentId!,
          description: p.description,
          agentName,
        });
        break;
      }
      case 'task_add': {
        output = await this.serializeTaskMutation(async () => {
          const dependsOn = [...new Set(p.dependsOn ?? [])];
          const hasUnresolvedDeps = dependsOn.some((depId) => {
            const dep = team.getTask(depId);
            return !dep || dep.status !== 'completed';
          });
          const startsInProgress =
            p.agentId !== undefined && !hasUnresolvedDeps;
          const semanticAnalysis = startsInProgress
            ? await inspectSemanticTaskOwnership({
                workspaceRoot: this.config.getProjectRoot(),
                tasks: team.listTasks(),
                ownedPaths: p.ownedPaths,
                dependsOn,
                requireCertainAnalysis: !p.allowUnverifiedParallel,
                getImpactService: () => this.config.getImpactService(),
              })
            : {
                checked: false,
                comparisons: 0,
                unresolvedPairs: 0,
                unresolvedPaths: 0,
                truncated: false,
              };
          const task = team.addTask({
            title: p.title!,
            description: p.taskDescription!,
            createdBy: team.getLeadId(),
            assignee: p.agentId,
            dependsOn: p.dependsOn,
            ownedPaths: p.ownedPaths,
          });
          return { ...task, semanticAnalysis };
        });
        break;
      }
      case 'task_claim': {
        output = await this.serializeTaskMutation(async () => {
          const existing = team
            .listTasks()
            .find((candidate) => candidate.id === p.taskId);
          const canClaim =
            existing !== undefined &&
            existing.status !== 'completed' &&
            existing.status !== 'blocked' &&
            (existing.assignee === undefined ||
              existing.assignee === p.agentId) &&
            existing.blockedBy.length === 0;
          const semanticAnalysis = canClaim
            ? await inspectSemanticTaskOwnership({
                workspaceRoot: this.config.getProjectRoot(),
                tasks: team.listTasks(),
                ownedPaths: existing.ownedPaths,
                dependsOn: existing.dependsOn,
                ignoredTaskId: existing.id,
                requireCertainAnalysis: !p.allowUnverifiedParallel,
                getImpactService: () => this.config.getImpactService(),
              })
            : undefined;
          const task = team.claimTask(p.taskId!, p.agentId!);
          return { ...task, semanticAnalysis };
        });
        break;
      }
      case 'task_block':
        output = await this.serializeTaskMutation(async () =>
          team.blockTask(p.taskId!, p.agentId!, p.reason!),
        );
        break;
      case 'task_unblock':
        output = await this.serializeTaskMutation(async () =>
          team.unblockTask(p.taskId!, p.agentId!, p.reason),
        );
        break;
      case 'task_complete':
        output = await this.serializeTaskMutation(async () =>
          team.completeTask(p.taskId!, p.agentId!, p.summary ?? ''),
        );
        break;
      case 'message_send':
        output = team.sendMessage(
          team.getLeadId(),
          p.to!,
          p.subject ?? 'Update',
          p.body!,
          p.taskId,
        );
        break;
      case 'mailbox_read':
        output = team.readMailbox(p.agentId ?? team.getLeadId(), {
          unreadOnly: true,
          markRead: true,
        });
        break;
      case 'mission_log':
        output = team.appendMissionLog({
          agentId: p.agentId!,
          kind: asMissionLogKind(p.kind),
          summary: p.summary ?? '',
          taskId: p.taskId,
          nextAction: p.nextAction,
        });
        break;
      case 'run_start':
        output = team.startRun({
          agentId: p.agentId!,
          message: p.body ?? p.taskDescription ?? '',
          taskId: p.taskId,
          priority: p.priority,
        });
        break;
      case 'run_await':
        output = p.runId
          ? await team.awaitRun(p.runId)
          : await team.awaitAllRuns();
        break;
      case 'run_cancel':
        output = team.cancelRun(p.runId!, p.reason);
        break;
      case 'runs_list':
        output = team.listRuns({ agentId: p.agentId });
        break;
      case 'save':
        await team.save();
        output = { saved: true, teamId: team.getTeamId() };
        break;
      case 'load': {
        await team.load();
        const recoveredRuns = team.recoverActiveRuns();
        output = {
          loaded: true,
          recoveredRuns: recoveredRuns.length,
          teamId: team.getTeamId(),
        };
        break;
      }
      default:
        output = { error: `Unknown action: ${String(p.action)}` };
    }

    if (!['status', 'runs_list', 'save'].includes(p.action)) {
      await team.save();
    }

    return {
      llmContent: JSON.stringify(output, null, 2),
      returnDisplay: `Team ${p.action} complete.`,
    };
  }
}
