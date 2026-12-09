/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as crypto from 'node:crypto';
import type {
  ExternalFileReference,
  ExternalInboxItem,
  ExternalInboxItemKind,
  ExternalInboxState,
  ExternalMessage,
  ExternalMessageError,
  ExternalMessageKind,
  ExternalModelRef,
  ExternalNormalizedTranscript,
  ExternalSessionSummary,
  ExternalToolActivity,
  ExternalToolState,
  ExternalTranscriptCompleteness,
  OpenCodeDiscoveryScope,
} from '../types.js';
import {
  redactTranscriptSecrets,
  redactUnknownTranscriptRecord,
  redactUnknownTranscriptValue,
} from '../secretRedaction.js';

export const OPENCODE_PARSER_VERSION = '1.1.0';

const MAX_TOOL_OUTPUT_CHARS = 32 * 1024;

export class OpenCodeTranscriptError extends Error {
  constructor(
    readonly code:
      | 'INVALID_SESSION'
      | 'INVALID_TRANSCRIPT'
      | 'UNSUPPORTED_VERSION',
    message: string,
  ) {
    super(message);
    this.name = 'OpenCodeTranscriptError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined;
}

/**
 * Converts OpenCode timestamps (epoch ms, epoch seconds, or ISO strings) into
 * an ISO-8601 string. Returns undefined when missing/unparseable rather than
 * fabricating a fake timestamp.
 */
export function normalizeTimestampToIso(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    // OpenCode v2 stores epoch milliseconds (e.g., 1796752420802), while some
    // callers/fixtures may provide epoch seconds (< 1e12).
    const ms = value < 1e12 ? value * 1000 : value;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) {
      return normalizeTimestampToIso(Number(trimmed));
    }
    const d = new Date(trimmed);
    return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
  }
  return undefined;
}

function truncateText(
  text: string,
  maxChars = MAX_TOOL_OUTPUT_CHARS,
): {
  text: string;
  truncated: boolean;
} {
  if (text.length <= maxChars) {
    return { text, truncated: false };
  }
  return {
    text: `${text.slice(0, maxChars)}\n... [truncated ${text.length - maxChars} chars]`,
    truncated: true,
  };
}

function extractModelRef(raw: unknown): ExternalModelRef | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const modelId =
    asString(raw['id']) ?? asString(raw['modelID']) ?? asString(raw['modelId']);
  const providerId = asString(raw['providerID']) ?? asString(raw['providerId']);
  const variant = asString(raw['variant']);
  if (!modelId && !providerId) {
    return undefined;
  }
  return {
    ...(providerId ? { providerId } : {}),
    ...(modelId ? { modelId } : {}),
    ...(variant ? { variant } : {}),
  };
}

function computeSummaryFingerprint(
  id: string,
  title: string,
  updatedAt: string,
  projectDirectory?: string,
  outcome?: string,
  isActive?: boolean,
): string {
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        id,
        title,
        updatedAt,
        projectDirectory: projectDirectory ?? '',
        outcome: outcome ?? '',
        isActive: Boolean(isActive),
      }),
    )
    .digest('hex')
    .slice(0, 16);
}

/**
 * Normalizes a raw OpenCode session metadata object from `GET /api/session`,
 * `GET /api/session/{id}`, or `opencode session list --format json`.
 */
