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
import { LocalAgentExecutor } from '../local-executor.js';
import { TeamService } from './service.js';
import type { MissionLogKind, TeamRunHandler } from './types.js';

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

export const TEAM_TOOL_NAME = 'agent_team';
export const TEAM_TOOL_DISPLAY_NAME = 'Agent Team';

export interface TeamToolParams {
  action:
    | 'status'
    | 'spawn'
    | 'task_add'
    | 'task_claim'
    | 'task_complete'
    | 'message_send'
    | 'mailbox_read'
    | 'mission_log'
    | 'run_start'
    | 'run_await'
    | 'runs_list'
    | 'save'
    | 'load';
  teamName?: string;
  agentId?: string;
  description?: string;
  title?: string;
  taskDescription?: string;
  taskId?: string;
  runId?: string;
  priority?: number;
  dependsOn?: string[];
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

  private service: TeamService | undefined;

  constructor(
    private readonly config: Config,
    messageBus: MessageBus,
    private readonly customRunHandler?: TeamRunHandler,
  ) {
    super(
      TeamTool.Name,
      TEAM_TOOL_DISPLAY_NAME,
      'Coordinate a durable team of agents with a task board, mailbox, and bounded run execution. Actions: status, spawn, task_add, task_claim, task_complete, message_send, mailbox_read, mission_log, run_start, run_await, runs_list, save, load.',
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
              'task_complete',
              'message_send',
              'mailbox_read',
              'mission_log',
              'run_start',
              'run_await',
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
          description: {
            type: 'string',
            description: 'Teammate role description.',
          },
          title: { type: 'string', description: 'Task title.' },
          taskDescription: { type: 'string', description: 'Task details.' },
          taskId: { type: 'string', description: 'Task id.' },
          runId: { type: 'string', description: 'Run id for run_await.' },
          priority: {
            type: 'number',
            description: 'Run priority (higher runs first).',
          },
          dependsOn: { type: 'array', items: { type: 'string' } },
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

  private createDefaultRunHandler(): TeamRunHandler {
    return async (run) => {
      const registry = this.config.getAgentRegistry?.();
      const direct = registry?.getDefinition(run.agentId);
      const fallback = registry?.getDefinition('generalist');
      const def =
        direct?.kind === 'local'
          ? direct
          : fallback?.kind === 'local'
            ? fallback
            : undefined;
      if (!def) {
        return `Completed teammate run for ${run.agentId}: ${run.message}`;
      }
      const executor = await LocalAgentExecutor.create(def, this.config);
      const controller = new AbortController();
      const output = await executor.run(
        { request: run.message, query: run.message },
        controller.signal,
      );
      return output.result;
    };
  }

  private getService(params: TeamToolParams): TeamService {
    if (!this.service) {
      const statePath = path.join(
        this.config.storage.getProjectTempDir(),
        'teams',
        `${params.teamName ?? 'default'}.json`,
      );
      this.service = new TeamService({
        teamName: params.teamName,
        statePath,
        runHandler: this.customRunHandler ?? this.createDefaultRunHandler(),
      });
    }
    return this.service;
  }

  protected override validateToolParamValues(
    params: TeamToolParams,
  ): string | null {
    const needsAgent = [
      'spawn',
      'task_claim',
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
    if (params.action === 'task_claim' && !params.taskId) {
      return 'taskId is required for task_claim.';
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

  protected createInvocation(
    params: TeamToolParams,
    messageBus: MessageBus,
  ): BaseToolInvocation<TeamToolParams, ToolResult> {
    return new TeamToolInvocation(params, messageBus, this.getService(params));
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
  ) {
    super(params, messageBus);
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
      case 'spawn':
        output = team.spawnTeammate({
          id: p.agentId!,
          description: p.description,
        });
        break;
      case 'task_add':
        output = team.addTask({
          title: p.title!,
          description: p.taskDescription!,
          createdBy: team.getLeadId(),
          assignee: p.agentId,
          dependsOn: p.dependsOn,
        });
        break;
      case 'task_claim':
        output = team.claimTask(p.taskId!, p.agentId!);
        break;
      case 'task_complete':
        output = team.completeTask(p.taskId!, p.agentId!, p.summary ?? '');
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
      case 'runs_list':
        output = team.listRuns({ agentId: p.agentId });
        break;
      case 'save':
        await team.save();
        output = { saved: true, teamId: team.getTeamId() };
        break;
      case 'load':
        await team.load();
        output = { loaded: true, teamId: team.getTeamId() };
        break;
      default:
        output = { error: `Unknown action: ${String(p.action)}` };
    }

    return {
      llmContent: JSON.stringify(output, null, 2),
      returnDisplay: `Team ${p.action} complete.`,
    };
  }
}
