import path from 'node:path';
import {
  BaseDeclarativeTool,
  BaseToolInvocation,
  Kind,
  type ToolResult,
} from '../../tools/tools.js';
import type { MessageBus } from '../../confirmation-bus/message-bus.js';
import type { Config } from '../../config/config.js';
import { TeamService } from './service.js';
import type { MissionLogKind } from './types.js';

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
    | 'save'
    | 'load';
  teamName?: string;
  agentId?: string;
  description?: string;
  title?: string;
  taskDescription?: string;
  taskId?: string;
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
  ) {
    super(
      TeamTool.Name,
      TEAM_TOOL_DISPLAY_NAME,
      'Coordinate a durable team of agents with a task board and mailbox. Use for multi-step work that benefits from parallel specialists. Actions: status, spawn, task_add, task_claim, task_complete, message_send, mailbox_read, mission_log, save, load.',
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
          dependsOn: { type: 'array', items: { type: 'string' } },
          summary: { type: 'string', description: 'Completion summary.' },
          to: { type: 'string', description: 'Mailbox recipient.' },
          subject: { type: 'string', description: 'Message subject.' },
          body: { type: 'string', description: 'Message body.' },
          kind: { type: 'string', description: 'Mission log entry kind.' },
          nextAction: { type: 'string', description: 'Next planned action.' },
        },
        required: ['action'],
      },
      messageBus,
    );
  }

  private getService(params: TeamToolParams): TeamService {
    if (!this.service) {
      const statePath = path.join(
        this.config.storage.getProjectTempDir(),
        'teams',
        `${params.teamName ?? 'default'}.json`,
      );
      this.service = new TeamService({ teamName: params.teamName, statePath });
    }
    return this.service;
  }

  protected override validateToolParamValues(
    params: TeamToolParams,
  ): string | null {
    const needsAgent = ['spawn', 'task_claim', 'task_complete', 'mission_log'];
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

  async execute(): Promise<ToolResult> {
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