export function normalizeOpenCodeSessionSummary(
  raw: unknown,
  options: {
    sourceInstance: string;
    discoveryScope: OpenCodeDiscoveryScope;
    fallbackTimestamp?: string;
  },
): ExternalSessionSummary {
  if (!isRecord(raw)) {
    throw new OpenCodeTranscriptError(
      'INVALID_SESSION',
      'OpenCode session record must be an object.',
    );
  }

  const externalSessionId = asString(raw['id']) ?? asString(raw['sessionID']);
  if (!externalSessionId) {
    throw new OpenCodeTranscriptError(
      'INVALID_SESSION',
      'OpenCode session record is missing a valid session id.',
    );
  }

  const timeObj = isRecord(raw['time']) ? raw['time'] : undefined;
  const locationObj = isRecord(raw['location']) ? raw['location'] : undefined;

  const projectDirectory =
    asString(locationObj?.['directory']) ??
    asString(raw['directory']) ??
    asString(raw['projectDirectory']);

  const projectId = asString(raw['projectID']) ?? asString(raw['projectId']);
  const parentSessionId =
    asString(raw['parentID']) ?? asString(raw['parentId']);

  const fallbackIso = options.fallbackTimestamp ?? new Date(0).toISOString();
  const createdAt =
    normalizeTimestampToIso(timeObj?.['created']) ??
    normalizeTimestampToIso(raw['created']) ??
    normalizeTimestampToIso(raw['createdAt']) ??
    fallbackIso;
  const updatedAt =
    normalizeTimestampToIso(timeObj?.['updated']) ??
    normalizeTimestampToIso(raw['updated']) ??
    normalizeTimestampToIso(raw['updatedAt']) ??
    createdAt;

  const rawTitle = asString(raw['title']);
  const title = rawTitle
    ? redactTranscriptSecrets(rawTitle)
    : `OpenCode Session (${externalSessionId.slice(0, 8)})`;

  const archived = Boolean(
    timeObj?.['archived'] !== undefined && timeObj['archived'] !== null
      ? timeObj['archived']
      : raw['archived'],
  );

  const busyMs = asNumber(timeObj?.['busy']);
  const idleMs = asNumber(timeObj?.['idle']);
  const outcome = asString(raw['outcome']);
  const isActive = Boolean(
    (busyMs !== undefined && (idleMs === undefined || busyMs > idleMs)) ||
      outcome === 'running' ||
      outcome === 'busy' ||
      outcome === 'streaming',
  );

  const model = extractModelRef(raw['model']);
  const agent = asString(raw['agent']);

  const knownSummaryKeys = new Set([
    'id',
    'sessionID',
    'title',
    'projectID',
    'projectId',
    'directory',
    'projectDirectory',
    'location',
    'parentID',
    'parentId',
    'time',
    'created',
    'createdAt',
    'updated',
    'updatedAt',
    'archived',
    'outcome',
    'model',
    'agent',
  ]);
  const extraMetadata: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(raw)) {
    if (!knownSummaryKeys.has(key)) {
      extraMetadata[key] = redactUnknownTranscriptValue(val);
    }
  }

  const sourceFingerprint = computeSummaryFingerprint(
    externalSessionId,
    title,
    updatedAt,
    projectDirectory,
    outcome,
    isActive,
  );

  return {
    provider: 'opencode',
    externalSessionId,
    sourceInstance: options.sourceInstance,
    title,
    ...(projectId ? { projectId } : {}),
    ...(projectDirectory ? { projectDirectory } : {}),
    ...(parentSessionId ? { parentSessionId } : {}),
    createdAt,
    updatedAt,
    archived,
    isActive,
    ...(outcome === 'failed' || outcome === 'error'
      ? { hasInterruptedTurn: true }
      : {}),
    ...(outcome ? { outcome } : {}),
    ...(model ? { model } : {}),
    ...(agent ? { agent } : {}),
    discoveryScope: options.discoveryScope,
    sourceFingerprint,
    ...(Object.keys(extraMetadata).length > 0
      ? { metadata: extraMetadata }
      : {}),
  };
}

function normalizeToolState(rawState: unknown): ExternalToolState {
  const statusStr =
    typeof rawState === 'string'
      ? rawState
      : isRecord(rawState)
        ? asString(rawState['status'])
        : undefined;
  switch (statusStr?.toLowerCase()) {
    case 'streaming':
      return 'streaming';
    case 'running':
    case 'pending':
    case 'in_progress':
      return 'running';
    case 'completed':
    case 'success':
    case 'done':
      return 'completed';
    case 'error':
    case 'failed':
    case 'cancelled':
    case 'canceled':
      return 'error';
    default:
      return 'unknown';
  }
}

function extractTextFromContentArray(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (!Array.isArray(value)) {
    return '';
  }
  const chunks: string[] = [];
  for (const item of value) {
    if (typeof item === 'string') {
      chunks.push(item);
    } else if (isRecord(item)) {
      const text = asString(item['text']);
      if (text !== undefined) {
        chunks.push(text);
      }
    }
  }
  return chunks.join('\n');
}

