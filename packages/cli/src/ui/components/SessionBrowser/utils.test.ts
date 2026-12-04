import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  sortSessions,
  findTextMatches,
  filterSessions,
  parseFtsSnippet,
  reconcileSessionSelectionAfterUpdate,
  searchSessionsWithFts,
} from './utils.js';
import type { SessionInfo } from '../../../utils/sessionUtils.js';

const getBuiltinModule = (
  process as NodeJS.Process & {
    getBuiltinModule?: (name: string) => unknown;
  }
).getBuiltinModule;
const itFts =
  typeof getBuiltinModule === 'function' &&
  getBuiltinModule('node:sqlite') !== undefined
    ? it
    : it.skip;

describe('parseFtsSnippet', () => {
  it('preserves FTS-highlighted match text and surrounding context', () => {
    expect(parseFtsSnippet('... updated [token] rotation ...')).toEqual([
      {
        before: '... updated ',
        match: 'token',
        after: ' rotation ...',
        role: 'assistant',
      },
    ]);
  });

  it('attributes FTS snippets to the role of the matching message', () => {
    expect(parseFtsSnippet('... [user phrase] ...', 'user')[0]?.role).toBe(
      'user',
    );
    expect(
      parseFtsSnippet('... [assistant phrase] ...', 'assistant')[0]?.role,
    ).toBe('assistant');
    expect(parseFtsSnippet('summary match', 'summary')[0]?.role).toBe(
      'summary',
    );
    expect(parseFtsSnippet('mixed speaker match', 'mixed')[0]?.role).toBe(
      'mixed',
    );
  });

  it('returns the snippet as context when FTS provides no highlight markers', () => {
    expect(parseFtsSnippet('metadata-only match', 'summary')).toEqual([
      {
        before: '',
        match: 'metadata-only match',
        after: '',
        role: 'summary',
      },
    ]);
  });
});

describe('reconcileSessionSelectionAfterUpdate', () => {
  const makeSession = (
    id: string,
    lastUpdated: string,
    history?: SessionInfo['history'],
  ): SessionInfo => ({
    id,
    file: id,
    fileName: id + '.jsonl',
    startTime: lastUpdated,
    lastUpdated,
    messageCount: 1,
    displayName: id,
    firstUserMessage: id,
    isCurrentSession: false,
    index: 0,
    history,
  });

  it('keeps the selected session focused when pinning moves it to the top', () => {
    const sessions = [
      makeSession('newest', '2026-12-04T12:00:00.000Z'),
      makeSession('selected', '2026-12-03T12:00:00.000Z'),
      makeSession('oldest', '2026-12-02T12:00:00.000Z'),
    ];
    sessions[1] = { ...sessions[1]!, history: { pinned: true } };

    expect(
      reconcileSessionSelectionAfterUpdate({
        sessions,
        selectedSessionId: 'selected',
        previousIndex: 1,
        previousScrollOffset: 0,
        showArchived: false,
        searchQuery: '',
        sortOrder: 'date',
        sortReverse: false,
      }),
    ).toEqual({ activeIndex: 0, scrollOffset: 0 });
  });

  it('selects the nearest remaining row when archiving removes the selection', () => {
    const sessions = [
      makeSession('newest', '2026-12-04T12:00:00.000Z'),
      makeSession('selected', '2026-12-03T12:00:00.000Z', { archived: true }),
      makeSession('oldest', '2026-12-02T12:00:00.000Z'),
    ];

    expect(
      reconcileSessionSelectionAfterUpdate({
        sessions,
        selectedSessionId: 'selected',
        previousIndex: 1,
        previousScrollOffset: 0,
        showArchived: false,
        searchQuery: '',
        sortOrder: 'date',
        sortReverse: false,
      }),
    ).toEqual({ activeIndex: 1, scrollOffset: 0 });
  });
});

