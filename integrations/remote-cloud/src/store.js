import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const DEFAULT_MAX_PROCESSED_UPDATES = 2000;
const DEFAULT_MAX_TASK_REFS = 2000;

function sha256Hex(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function safeHashEquals(hexA, hexB) {
  const bufA = Buffer.from(hexA, 'utf8');
  const bufB = Buffer.from(hexB, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

function writeJsonAtomic(filePath, payload) {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(tempPath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  renameSync(tempPath, filePath);
  try {
    chmodSync(filePath, 0o600);
  } catch {
    // Ignore non-POSIX filesystems
  }
}

function emptyState() {
  return {
    version: 1,
    tunnels: {},
    pairedUsers: {},
    processedUpdates: {},
    taskRefs: {},
  };
}

export class RemoteCloudStore {
  constructor(dataDir, options = {}) {
    this.dataDir = resolve(dataDir);
    this.statePath = join(this.dataDir, 'cloud-state.json');
    this.maxProcessedUpdates =
      options.maxProcessedUpdates ?? DEFAULT_MAX_PROCESSED_UPDATES;
    this.maxTaskRefs = options.maxTaskRefs ?? DEFAULT_MAX_TASK_REFS;
    this.state = this.loadState();
  }

  loadState() {
    if (!existsSync(this.statePath)) {
      return emptyState();
    }
    try {
      const parsed = JSON.parse(readFileSync(this.statePath, 'utf8'));
      if (!parsed || typeof parsed !== 'object') {
        return emptyState();
      }
      return {
        version: 1,
        tunnels:
          parsed.tunnels && typeof parsed.tunnels === 'object'
            ? parsed.tunnels
            : {},
        pairedUsers:
          parsed.pairedUsers && typeof parsed.pairedUsers === 'object'
            ? parsed.pairedUsers
            : {},
        processedUpdates:
          parsed.processedUpdates && typeof parsed.processedUpdates === 'object'
            ? parsed.processedUpdates
            : {},
        taskRefs:
          parsed.taskRefs && typeof parsed.taskRefs === 'object'
            ? parsed.taskRefs
            : {},
      };
    } catch {
      return emptyState();
    }
  }

  saveState() {
    writeJsonAtomic(this.statePath, this.state);
  }

  authenticateTunnel(gatewayId, tunnelSecret, now = Date.now()) {
    if (
      typeof gatewayId !== 'string' ||
      !/^gw_[a-zA-Z0-9_-]{8,64}$/.test(gatewayId)
    ) {
      return { ok: false, reason: 'Invalid gateway identifier format.' };
    }
    if (typeof tunnelSecret !== 'string' || tunnelSecret.length < 16) {
      return { ok: false, reason: 'Invalid tunnel secret.' };
    }

    const secretHash = sha256Hex(tunnelSecret);
    const existing = this.state.tunnels[gatewayId];
    if (existing) {
      if (!safeHashEquals(existing.tunnelSecretHash, secretHash)) {
        return {
          ok: false,
          reason: 'Tunnel secret does not match registered gateway.',
        };
      }
      existing.lastSeenAt = now;
      this.saveState();
      return { ok: true, registered: false };
    }

    this.state.tunnels[gatewayId] = {
      gatewayId,
      tunnelSecretHash: secretHash,
      createdAt: now,
      lastSeenAt: now,
    };
    this.saveState();
    return { ok: true, registered: true };
  }

  isDuplicateUpdate(updateId) {
    if (typeof updateId !== 'number') {
      return false;
    }
    return Boolean(this.state.processedUpdates[String(updateId)]);
  }

  markUpdateProcessed(updateId, telegramUserId, kind, now = Date.now()) {
    if (typeof updateId !== 'number') {
      return;
    }
    this.state.processedUpdates[String(updateId)] = {
      updateId,
      telegramUserId,
      kind,
      createdAt: now,
    };
    const keys = Object.keys(this.state.processedUpdates);
    if (keys.length > this.maxProcessedUpdates) {
      const toDrop = keys.length - this.maxProcessedUpdates;
      for (let i = 0; i < toDrop; i += 1) {
        delete this.state.processedUpdates[keys[i]];
      }
    }
    this.saveState();
  }

  getPairedUser(telegramUserId) {
    return this.state.pairedUsers[String(telegramUserId)];
  }

  upsertPairedUser(record) {
    const key = String(record.telegramUserId);
    const existing = this.state.pairedUsers[key];
    this.state.pairedUsers[key] = {
      ...existing,
      ...record,
    };
    this.saveState();
    return this.state.pairedUsers[key];
  }

  deletePairedUser(telegramUserId) {
    const key = String(telegramUserId);
    if (!this.state.pairedUsers[key]) {
      return false;
    }
    delete this.state.pairedUsers[key];
    this.saveState();
    return true;
  }

  isChatAuthorizedForGateway(gatewayId, chatId) {
    for (const user of Object.values(this.state.pairedUsers)) {
      if (user.gatewayId === gatewayId && user.chatId === chatId) {
        return true;
      }
    }
    return false;
  }

  listPairedCount() {
    return Object.keys(this.state.pairedUsers).length;
  }

  upsertTaskRef(taskRef) {
    this.state.taskRefs[taskRef.taskId] = taskRef;
    const keys = Object.keys(this.state.taskRefs);
    if (keys.length > this.maxTaskRefs) {
      const toDrop = keys.length - this.maxTaskRefs;
      for (let i = 0; i < toDrop; i += 1) {
        delete this.state.taskRefs[keys[i]];
      }
    }
    this.saveState();
  }
}