function normalizeFileReferences(rawFiles: unknown): ExternalFileReference[] {
  if (!Array.isArray(rawFiles)) {
    return [];
  }
  const refs: ExternalFileReference[] = [];
  for (const entry of rawFiles) {
    if (typeof entry === 'string' && entry.trim()) {
      refs.push({ path: entry.trim() });
    } else if (isRecord(entry)) {
      const filePath =
        asString(entry['file']) ??
        asString(entry['path']) ??
        asString(entry['url']);
      if (filePath) {
        refs.push({
          path: filePath,
          ...(asString(entry['status'])
            ? { status: asString(entry['status']) }
            : {}),
          ...(asNumber(entry['additions']) !== undefined
            ? { additions: asNumber(entry['additions']) }
            : {}),
          ...(asNumber(entry['deletions']) !== undefined
            ? { deletions: asNumber(entry['deletions']) }
            : {}),
        });
      }
    }
  }
  return refs;
}

function normalizeToolPart(
  part: Record<string, unknown>,
  fallbackTimestamp?: string,
  fallbackIdSeed?: string,
): ExternalToolActivity {
  const id =
    asString(part['id']) ??
    asString(part['callID']) ??
    asString(part['callId']) ??
    // Deterministic fallback (parent message + part position) so identical
    // source data always yields the same normalized ID and fingerprint.
    `tool-${fallbackIdSeed ?? 'unknown'}`;
  const name =
    asString(part['name']) ?? asString(part['tool']) ?? 'unknown_tool';

  const stateObj = isRecord(part['state']) ? part['state'] : undefined;
  const status = normalizeToolState(
    stateObj ?? part['state'] ?? part['status'],
  );

  const rawInput =
    (stateObj && isRecord(stateObj['input']) ? stateObj['input'] : undefined) ??
    (isRecord(part['input']) ? part['input'] : undefined) ??
    (isRecord(part['args']) ? part['args'] : undefined);
  const redactedArgs = rawInput
    ? redactUnknownTranscriptRecord(rawInput)
    : undefined;

  const metadataObj =
    stateObj && isRecord(stateObj['metadata'])
      ? stateObj['metadata']
      : isRecord(part['metadata'])
        ? part['metadata']
        : undefined;

  const rawOutput =
    extractTextFromContentArray(stateObj?.['content']) ||
    asString(stateObj?.['output']) ||
    asString(part['output']) ||
    extractTextFromContentArray(part['content']);
  const redactedOutput = rawOutput
    ? redactTranscriptSecrets(rawOutput)
    : undefined;
  const outputInfo = redactedOutput ? truncateText(redactedOutput) : undefined;

  const rawError =
    asString(stateObj?.['error']) ??
    (isRecord(stateObj?.['error'])
      ? asString(stateObj['error']['message'])
      : undefined) ??
    asString(part['error']);
  const redactedError = rawError
    ? redactTranscriptSecrets(rawError)
    : undefined;

  const command =
    asString(redactedArgs?.['command']) ??
    asString(redactedArgs?.['cmd']) ??
    asString(part['command']);

  const exitCode =
    asNumber(metadataObj?.['exit']) ??
    asNumber(metadataObj?.['exitCode']) ??
    asNumber(stateObj?.['exitCode']) ??
    asNumber(part['exitCode']);

  const fileReferences = normalizeFileReferences(metadataObj?.['files']);
  const pathArg =
    asString(redactedArgs?.['path']) ??
    asString(redactedArgs?.['filePath']) ??
    asString(redactedArgs?.['file_path']);
  if (pathArg && !fileReferences.some((f) => f.path === pathArg)) {
    fileReferences.push({ path: pathArg });
  }

  const timeObj = isRecord(part['time']) ? part['time'] : undefined;
  const timestamp =
    normalizeTimestampToIso(timeObj?.['end']) ??
    normalizeTimestampToIso(timeObj?.['start']) ??
    normalizeTimestampToIso(timeObj?.['created']) ??
    fallbackTimestamp;

  return {
    id,
    name,
    state: status,
    ...(redactedArgs ? { args: redactedArgs } : {}),
    ...(outputInfo ? { output: outputInfo.text } : {}),
    ...(redactedError ? { error: redactedError } : {}),
    ...(command ? { command } : {}),
    ...(exitCode !== undefined ? { exitCode } : {}),
    ...(fileReferences.length > 0 ? { fileReferences } : {}),
    ...(timestamp ? { timestamp } : {}),
    ...(outputInfo?.truncated || Boolean(metadataObj?.['truncated'])
      ? { truncated: true }
      : {}),
  };
}

