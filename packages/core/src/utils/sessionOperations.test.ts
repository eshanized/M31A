import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import * as os from 'node:os';
import { loadConversationRecord } from '../services/chatRecordingService.js';
import {
  deleteSessionArtifactsAsync,
  deleteSubagentSessionDirAndArtifactsAsync,
  deleteStoredSession,
  updateStoredSessionHistoryMetadata,
  validateAndSanitizeSessionId,
} from './sessionOperations.js';

describe('sessionOperations', () => {
  let tempDir: string;
  let chatsDir: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    // Create a real temporary directory for each test
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'session-ops-test-'));
    chatsDir = path.join(tempDir, 'chats');
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    // Clean up the temporary directory
    if (tempDir) {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  describe('validateAndSanitizeSessionId', () => {
    it('should throw for empty or dangerous IDs', () => {
      expect(() => validateAndSanitizeSessionId('')).toThrow(
        'Invalid sessionId',
      );
      expect(() => validateAndSanitizeSessionId('.')).toThrow(
        'Invalid sessionId',
      );
      expect(() => validateAndSanitizeSessionId('..')).toThrow(
        'Invalid sessionId',
      );
    });

    it('should sanitize valid IDs', () => {
      expect(validateAndSanitizeSessionId('abc/def')).toBe('abc_def');
      expect(validateAndSanitizeSessionId('valid-id')).toBe('valid-id');
    });
  });

  describe('deleteSessionArtifactsAsync', () => {
    it('should delete logs and tool outputs', async () => {
      const sessionId = 'test-session';
      const logsDir = path.join(tempDir, 'logs');
      const toolOutputsDir = path.join(
        tempDir,
        'tool-outputs',
        `session-${sessionId}`,
      );
      const sessionDir = path.join(tempDir, sessionId);

      await fs.mkdir(logsDir, { recursive: true });
      await fs.mkdir(toolOutputsDir, { recursive: true });
      await fs.mkdir(sessionDir, { recursive: true });

      const logFile = path.join(logsDir, `session-${sessionId}.jsonl`);
      await fs.writeFile(logFile, '{}');

      // Verify files exist before call
      expect(await fs.stat(logFile)).toBeTruthy();
      expect(await fs.stat(toolOutputsDir)).toBeTruthy();
      expect(await fs.stat(sessionDir)).toBeTruthy();

      await deleteSessionArtifactsAsync(sessionId, tempDir);

      // Verify files are deleted
      await expect(fs.stat(logFile)).rejects.toThrow();
      await expect(fs.stat(toolOutputsDir)).rejects.toThrow();
      await expect(fs.stat(sessionDir)).rejects.toThrow();
    });

    it('should ignore ENOENT errors during deletion', async () => {
      // Don't create any files. Calling delete on non-existent files should not throw.
      await expect(
        deleteSessionArtifactsAsync('non-existent', tempDir),
      ).resolves.toBeUndefined();
    });
  });

  describe('deleteSubagentSessionDirAndArtifactsAsync', () => {
    it('should iterate subagent files and delete their artifacts', async () => {
      const parentSessionId = 'parent-123';
      const subDir = path.join(chatsDir, parentSessionId);
      await fs.mkdir(subDir, { recursive: true });

      await fs.writeFile(path.join(subDir, 'sub1.json'), '{}');
      await fs.writeFile(path.join(subDir, 'sub2.json'), '{}');

      const logsDir = path.join(tempDir, 'logs');
      await fs.mkdir(logsDir, { recursive: true });
      await fs.writeFile(path.join(logsDir, 'session-sub1.jsonl'), '{}');
      await fs.writeFile(path.join(logsDir, 'session-sub2.jsonl'), '{}');

      await deleteSubagentSessionDirAndArtifactsAsync(
        parentSessionId,
        chatsDir,
        tempDir,
      );

      // Verify subagent directory is deleted
      await expect(fs.stat(subDir)).rejects.toThrow();

      // Verify artifacts are deleted
      await expect(
        fs.stat(path.join(logsDir, 'session-sub1.jsonl')),
      ).rejects.toThrow();
      await expect(
        fs.stat(path.join(logsDir, 'session-sub2.jsonl')),
      ).rejects.toThrow();
    });

    it('should resolve for safe path even if input contains traversals (due to sanitization)', async () => {
      // Should sanitize '../unsafe' to '.._unsafe' and resolve (directory won't exist, so readdir returns [] naturally)
      await expect(
        deleteSubagentSessionDirAndArtifactsAsync(
          '../unsafe',
          chatsDir,
          tempDir,
        ),
      ).resolves.toBeUndefined();
    });

    it('should handle ENOENT for readdir gracefully', async () => {
      // Non-existent directory should not throw
      await expect(
        deleteSubagentSessionDirAndArtifactsAsync(
          'non-existent-parent',
          chatsDir,
          tempDir,
        ),
      ).resolves.toBeUndefined();
    });
  });
  describe('branch deletion safety', () => {
    it('prevents deleting a source session while a branch still references it', async () => {
      const rootSessionId = '12345678-1234-4234-8234-123456789abc';
      const branchSessionId = '87654321-1234-4234-8234-123456789abc';
      const rootFile = path.join(
        chatsDir,
        'session-20261204-1200-12345678.jsonl',
      );
      const branchFile = path.join(
        chatsDir,
        'session-20261204-1201-87654321.jsonl',
      );
      await fs.mkdir(chatsDir, { recursive: true });
      await fs.writeFile(
        rootFile,
        JSON.stringify({
          sessionId: rootSessionId,
          projectHash: 'project-hash',
        }) + '\n',
        'utf8',
      );
      await fs.writeFile(
        branchFile,
        [
          JSON.stringify({
            sessionId: branchSessionId,
            projectHash: 'project-hash',
            history: {
              branch: {
                version: 2,
                conversationId: rootSessionId,
                branchId: branchSessionId,
                name: 'Alternative',
                parentBranchId: rootSessionId,
                forkedFromMessageId: 'message-1',
              },
            },
          }),
          JSON.stringify({
            $historyEvent: {
              version: 2,
              id: 'event-1',
              type: 'branch.created',
              conversationId: rootSessionId,
              branchId: branchSessionId,
              timestamp: '2026-12-04T12:01:00.000Z',
            },
          }),
        ].join('\n') + '\n',
        'utf8',
      );

      const config = {
        storage: { getProjectTempDir: () => tempDir },
      } as unknown as import('../config/config.js').Config;

      await expect(deleteStoredSession(config, rootSessionId)).rejects.toThrow(
        'Delete dependent branches first',
      );
      await expect(fs.stat(rootFile)).resolves.toBeTruthy();
      await expect(fs.stat(branchFile)).resolves.toBeTruthy();
    });

    it('protects root sessions referenced by legacy pretty-printed JSON branches', async () => {
      const rootSessionId = '12345678-1234-4234-8234-123456789abc';
      const branchSessionId = '87654321-1234-4234-8234-123456789abc';
      const rootFile = path.join(
        chatsDir,
        'session-20261204-1200-12345678.jsonl',
      );
      const branchFile = path.join(
        chatsDir,
        'session-20261204-1201-87654321.json',
      );
      await fs.mkdir(chatsDir, { recursive: true });
      await fs.writeFile(
        rootFile,
        JSON.stringify({
          sessionId: rootSessionId,
          projectHash: 'project-hash',
        }) + '\n',
        'utf8',
      );
      await fs.writeFile(
        branchFile,
        JSON.stringify(
          {
            sessionId: branchSessionId,
            projectHash: 'project-hash',
            history: {
              branch: {
                version: 2,
                conversationId: rootSessionId,
                branchId: branchSessionId,
                name: 'Legacy alternative',
                parentBranchId: rootSessionId,
                forkedFromMessageId: 'legacy-message',
              },
            },
          },
          null,
          2,
        ),
        'utf8',
      );

      const config = {
        storage: { getProjectTempDir: () => tempDir },
      } as unknown as import('../config/config.js').Config;

      await expect(deleteStoredSession(config, rootSessionId)).rejects.toThrow(
        'Delete dependent branches first',
      );
      await expect(fs.stat(rootFile)).resolves.toBeTruthy();
      await expect(fs.stat(branchFile)).resolves.toBeTruthy();
    });

    it('allows deleting a leaf branch with no dependents', async () => {
      const branchSessionId = '87654321-1234-4234-8234-123456789abc';
      const branchFile = path.join(
        chatsDir,
        'session-20261204-1201-87654321.jsonl',
      );
      await fs.mkdir(chatsDir, { recursive: true });
      await fs.writeFile(
        branchFile,
        JSON.stringify({
          sessionId: branchSessionId,
          projectHash: 'project-hash',
        }) + '\n',
        'utf8',
      );

      const config = {
        storage: { getProjectTempDir: () => tempDir },
      } as unknown as import('../config/config.js').Config;

      await expect(
        deleteStoredSession(config, branchSessionId),
      ).resolves.toBeUndefined();
      await expect(fs.stat(branchFile)).rejects.toThrow();
    });
  });

  describe('updateStoredSessionHistoryMetadata', () => {
    it('persists pin, archive, and tags metadata without rewriting the transcript', async () => {
      const sessionId = '12345678-1234-4234-8234-123456789abc';
      const filePath = path.join(
        chatsDir,
        'session-20261204-1200-12345678.jsonl',
      );
      await fs.mkdir(chatsDir, { recursive: true });
      const originalMessage = {
        id: 'message-1',
        type: 'user',
        timestamp: '2026-12-04T12:00:00.000Z',
        content: 'Keep this conversation',
      };
      await fs.writeFile(
        filePath,
        [
          JSON.stringify({
            sessionId,
            projectHash: 'project-hash',
            startTime: '2026-12-04T12:00:00.000Z',
            lastUpdated: '2026-12-04T12:00:00.000Z',
          }),
          JSON.stringify(originalMessage),
        ].join('\n') + '\n',
        'utf8',
      );
      const config = {
        storage: { getProjectTempDir: () => tempDir },
      } as unknown as import('../config/config.js').Config;

      await expect(
        updateStoredSessionHistoryMetadata(config, sessionId, {
          pinned: true,
          tags: ['important', 'auth'],
        }),
      ).resolves.toBe(true);
      await expect(
        updateStoredSessionHistoryMetadata(config, sessionId, {
          pinned: false,
          archived: true,
        }),
      ).resolves.toBe(true);

      const loaded = await loadConversationRecord(filePath);
      expect(loaded?.messages).toEqual([originalMessage]);
      expect(loaded?.history).toEqual({
        pinned: false,
        archived: true,
        tags: ['important', 'auth'],
      });
      expect(loaded?.historyEvents).toHaveLength(2);
      expect(loaded?.historyEvents?.[1]).toEqual(
        expect.objectContaining({
          version: 2,
          type: 'session.metadata.updated',
          conversationId: sessionId,
          branchId: sessionId,
          metadata: {
            pinned: false,
            archived: true,
          },
        }),
      );
    });

    it('updates History V2 metadata in pretty-printed legacy JSON sessions', async () => {
      const sessionId = '12345678-1234-4234-8234-123456789abc';
      const filePath = path.join(
        chatsDir,
        'session-20261204-1200-12345678.json',
      );
      await fs.mkdir(chatsDir, { recursive: true });
      const originalMessage = {
        id: 'legacy-message',
        type: 'user',
        timestamp: '2026-12-04T12:00:00.000Z',
        content: 'A legacy conversation',
      };
      await fs.writeFile(
        filePath,
        JSON.stringify(
          {
            sessionId,
            projectHash: 'project-hash',
            startTime: '2026-12-04T12:00:00.000Z',
            lastUpdated: '2026-12-04T12:00:00.000Z',
            messages: [originalMessage],
          },
          null,
          2,
        ),
        'utf8',
      );
      const config = {
        storage: { getProjectTempDir: () => tempDir },
      } as unknown as import('../config/config.js').Config;

      await expect(
        updateStoredSessionHistoryMetadata(config, sessionId, {
          pinned: true,
          tags: ['legacy'],
        }),
      ).resolves.toBe(true);

      const raw = JSON.parse(await fs.readFile(filePath, 'utf8')) as {
        messages: unknown[];
        historyEvents: Array<{ type: string }>;
      };
      const loaded = await loadConversationRecord(filePath);
      expect(raw.messages).toEqual([originalMessage]);
      expect(raw.historyEvents).toHaveLength(1);
      expect(raw.historyEvents[0]?.type).toBe('session.metadata.updated');
      expect(loaded?.history).toEqual({ pinned: true, tags: ['legacy'] });
      expect(loaded?.messages).toEqual([originalMessage]);
    });

    it('updates both legacy JSON and migrated JSONL files when both exist for the same session', async () => {
      const sessionId = '12345678-1234-4234-8234-123456789abc';
      const legacyPath = path.join(
        chatsDir,
        'session-20261204-1200-12345678.json',
      );
      const migratedPath = legacyPath + 'l';
      await fs.mkdir(chatsDir, { recursive: true });
      const originalMessage = {
        id: 'legacy-message',
        type: 'user',
        timestamp: '2026-12-04T12:00:00.000Z',
        content: 'Initial prompt',
      };
      const resumedMessage = {
        id: 'resumed-message',
        type: 'm31a',
        timestamp: '2026-12-04T12:05:00.000Z',
        content: 'Follow-up after migration',
      };
      await fs.writeFile(
        legacyPath,
        JSON.stringify(
          {
            sessionId,
            projectHash: 'project-hash',
            startTime: '2026-12-04T12:00:00.000Z',
            lastUpdated: '2026-12-04T12:00:00.000Z',
            messages: [originalMessage],
          },
          null,
          2,
        ),
        'utf8',
      );
      await fs.writeFile(
        migratedPath,
        [
          JSON.stringify({
            sessionId,
            projectHash: 'project-hash',
            startTime: '2026-12-04T12:00:00.000Z',
            lastUpdated: '2026-12-04T12:05:00.000Z',
          }),
          JSON.stringify(originalMessage),
          JSON.stringify(resumedMessage),
        ].join('\n') + '\n',
        'utf8',
      );

      const config = {
        storage: { getProjectTempDir: () => tempDir },
      } as unknown as import('../config/config.js').Config;

      await expect(
        updateStoredSessionHistoryMetadata(config, sessionId, {
          pinned: true,
          tags: ['synced'],
        }),
      ).resolves.toBe(true);

      const loadedLegacy = await loadConversationRecord(legacyPath);
      const loadedMigrated = await loadConversationRecord(migratedPath);
      expect(loadedLegacy?.history).toEqual({
        pinned: true,
        tags: ['synced'],
      });
      expect(loadedMigrated?.history).toEqual({
        pinned: true,
        tags: ['synced'],
      });
      expect(loadedMigrated?.messages).toEqual([
        originalMessage,
        resumedMessage,
      ]);
    });

    it('returns false when the requested session does not exist', async () => {
      const config = {
        storage: { getProjectTempDir: () => tempDir },
      } as unknown as import('../config/config.js').Config;

      // Missing chats directory should also return false gracefully.
      await expect(
        updateStoredSessionHistoryMetadata(
          config,
          '12345678-1234-4234-8234-123456789abc',
          { pinned: true },
        ),
      ).resolves.toBe(false);

      await fs.mkdir(chatsDir, { recursive: true });

      await expect(
        updateStoredSessionHistoryMetadata(
          config,
          '12345678-1234-4234-8234-123456789abc',
          { pinned: true },
        ),
      ).resolves.toBe(false);
    });
  });
});
