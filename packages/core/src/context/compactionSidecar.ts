import { createHash, timingSafeEqual } from 'node:crypto';
import * as fsPromises from 'node:fs/promises';
import path from 'node:path';

/**
 * AC-7: hash-validated compaction sidecars.
 *
 * A sidecar records which source-message prefix was compacted and what the
 * compacted transcript is. Its SHA-256 fingerprint deliberately ignores the
 * volatile transport envelope (`id`/`ts` on message-like objects) and the
 * `updated_at` write timestamp, so semantically identical state validates
 * across restarts. Any durable field change invalidates the sidecar.
 */

export const COMPACTION_STATE_VERSION = 1;
export const SIDECAR_HASH_PREFIX = 'sha256:';
export const SOURCE_PREFIX_NAMESPACE = 'm31a-compaction-source-v1\n';
export const SIDECAR_HASH_NAMESPACE = 'm31a-compaction-sidecar-v1\n';

export interface MessageLike {
  role: string;
  content: unknown;
  [key: string]: unknown;
}

export interface CompactionState {
  version: typeof COMPACTION_STATE_VERSION;
  updated_at: string;
  source_message_count: number;
  source_prefix_hash: string;
  source_last_message_key?: string;
  messages: MessageLike[];
  conversation_id?: string;
  system_prompt?: string;
}

export interface CompactionSidecar {
  version: typeof COMPACTION_STATE_VERSION;
  state: CompactionState;
  hash: string;
}

export class CompactionSidecarError extends Error {
  override readonly name = 'CompactionSidecarError';

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isMessageLike(value: unknown): value is MessageLike {
  return isRecord(value) && isString(value['role']) && 'content' in value;
}

/**
 * Canonicalize a value with sorted object keys. Message-like objects drop
 * `id` and `ts` at their own level; nested tool-call ids inside content are
 * durable and are intentionally kept.
 */
export function canonicalizeForHash(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeForHash(item));
  }
  if (!isRecord(value)) {
    return value;
  }
  const isMessage = isMessageLike(value);
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) {
    if (isMessage && (key === 'id' || key === 'ts')) {
      continue;
    }
    result[key] = canonicalizeForHash(value[key]);
  }
  return result;
}

function cloneMessages(messages: readonly MessageLike[]): MessageLike[] {
  return structuredClone([...messages]);
}

function messageBoundaryKey(message: MessageLike | undefined): string {
  if (!message) {
    return '';
  }
  return `content:${message.role}:${JSON.stringify(canonicalizeForHash(message.content))}`;
}

function sha256Hex(parts: readonly string[]): string {
  const hash = createHash('sha256');
  for (const part of parts) {
    hash.update(part);
  }
  return `${SIDECAR_HASH_PREFIX}${hash.digest('hex')}`;
}

/** Stable fingerprint of a source-message prefix (id/ts excluded). */
export function sourcePrefixHash(
  messages: readonly MessageLike[],
  count: number = messages.length,
): string {
  const bounded = Math.max(0, Math.min(count, messages.length));
  const parts = [SOURCE_PREFIX_NAMESPACE, `${bounded}\n`];
  for (const message of messages.slice(0, bounded)) {
    parts.push(`${JSON.stringify(canonicalizeForHash(message))}\n`);
  }
  return sha256Hex(parts);
}

/** Integrity hash of everything in the state except the write timestamp. */
export function computeSidecarHash(state: CompactionState): string {
  const hashInput = canonicalizeForHash({
    version: state.version,
    conversation_id: state.conversation_id ?? null,
    source_message_count: state.source_message_count,
    source_prefix_hash: state.source_prefix_hash,
    source_last_message_key: state.source_last_message_key ?? null,
    messages: state.messages,
    system_prompt: state.system_prompt ?? null,
  });
  return sha256Hex([SIDECAR_HASH_NAMESPACE, `${JSON.stringify(hashInput)}\n`]);
}

export interface CreateSidecarInput {
  sourceMessages: readonly MessageLike[];
  compactedMessages: readonly MessageLike[];
  conversationId?: string;
  systemPrompt?: string;
  updatedAt?: string;
}

export function createCompactionSidecar(
  input: CreateSidecarInput,
): CompactionSidecar {
  const state: CompactionState = {
    version: COMPACTION_STATE_VERSION,
    updated_at: input.updatedAt ?? new Date().toISOString(),
    source_message_count: input.sourceMessages.length,
    source_prefix_hash: sourcePrefixHash(input.sourceMessages),
    source_last_message_key:
      messageBoundaryKey(input.sourceMessages.at(-1)) || undefined,
    messages: cloneMessages(input.compactedMessages),
    ...(input.conversationId?.trim()
      ? { conversation_id: input.conversationId.trim() }
      : {}),
    ...(input.systemPrompt !== undefined
      ? { system_prompt: input.systemPrompt }
      : {}),
  };
  // Avoid storing an explicit `undefined` key that would differ after JSON round-trip.
  if (state.source_last_message_key === undefined) {
    delete state.source_last_message_key;
  }
  return {
    version: COMPACTION_STATE_VERSION,
    state,
    hash: computeSidecarHash(state),
  };
}