function normalizeMessageError(
  rawError: unknown,
): ExternalMessageError | undefined {
  if (typeof rawError === 'string' && rawError.trim()) {
    return { message: redactTranscriptSecrets(rawError.trim()) };
  }
  if (!isRecord(rawError)) {
    return undefined;
  }
  const message =
    asString(rawError['message']) ??
    (isRecord(rawError['data'])
      ? asString(rawError['data']['message'])
      : undefined) ??
    asString(rawError['type']) ??
    asString(rawError['name']);
  if (!message) {
    return undefined;
  }
  const type = asString(rawError['type']) ?? asString(rawError['name']);
  const status = asNumber(rawError['status']);
  return {
    ...(type ? { type } : {}),
    message: redactTranscriptSecrets(message),
    ...(status !== undefined ? { status } : {}),
  };
}

function mapRawMessageKind(rawType: string | undefined): ExternalMessageKind {
  switch (rawType?.toLowerCase()) {
    case 'user':
    case 'human':
      return 'user';
    case 'assistant':
    case 'model':
      return 'assistant';
    case 'synthetic':
      return 'synthetic';
    case 'system':
      return 'system';
    case 'shell':
    case 'bash':
      return 'shell';
    case 'skill':
      return 'skill';
    case 'compaction':
    case 'compact':
      return 'compaction';
    case 'idle':
      return 'idle';
    default:
      return 'unknown';
  }
}