describe('SessionBrowser utils', () => {
  const createTestSession = (overrides: Partial<SessionInfo>): SessionInfo => ({
    id: 'test-id',
    file: 'test-file',
    fileName: 'test-file.json',
    startTime: '2025-01-01T10:00:00Z',
    lastUpdated: '2025-01-01T10:00:00Z',
    messageCount: 1,
    displayName: 'Test Session',
    firstUserMessage: 'Hello',
    isCurrentSession: false,
    index: 0,
    ...overrides,
  });

  describe('sortSessions', () => {
    it('sorts by date ascending/descending', () => {
      const older = createTestSession({
        id: '1',
        lastUpdated: '2025-01-01T10:00:00Z',
      });
      const newer = createTestSession({
        id: '2',
        lastUpdated: '2025-01-02T10:00:00Z',
      });

      const desc = sortSessions([older, newer], 'date', false);
      expect(desc[0].id).toBe('2');

      const asc = sortSessions([older, newer], 'date', true);
      expect(asc[0].id).toBe('1');
    });

    it('sorts by message count ascending/descending', () => {
      const more = createTestSession({ id: '1', messageCount: 10 });
      const less = createTestSession({ id: '2', messageCount: 2 });

      const desc = sortSessions([more, less], 'messages', false);
      expect(desc[0].id).toBe('1');

      const asc = sortSessions([more, less], 'messages', true);
      expect(asc[0].id).toBe('2');
    });

    it('sorts by name ascending/descending', () => {
      const apple = createTestSession({ id: '1', displayName: 'Apple' });
      const banana = createTestSession({ id: '2', displayName: 'Banana' });

      const asc = sortSessions([apple, banana], 'name', true);
      expect(asc[0].id).toBe('2'); // Reversed alpha

      const desc = sortSessions([apple, banana], 'name', false);
      expect(desc[0].id).toBe('1');
    });
  });

  describe('findTextMatches', () => {
    it('returns empty array if query is practically empty', () => {
      expect(
        findTextMatches([{ role: 'user', content: 'hello world' }], '   '),
      ).toEqual([]);
    });

    it('finds simple matches with surrounding context', () => {
      const messages: Array<{ role: 'user' | 'assistant'; content: string }> = [
        { role: 'user', content: 'What is the capital of France?' },
      ];

      const matches = findTextMatches(messages, 'capital');
      expect(matches.length).toBe(1);
      expect(matches[0].match).toBe('capital');
      expect(matches[0].before.endsWith('the ')).toBe(true);
      expect(matches[0].after.startsWith(' of')).toBe(true);
      expect(matches[0].role).toBe('user');
    });

    it('finds multiple matches in a single message', () => {
      const messages: Array<{ role: 'user' | 'assistant'; content: string }> = [
        { role: 'user', content: 'test here test there' },
      ];

      const matches = findTextMatches(messages, 'test');
      expect(matches.length).toBe(2);
    });

    it('finds non-ASCII Unicode matches', () => {
      const messages: Array<{ role: 'user' | 'assistant'; content: string }> = [
        { role: 'user', content: '请帮我修复登录问题，谢谢' },
      ];

      const matches = findTextMatches(messages, '登录');
      expect(matches.length).toBe(1);
      expect(matches[0].match).toBe('登录');
      expect(matches[0].before.endsWith('修复')).toBe(true);
      expect(matches[0].after.startsWith('问题')).toBe(true);
    });
  });

  describe('filterSessions', () => {
    it('returns all sessions when query is blank and clears existing snippets', () => {
      const sessions = [createTestSession({ id: '1', matchCount: 5 })];

      const result = filterSessions(sessions, '  ');
      expect(result.length).toBe(1);
      expect(result[0].matchCount).toBeUndefined();
    });

    it('filters by displayName', () => {
      const session1 = createTestSession({
        id: '1',
        displayName: 'Cats and Dogs',
      });
      const session2 = createTestSession({ id: '2', displayName: 'Fish' });

      const result = filterSessions([session1, session2], 'cat');
      expect(result.length).toBe(1);
      expect(result[0].id).toBe('1');
    });

    it('populates match snippets if it matches content inside messages array', () => {
      const sessionWithMessages = createTestSession({
        id: '1',
        displayName: 'Unrelated Title',
        fullContent: 'This mentions a giraffe',
        messages: [{ role: 'user', content: 'This mentions a giraffe' }],
      });

      const result = filterSessions([sessionWithMessages], 'giraffe');
      expect(result.length).toBe(1);
      expect(result[0].matchCount).toBe(1);
      expect(result[0].matchSnippets?.[0].match).toBe('giraffe');
    });
  });

  describe('searchSessionsWithFts', () => {
    itFts(
      'indexes session files and returns FTS5 hits for browser queries',
      async () => {
        const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'm31a-sb-fts-'));
        try {
          const chatsDir = path.join(tmpDir, 'chats');
          await fs.mkdir(chatsDir, { recursive: true });
          await fs.writeFile(
            path.join(chatsDir, 'session-sb-1.json'),
            JSON.stringify({
              sessionId: 'session-sb-1',
              summary: 'Fix FTS5 browser search',
              lastUpdated: '2026-11-28T05:00:00Z',
              messages: [
                { type: 'user', content: 'Implement SQLite FTS5 query' },
              ],
            }),
            'utf-8',
          );

          const hits = await searchSessionsWithFts(chatsDir, 'SQLite FTS5', {
            dbPath: ':memory:',
          });
          expect(hits).toHaveLength(1);
          expect(hits[0]?.sessionId).toBe('session-sb-1');
        } finally {
          await fs.rm(tmpDir, { recursive: true, force: true });
        }
      },
    );
  });
});
