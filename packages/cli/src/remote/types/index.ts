import { z } from 'zod';

export const REMOTE_API_VERSION = 'v1';
export const DEFAULT_REMOTE_HOST = '127.0.0.1';
export const DEFAULT_REMOTE_PORT = 38470;
export const DEFAULT_APPROVAL_TIMEOUT_MS = 5 * 60 * 1000;
export const DEFAULT_PAIRING_TTL_MS = 10 * 60 * 1000;
export const DEFAULT_MAX_CONCURRENT_TASKS = 2;
export const DEFAULT_NOTIFICATION_INTERVAL_MS = 2500;
export const MAX_REMOTE_HTTP_BODY_BYTES = 256 * 1024;
export const MAX_PROMPT_LENGTH = 32_000;

export const TaskStatusSchema = z.enum([
  'accepted',
  'queued',
  'running',
  'waiting_approval',
  'succeeded',
  'failed',
  'cancelled',
  'interrupted',
]);

export type TaskStatus = z.infer<typeof TaskStatusSchema>;

export const TERMINAL_TASK_STATUSES: ReadonlySet<TaskStatus> = new Set([
  'succeeded',
  'failed',
  'cancelled',
  'interrupted',
]);

export const VALID_TASK_TRANSITIONS: Readonly<
  Record<TaskStatus, readonly TaskStatus[]>
> = {
  accepted: ['queued', 'running', 'cancelled', 'interrupted', 'failed'],
  queued: ['running', 'cancelled', 'interrupted', 'failed'],
  running: [
    'waiting_approval',
    'succeeded',
    'failed',
    'cancelled',
    'interrupted',
  ],
  waiting_approval: ['running', 'cancelled', 'failed', 'interrupted'],
  succeeded: [],
  failed: [],
  cancelled: [],
  interrupted: [],
};

export function canTransitionTaskStatus(
  from: TaskStatus,
  to: TaskStatus,
): boolean {
  return VALID_TASK_TRANSITIONS[from].includes(to);
}

export const RemoteWorkspaceSchema = z.object({
  id: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9][a-z0-9_-]*$/i),
  name: z.string().min(1).max(120),
  path: z.string().min(1),
  addedAt: z.number().int().nonnegative(),
});

export type RemoteWorkspace = z.infer<typeof RemoteWorkspaceSchema>;

export const RemoteGatewayConfigSchema = z.object({
  version: z.literal(1),
  gatewayId: z.string().min(1).optional(),
  host: z.string().min(1).default(DEFAULT_REMOTE_HOST),
  port: z.number().int().min(0).max(65535).default(DEFAULT_REMOTE_PORT),
  publicUrl: z.string().url().optional(),
  cloudUrl: z.string().url().optional(),
  approvalTimeoutMs: z
    .number()
    .int()
    .min(5000)
    .max(3600_000)
    .default(DEFAULT_APPROVAL_TIMEOUT_MS),
  maxConcurrentTasks: z
    .number()
    .int()
    .min(1)
    .max(10)
    .default(DEFAULT_MAX_CONCURRENT_TASKS),
  notificationIntervalMs: z
    .number()
    .int()
    .min(500)
    .max(60_000)
    .default(DEFAULT_NOTIFICATION_INTERVAL_MS),
  notificationsEnabled: z.boolean().default(true),
  workspaces: z.array(RemoteWorkspaceSchema).default([]),
});

export type RemoteGatewayConfig = z.infer<typeof RemoteGatewayConfigSchema>;

export const PairedUserRecordSchema = z.object({
  telegramUserId: z.number().int().positive(),
  chatId: z.number().int(),
  pairedAt: z.number().int().nonnegative(),
  label: z.string().max(120).optional(),
});

export type PairedUserRecord = z.infer<typeof PairedUserRecordSchema>;

export const PairingChallengeRecordSchema = z.object({
  codeHash: z.string().min(1),
  createdAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().nonnegative(),
  consumedAt: z.number().int().nonnegative().optional(),
});

export type PairingChallengeRecord = z.infer<
  typeof PairingChallengeRecordSchema
>;

export const RemoteAuthStateSchema = z.object({
  version: z.literal(1),
  pendingPairing: PairingChallengeRecordSchema.optional(),
  pairedUsers: z.array(PairedUserRecordSchema).default([]),
});

export type RemoteAuthState = z.infer<typeof RemoteAuthStateSchema>;

export const RemoteSessionRecordSchema = z.object({
  sessionId: z.string().min(1),
  telegramUserId: z.number().int().positive(),
  chatId: z.number().int(),
  workspaceId: z.string().min(1),
  workspacePath: z.string().min(1),
  createdAt: z.number().int().nonnegative(),
  lastActivityAt: z.number().int().nonnegative(),
  currentTaskId: z.string().optional(),
  lastCompletedTaskId: z.string().optional(),
  title: z.string().max(200).optional(),
});

export type RemoteSessionRecord = z.infer<typeof RemoteSessionRecordSchema>;