function normalizeSingleOpenCodeMessage(
  rawItem: unknown,
  index: number,
  fallbackTimestamp: string,
): { message: ExternalMessage; warning?: string } {
  if (!isRecord(rawItem)) {
    throw new OpenCodeTranscriptError(
      'INVALID_TRANSCRIPT',
      `Message entry at index ${index} is not a JSON object.`,
    );
  }

  // Support v1 `{ info: {...}, parts: [...] }` as well as v2 flat `{ id, type, content: [...] }`
  const infoObj = isRecord(rawItem['info']) ? rawItem['info'] : rawItem;
  const rawParts = Array.isArray(rawItem['parts'])
    ? rawItem['parts']
    : Array.isArray(infoObj['content'])
      ? infoObj['content']
      : undefined;

  const id =
    asString(infoObj['id']) ?? asString(rawItem['id']) ?? `oc-msg-${index}`;

  const rawType =
    asString(infoObj['type']) ??
    asString(infoObj['role']) ??
    asString(rawItem['type']) ??
    asString(rawItem['role']);

  const kind = mapRawMessageKind(rawType);

  const timeObj = isRecord(infoObj['time']) ? infoObj['time'] : undefined;
  const timestamp =
    normalizeTimestampToIso(timeObj?.['created']) ??
    normalizeTimestampToIso(timeObj?.['start']) ??
    normalizeTimestampToIso(infoObj['timestamp']) ??
    normalizeTimestampToIso(infoObj['createdAt']) ??
    fallbackTimestamp;

  const textChunks: string[] = [];
  const toolActivities: ExternalToolActivity[] = [];
  const fileReferences = new Set<string>();
  let hasReasoning = false;
  let warning: string | undefined;

  // Direct text fields (user, system, synthetic, shell, compaction, legacy assistant)
  const directText =
    asString(infoObj['text']) ??
    asString(infoObj['content']) ??
    asString(infoObj['summary']);
  if (directText) {
    textChunks.push(redactTranscriptSecrets(directText));
  }

  // Attached file/skill/agent references on user messages
  if (Array.isArray(infoObj['files'])) {
    for (const f of normalizeFileReferences(infoObj['files'])) {
      fileReferences.add(f.path);
    }
  }
  if (Array.isArray(infoObj['skills']) && infoObj['skills'].length > 0) {
    const skillNames = infoObj['skills']
      .map((s) =>
        isRecord(s) ? (asString(s['name']) ?? asString(s['id'])) : asString(s),
      )
      .filter((s): s is string => Boolean(s));
    if (skillNames.length > 0 && kind === 'user') {
      textChunks.push(`[Attached OpenCode skills: ${skillNames.join(', ')}]`);
    }
  }

  if (rawParts) {
    let partIndex = 0;
    for (const part of rawParts) {
      const currentPartIndex = partIndex++;
      if (typeof part === 'string') {
        if (part.trim()) {
          textChunks.push(redactTranscriptSecrets(part));
        }
        continue;
      }
      if (!isRecord(part)) {
        continue;
      }
      const partType = asString(part['type'])?.toLowerCase();
      if (partType === 'text') {
        const partText = asString(part['text']);
        if (partText) {
          textChunks.push(redactTranscriptSecrets(partText));
        }
      } else if (partType === 'reasoning' || partType === 'thinking') {
        // Deliberately DO NOT import hidden/private model reasoning into prompt text.
        hasReasoning = true;
      } else if (partType === 'tool' || partType === 'tool-invocation') {
        const activity = normalizeToolPart(
          part,
          timestamp,
          `${id}-part-${currentPartIndex}`,
        );
        toolActivities.push(activity);
        if (activity.fileReferences) {
          for (const ref of activity.fileReferences) {
            fileReferences.add(ref.path);
          }
        }
      } else if (partType === 'file') {
        const filePath =
          asString(part['path']) ??
          asString(part['filename']) ??
          asString(part['url']);
        if (filePath) {
          fileReferences.add(filePath);
        }
      } else if (partType === 'compaction') {
        const summary = asString(part['summary']) ?? asString(part['text']);
        if (summary) {
          textChunks.push(redactTranscriptSecrets(summary));
        }
      } else if (
        partType === 'step-start' ||
        partType === 'step-finish' ||
        partType === 'snapshot' ||
        partType === 'patch'
      ) {
        // Lifecycle markers inside assistant parts; record file patch paths if any.
        if (Array.isArray(part['files'])) {
          for (const ref of normalizeFileReferences(part['files'])) {
            fileReferences.add(ref.path);
          }
        }
      } else {
        // Preserve unknown part types safely as non-fatal note without dropping.
        const fallbackPartText = asString(part['text']);
        if (fallbackPartText) {
          textChunks.push(redactTranscriptSecrets(fallbackPartText));
        } else if (partType) {
          warning ??= `Encountered unrecognized OpenCode part type "${partType}" in message ${id}.`;
        }
      }
    }
  }

  const model =
    extractModelRef(infoObj['model']) ??
    (asString(infoObj['modelID']) || asString(infoObj['providerID'])
      ? {
          ...(asString(infoObj['providerID'])
            ? { providerId: asString(infoObj['providerID']) }
            : {}),
          ...(asString(infoObj['modelID'])
            ? { modelId: asString(infoObj['modelID']) }
            : {}),
        }
      : undefined);

  const agent = asString(infoObj['agent']);
  const finish = asString(infoObj['finish']);
  const error = normalizeMessageError(infoObj['error']);

  const shellCommand =
    asString(infoObj['command']) ??
    (kind === 'shell' ? asString(infoObj['cmd']) : undefined);
  const rawShellOutput =
    asString(infoObj['output']) ??
    (kind === 'shell' ? asString(infoObj['stdout']) : undefined);
  const shellOutput = rawShellOutput
    ? truncateText(redactTranscriptSecrets(rawShellOutput)).text
    : undefined;
  const shellExitCode =
    asNumber(infoObj['exitCode']) ?? asNumber(infoObj['exit']);

  const hasActiveTool = toolActivities.some(
    (t) => t.state === 'running' || t.state === 'streaming',
  );
  const isStreaming = Boolean(
    kind === 'assistant' &&
      !finish &&
      !error &&
      timeObj?.['completed'] === undefined,
  );
  const isIncomplete = Boolean(
    (kind === 'assistant' &&
      (finish === 'error' || Boolean(error) || isStreaming || hasActiveTool)) ||
      (kind === 'shell' && shellExitCode === undefined && !shellOutput) ||
      (kind === 'idle' &&
        (Boolean(error) || asString(infoObj['outcome']) === 'failed')),
  );

  if (kind === 'unknown') {
    warning ??= `Preserved unrecognized OpenCode message type "${rawType ?? 'missing'}" (${id}).`;
  }

  const knownMessageKeys = new Set([
    'id',
    'type',
    'role',
    'time',
    'text',
    'content',
    'parts',
    'files',
    'agents',
    'skills',
    'agent',
    'model',
    'modelID',
    'providerID',
    'snapshot',
    'finish',
    'rawFinish',
    'cost',
    'tokens',
    'error',
    'summary',
    'command',
    'cmd',
    'output',
    'stdout',
    'exitCode',
    'exit',
    'outcome',
    'timestamp',
    'createdAt',
  ]);
  const unknownFields: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(infoObj)) {
    if (!knownMessageKeys.has(k)) {
      unknownFields[k] = redactUnknownTranscriptValue(v);
    }
  }

  return {
    message: {
      id,
      kind,
      timestamp,
      text: textChunks.join('\n\n').trim(),
      ...(hasReasoning ? { hasReasoning: true } : {}),
      toolActivities,
      fileReferences: Array.from(fileReferences),
      ...(shellCommand
        ? { shellCommand: redactTranscriptSecrets(shellCommand) }
        : {}),
      ...(shellOutput ? { shellOutput } : {}),
      ...(shellExitCode !== undefined ? { shellExitCode } : {}),
      ...(model ? { model } : {}),
      ...(agent ? { agent } : {}),
      ...(finish ? { finish } : {}),
      ...(error ? { error } : {}),
      ...(isIncomplete ? { isIncomplete: true } : {}),
      ...(isStreaming ? { isStreaming: true } : {}),
      ...(rawType ? { rawType } : {}),
      ...(Object.keys(unknownFields).length > 0 ? { unknownFields } : {}),
    },
    warning,
  };
}

