import { describe, it, expect, beforeEach } from 'vitest';
import { DevTools } from './index.js';

describe('DevTools', () => {
  beforeEach(() => {
    // Reset singleton state via clear logs
    const dt = DevTools.getInstance() as unknown as {
      logs: unknown[];
      consoleLogs: unknown[];
    };
    dt.logs = [];
    dt.consoleLogs = [];
  });

  it('retains up to 200 network log entries instead of evicting at 10', () => {
    const dt = DevTools.getInstance();
    for (let i = 0; i < 205; i++) {
      dt.addInternalNetworkLog({
        id: `net-${i}`,
        url: `https://example.com/${i}`,
        method: 'GET',
      });
    }
    const logs = (dt as unknown as { logs: Array<{ id: string }> }).logs;
    expect(logs).toHaveLength(200);
    expect(logs[0]?.id).toBe('net-5');
    expect(logs[199]?.id).toBe('net-204');
  });

  it('preserves console log types', () => {
    const dt = DevTools.getInstance();
    dt.addInternalConsoleLog({ type: 'error', content: 'boom' }, 'sess-1');
    const consoleLogs = (
      dt as unknown as {
        consoleLogs: Array<{
          type: string;
          content: string;
          sessionId?: string;
        }>;
      }
    ).consoleLogs;
    expect(consoleLogs).toHaveLength(1);
    expect(consoleLogs[0]).toMatchObject({
      type: 'error',
      content: 'boom',
      sessionId: 'sess-1',
    });
  });
});