export const RemoteTaskRecordSchema = z.object({
  taskId: z.string().min(1),
  idempotencyKey: z.string().optional(),
  telegramUserId: z.number().int().positive(),
  chatId: z.number().int(),
  workspaceId: z.string().min(1),
  sessionId: z.string().min(1),
  prompt: z.string().min(1),
  status: TaskStatusSchema,
  createdAt: z.number().int().nonnegative(),
  startedAt: z.number().int().nonnegative().optional(),
  completedAt: z.number().int().nonnegative().optional(),
  lastActivityAt: z.number().int().nonnegative(),
  lastActivity: z.string().max(500).optional(),
  toolEvents: z.array(z.string().max(300)).max(30).default([]),
  finalResponse: z.string().optional(),
  summary: z.string().optional(),
  error: z.string().max(2000).optional(),
  stopReason: z.string().max(64).optional(),
  notificationChatId: z.number().int().optional(),
  notificationMessageId: z.number().int().optional(),
});

export type RemoteTaskRecord = z.infer<typeof RemoteTaskRecordSchema>;

export type ApprovalStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'expired'
  | 'cancelled';

export const PendingApprovalSnapshotSchema = z.object({
  approvalId: z.string().min(1),
  taskId: z.string().min(1),
  sessionId: z.string().min(1),
  workspaceId: z.string().min(1),
  telegramUserId: z.number().int().positive(),
  chatId: z.number().int(),
  operation: z.string().min(1),
  target: z.string().optional(),
  description: z.string(),
  diffPreview: z.string().optional(),
  allowOptionId: z.string().min(1).optional(),
  rejectOptionId: z.string().min(1).optional(),
  createdAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().nonnegative(),
  status: z.enum(['pending', 'approved', 'rejected', 'expired', 'cancelled']),
  resolvedAt: z.number().int().nonnegative().optional(),
  notificationMessageId: z.number().int().optional(),
});

export type PendingApprovalSnapshot = z.infer<
  typeof PendingApprovalSnapshotSchema
>;

export const IdempotencyRecordSchema = z.object({
  key: z.string().min(1),
  method: z.string().min(1),
  path: z.string().min(1),
  status: z.enum(['in_progress', 'completed']).default('completed'),
  telegramUserId: z.number().int().positive().optional(),
  requestHash: z.string().min(1).optional(),
  claimToken: z.string().min(1).optional(),
  gatewayClaimId: z.string().min(1).optional(),
  statusCode: z.number().int(),
  body: z.unknown(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative().optional(),
  expiresAt: z.number().int().nonnegative(),
});

export type IdempotencyRecord = z.infer<typeof IdempotencyRecordSchema>;

// --- HTTP API Request Schemas ---

export const TelegramUserContextSchema = z.object({
  telegramUserId: z.number().int().positive(),
  chatId: z.number().int(),
  updateId: z.number().int().nonnegative().optional(),
});

export const PairRequestSchema = TelegramUserContextSchema.extend({
  code: z.string().trim().min(1).max(128),
  label: z.string().trim().max(120).optional(),
});

export type PairRequest = z.infer<typeof PairRequestSchema>;

export const DisconnectRequestSchema = TelegramUserContextSchema;
export type DisconnectRequest = z.infer<typeof DisconnectRequestSchema>;

export const CreateSessionRequestSchema = TelegramUserContextSchema.extend({
  workspaceId: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9][a-z0-9_-]*$/i),
  title: z.string().trim().max(200).optional(),
});

export type CreateSessionRequest = z.infer<typeof CreateSessionRequestSchema>;

export const ResumeSessionRequestSchema = TelegramUserContextSchema.extend({
  workspaceId: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9][a-z0-9_-]*$/i)
    .optional(),
});

export type ResumeSessionRequest = z.infer<typeof ResumeSessionRequestSchema>;

export const SubmitTaskRequestSchema = TelegramUserContextSchema.extend({
  workspaceId: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9][a-z0-9_-]*$/i),
  sessionId: z.string().trim().min(1).max(128).optional(),
  prompt: z.string().trim().min(1).max(MAX_PROMPT_LENGTH),
});

export type SubmitTaskRequest = z.infer<typeof SubmitTaskRequestSchema>;

export const CancelTaskRequestSchema = TelegramUserContextSchema;
export type CancelTaskRequest = z.infer<typeof CancelTaskRequestSchema>;

export const ApprovalDecisionRequestSchema = TelegramUserContextSchema.extend({
  decision: z.enum(['allow_once', 'reject']),
});

export type ApprovalDecisionRequest = z.infer<
  typeof ApprovalDecisionRequestSchema
>;

export interface PublicWorkspaceInfo {
  id: string;
  name: string;
  displayPath: string;
}

export type NotificationTransportKind =
  | 'bot_api'
  | 'relay'
  | 'none'
  | 'disabled';

export interface RemoteGatewayStatusInfo {
  running: boolean;
  gatewayId?: string;
  host?: string;
  port?: number;
  endpoint?: string;
  cloudUrl?: string;
  tunnelConnected?: boolean;
  botUsername?: string;
  outboundNotificationsReady?: boolean;
  notificationTransport?: NotificationTransportKind;
  pid?: number;
  uptimeMs?: number;
  acpConnected?: boolean;
  acpPid?: number;
  activeTasks?: number;
  queuedTasks?: number;
  pairedUsersCount: number;
  workspacesCount: number;
  sessionsCount: number;
}