function mapInboxItemKind(rawType: string | undefined): ExternalInboxItemKind {
  switch (rawType?.toLowerCase()) {
    case 'user':
      return 'user';
    case 'synthetic':
      return 'synthetic';
    case 'compaction':
      return 'compaction';
    case 'move':
      return 'move';
    default:
      return 'unknown';
  }
}

function extractInboxFileReferences(
  payload: Record<string, unknown>,
): string[] {
  const refs: string[] = [];
  if (!Array.isArray(payload['files'])) {
    return refs;
  }
  for (const entry of payload['files']) {
    if (typeof entry === 'string' && entry.trim()) {
      refs.push(entry.trim());
    } else if (isRecord(entry)) {
      // Deliberately never copy attachment `data` (base64) into M31A.
      const name =
        asString(entry['name']) ??
        asString(entry['filename']) ??
        asString(entry['description']);
      refs.push(name ?? '[file attachment]');
    }
  }
  return refs;
}

/**
 * Normalizes raw `Session.Inbox.Info[]` items (verified against OpenCode
 * v2.4.6) into redacted pending inbox items, preserving source order and
 * excluding items already represented in delivered history (same ID).
 * Unsupported item kinds are preserved as labeled `unknown` items rather
 * than silently dropped.
 */
export function normalizeOpenCodeInboxItems(
  rawItems: unknown,
  deliveredMessageIds: ReadonlySet<string>,
): ExternalInboxItem[] {
  if (!Array.isArray(rawItems)) {
    return [];
  }
  const list: unknown[] = rawItems;
  const items: ExternalInboxItem[] = [];
  for (let i = 0; i < list.length; i++) {
    const raw = list[i];
    if (!isRecord(raw)) {
      continue;
    }
    const id = asString(raw['id']) ?? `inbox-${i}`;
    if (deliveredMessageIds.has(id)) {
      continue;
    }
    const kind = mapInboxItemKind(asString(raw['type']));
    const payload = isRecord(raw['payload']) ? raw['payload'] : {};
    const timeObj = isRecord(raw['time']) ? raw['time'] : undefined;
    const timestamp = normalizeTimestampToIso(timeObj?.['created']);
    const delivery = asString(raw['delivery']);
    const payloadText = asString(payload['text']);

    const text =
      kind === 'user' || kind === 'synthetic' || kind === 'unknown'
        ? payloadText
          ? redactTranscriptSecrets(payloadText)
          : ''
        : '';

    const metadata: Record<string, unknown> = {};
    if (kind === 'move') {
      const location = isRecord(payload['location'])
        ? payload['location']
        : undefined;
      if (asString(payload['projectID'])) {
        metadata['projectID'] = payload['projectID'];
      }
      if (asString(payload['subpath'])) {
        metadata['subpath'] = payload['subpath'];
      }
      if (location?.['directory']) {
        metadata['locationDirectory'] = redactTranscriptSecrets(
          String(location['directory']),
        );
      }
    }
    if (isRecord(payload['metadata'])) {
      metadata['payload'] = redactUnknownTranscriptRecord(payload['metadata']);
    }
    const rawType = asString(raw['type']);
    if (rawType && kind === 'unknown') {
      metadata['rawType'] = rawType;
    }

    items.push({
      id,
      kind,
      ...(timestamp ? { timestamp } : {}),
      text,
      ...(delivery ? { delivery } : {}),
      fileReferences: extractInboxFileReferences(payload),
      ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
    });
  }
  return items;
}