function hashesEqual(expected: string, actual: string): boolean {
  const left = Buffer.from(expected);
  const right = Buffer.from(actual);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Validate shape and integrity. Throws on any stale or tampered sidecar. */
export function validateCompactionSidecar(value: unknown): CompactionSidecar {
  if (!isRecord(value)) {
    throw new CompactionSidecarError('Compaction sidecar must be an object');
  }
  if (value['version'] !== COMPACTION_STATE_VERSION) {
    throw new CompactionSidecarError('Unsupported compaction sidecar version');
  }
  const state = value['state'];
  if (!isRecord(state)) {
    throw new CompactionSidecarError(
      'Compaction sidecar state must be an object',
    );
  }
  if (state['version'] !== COMPACTION_STATE_VERSION) {
    throw new CompactionSidecarError('Unsupported compaction state version');
  }
  if (!isString(state['updated_at']) || !state['updated_at']) {
    throw new CompactionSidecarError('Compaction state updated_at is missing');
  }
  const count = state['source_message_count'];
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) {
    throw new CompactionSidecarError('Invalid source_message_count');
  }
  const prefixHash = state['source_prefix_hash'];
  if (
    typeof prefixHash !== 'string' ||
    !/^sha256:[0-9a-f]{64}$/.test(prefixHash)
  ) {
    throw new CompactionSidecarError('Invalid source_prefix_hash');
  }
  if (
    !Array.isArray(state['messages']) ||
    !state['messages'].every(isMessageLike)
  ) {
    throw new CompactionSidecarError('Compaction messages are malformed');
  }
  if (
    state['conversation_id'] !== undefined &&
    !isString(state['conversation_id'])
  ) {
    throw new CompactionSidecarError('Invalid conversation_id');
  }
  if (
    state['system_prompt'] !== undefined &&
    !isString(state['system_prompt'])
  ) {
    throw new CompactionSidecarError('Invalid system_prompt');
  }
  if (
    state['source_last_message_key'] !== undefined &&
    !isString(state['source_last_message_key'])
  ) {
    throw new CompactionSidecarError('Invalid source_last_message_key');
  }

  // All durable fields were validated above; the remaining fields are opaque.
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
  const typedState = state as unknown as CompactionState;
  const expectedHash = computeSidecarHash(typedState);
  const storedHash = value['hash'];
  if (
    typeof storedHash !== 'string' ||
    !hashesEqual(expectedHash, storedHash)
  ) {
    throw new CompactionSidecarError('Compaction sidecar hash mismatch');
  }
  return {
    version: COMPACTION_STATE_VERSION,
    state: typedState,
    hash: storedHash,
  };
}

export function isCompactionSidecarValid(value: unknown): boolean {
  try {
    validateCompactionSidecar(value);
    return true;
  } catch {
    return false;
  }
}

export function parseCompactionSidecar(text: string): CompactionSidecar {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new CompactionSidecarError('Compaction sidecar is not valid JSON', {
      cause: error,
    });
  }
  return validateCompactionSidecar(value);
}

/** Write a validated sidecar as deterministic, pretty-printed JSON. */
export async function persistCompactionSidecar(
  filePath: string,
  sidecar: CompactionSidecar,
): Promise<void> {
  validateCompactionSidecar(sidecar);
  await fsPromises.mkdir(path.dirname(filePath), { recursive: true });
  await fsPromises.writeFile(
    filePath,
    `${JSON.stringify(sidecar, null, 2)}\n`,
    'utf8',
  );
}

/** Read, parse and validate a sidecar. Stale/tampered files are rejected. */
export async function loadCompactionSidecar(
  filePath: string,
): Promise<CompactionSidecar> {
  let text: string;
  try {
    text = await fsPromises.readFile(filePath, 'utf8');
  } catch (error) {
    throw new CompactionSidecarError('Unable to read compaction sidecar', {
      cause: error,
    });
  }
  return parseCompactionSidecar(text);
}

/**
 * Project validated compacted messages over the part of the source transcript
 * that was not compacted. Returns `undefined` when the source prefix changed,
 * so callers can discard the stale sidecar and compact again.
 */
export function projectCompactionSidecar(
  sidecar: CompactionSidecar,
  sourceMessages: readonly MessageLike[],
): MessageLike[] | undefined {
  const validated = validateCompactionSidecar(sidecar);
  const count = validated.state.source_message_count;
  if (count > sourceMessages.length) {
    return undefined;
  }
  if (
    sourcePrefixHash(sourceMessages, count) !==
    validated.state.source_prefix_hash
  ) {
    return undefined;
  }
  return [
    ...cloneMessages(validated.state.messages),
    ...cloneMessages(sourceMessages.slice(count)),
  ];
}