/** Deterministic JSON serialization with recursively sorted object keys. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableStringify(entry)).join(',')}]`;
  }
  const record: Record<string, unknown> = isRecord(value) ? value : {};
  const entries = Object.entries(record)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`)
    .join(',')}}`;
}

/**
 * Content-sensitive fingerprint over normalized, already-redacted
 * transcript data (message/tool text, args, outputs, errors, inbox
 * contents and state, parser version). Fetch-time timestamps are excluded
 * so identical source data always produces the same fingerprint.
 */
function computeTranscriptFingerprint(input: {
  session: ExternalSessionSummary;
  messages: ExternalMessage[];
  pendingInboxItems?: ExternalInboxItem[];
  inboxState?: ExternalInboxState;
  transcriptCompleteness?: ExternalTranscriptCompleteness;
}): string {
  const canonical = {
    parserVersion: OPENCODE_PARSER_VERSION,
    session: {
      id: input.session.externalSessionId,
      sourceInstance: input.session.sourceInstance,
      title: input.session.title,
      projectId: input.session.projectId ?? '',
      projectDirectory: input.session.projectDirectory ?? '',
      parentSessionId: input.session.parentSessionId ?? '',
      createdAt: input.session.createdAt,
      updatedAt: input.session.updatedAt,
      outcome: input.session.outcome ?? '',
      model: input.session.model ?? null,
      agent: input.session.agent ?? '',
    },
    messages: input.messages.map((m) => ({
      id: m.id,
      kind: m.kind,
      timestamp: m.timestamp,
      text: m.text,
      finish: m.finish ?? '',
      error: m.error ?? null,
      shellCommand: m.shellCommand ?? '',
      shellOutput: m.shellOutput ?? '',
      shellExitCode: m.shellExitCode ?? null,
      model: m.model ?? null,
      agent: m.agent ?? '',
      fileReferences: m.fileReferences,
      tools: m.toolActivities.map((t) => ({
        id: t.id,
        name: t.name,
        state: t.state,
        args: t.args ?? null,
        output: t.output ?? '',
        error: t.error ?? '',
        command: t.command ?? '',
        exitCode: t.exitCode ?? null,
        fileReferences: t.fileReferences ?? [],
        timestamp: t.timestamp ?? '',
      })),
    })),
    pendingInboxItems: (input.pendingInboxItems ?? []).map((item) => ({
      id: item.id,
      kind: item.kind,
      timestamp: item.timestamp ?? '',
      text: item.text,
      delivery: item.delivery ?? '',
      fileReferences: item.fileReferences,
      metadata: item.metadata ?? null,
    })),
    inboxState: input.inboxState ?? 'unverified',
    transcriptCompleteness: input.transcriptCompleteness ?? 'unverified',
  };
  return crypto
    .createHash('sha256')
    .update(stableStringify(canonical))
    .digest('hex')
    .slice(0, 20);
}

/**
 * Normalizes a complete OpenCode session + message list into M31A's internal
 * external-transcript representation.
 *
 * - Rejects malformed or structurally incompatible payloads with actionable errors.
 * - Preserves chronological order and source IDs for deduplication.
 * - Excludes hidden model reasoning from prompt text.
 * - Redacts detected secrets before further persistence or model transmission.
 */
export function normalizeOpenCodeTranscript(
  rawSession: unknown,
  rawMessages: unknown,
  options: {
    sourceInstance: string;
    discoveryScope: OpenCodeDiscoveryScope;
    providerVersion?: string;
    snapshotTakenAt?: string;
    /** Raw pending inbox items; normalized and de-duplicated vs delivered IDs. */
    rawInboxItems?: unknown;
    /** Verified inbox state. Defaults to `unavailable` (never assumed empty). */
    inboxState?: ExternalInboxState;
    inboxError?: string;
    /** Delivered-transcript completeness. Defaults to `complete`. */
    transcriptCompleteness?: ExternalTranscriptCompleteness;
  },
): ExternalNormalizedTranscript {
  const snapshotTakenAt = options.snapshotTakenAt ?? new Date().toISOString();
  const sessionSummary = normalizeOpenCodeSessionSummary(rawSession, {
    sourceInstance: options.sourceInstance,
    discoveryScope: options.discoveryScope,
    fallbackTimestamp: snapshotTakenAt,
  });

  if (!Array.isArray(rawMessages)) {
    throw new OpenCodeTranscriptError(
      'INVALID_TRANSCRIPT',
      `OpenCode session ${sessionSummary.externalSessionId} messages payload must be an array.`,
    );
  }

  const warnings: string[] = [];
  const dedupedById = new Map<
    string,
    { message: ExternalMessage; originalIndex: number }
  >();

  for (let i = 0; i < rawMessages.length; i++) {
    const { message, warning } = normalizeSingleOpenCodeMessage(
      rawMessages[i],
      i,
      sessionSummary.createdAt,
    );
    if (warning) {
      warnings.push(warning);
    }
    // Keep latest snapshot of a given message ID while retaining original slot
    const prev = dedupedById.get(message.id);
    dedupedById.set(message.id, {
      message,
      originalIndex: prev ? prev.originalIndex : i,
    });
  }

  const sortedEntries = Array.from(dedupedById.values()).sort((a, b) => {
    const ta = Date.parse(a.message.timestamp);
    const tb = Date.parse(b.message.timestamp);
    if (!Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb) {
      return ta - tb;
    }
    return a.originalIndex - b.originalIndex;
  });

  const messages = sortedEntries.map((entry) => entry.message);
  const hasInterruptedTurn = Boolean(
    sessionSummary.hasInterruptedTurn ||
      messages.some((m) => m.isIncomplete || m.isStreaming),
  );
  const snapshotIsActive = Boolean(
    sessionSummary.isActive ||
      messages.some(
        (m) =>
          m.isStreaming ||
          m.toolActivities.some(
            (t) => t.state === 'running' || t.state === 'streaming',
          ),
      ),
  );

  const deliveredIds = new Set(messages.map((m) => m.id));
  const pendingInboxItems = normalizeOpenCodeInboxItems(
    options.rawInboxItems ?? [],
    deliveredIds,
  );
  const inboxState: ExternalInboxState = options.inboxState ?? 'unavailable';
  const transcriptCompleteness: ExternalTranscriptCompleteness =
    options.transcriptCompleteness ?? 'complete';
  if (transcriptCompleteness === 'truncated') {
    warnings.push(
      'Delivered OpenCode transcript is truncated by a pagination limit and is incomplete.',
    );
  } else if (transcriptCompleteness === 'pagination_failed') {
    warnings.push(
      'Delivered OpenCode transcript pagination failed; retrieved history is incomplete.',
    );
  }
  if (inboxState === 'unavailable' || inboxState === 'unsupported') {
    warnings.push(
      `Pending OpenCode inbox state is ${inboxState}; undelivered user requests may be missing.`,
    );
  }

  const transcriptFingerprint = computeTranscriptFingerprint({
    session: sessionSummary,
    messages,
    pendingInboxItems,
    inboxState,
    transcriptCompleteness,
  });

  return {
    provider: 'opencode',
    parserVersion: OPENCODE_PARSER_VERSION,
    ...(options.providerVersion
      ? { providerVersion: options.providerVersion }
      : {}),
    session: {
      ...sessionSummary,
      messageCount: messages.length,
      isActive: snapshotIsActive,
      hasInterruptedTurn,
      sourceFingerprint: transcriptFingerprint,
    },
    messages,
    pendingInboxItems,
    inboxState,
    ...(options.inboxError ? { inboxError: options.inboxError } : {}),
    transcriptCompleteness,
    snapshotTakenAt,
    snapshotIsActive,
    hasInterruptedTurn,
    sourceFingerprint: transcriptFingerprint,
    warnings,
  };
}
