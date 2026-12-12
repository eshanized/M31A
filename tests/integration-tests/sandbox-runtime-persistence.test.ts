import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { TestRig } from './test-helper.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function findSessionFiles(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      // In-container runs as root can leave subdirectories (e.g. logs/)
      // unreadable by the host test user; they cannot contain chats.
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (
        entry.name.startsWith('session-') &&
        entry.name.endsWith('.jsonl') &&
        path.basename(dir) === 'chats'
      ) {
        found.push(full);
      }
    }
  };
  walk(root);
  return found;
}

/**
 * Issue #179: Docker/Podman sandboxing must preserve M31A runtime state
 * across separate CLI invocations. Each `rig.run` below is a separate
 * launcher invocation; under `M31A_SANDBOX=docker|podman` each one starts
 * (and removes) its own container, so the second invocation can only
 * resume the first session if the persistent runtime mount survived the
 * first container's exit.
 */
describe('sandbox-runtime-persistence', () => {
  let rig: TestRig;

  beforeEach(() => {
    rig = new TestRig();
  });

  afterEach(async () => await rig.cleanup());

  it('resumes the previous session in a new invocation instead of creating a new one', async () => {
    const responsesPath = path.join(
      __dirname,
      'sandbox-runtime-persistence.responses',
    );
    await rig.setup('sandbox runtime persistence', {
      fakeResponsesPath: responsesPath,
    });

    // 1. First invocation creates a session.
    await rig.run({
      args: 'hello-runtime-179',
    });

    // 2. Second invocation (new container under Docker/Podman) resumes it.
    const result = await rig.run({
      args: ['--resume', 'latest', 'continue-runtime-179'],
    });

    expect(result).toContain('Session started');

    // Both turns must live in a single persisted session file under the
    // rig home directory. A fresh fallback session (the pre-fix Docker
    // behavior) would leave either zero files (deleted temp mount) or two
    // single-turn files, and the first turn would be lost.
    expect(rig.homeDir).not.toBeNull();
    const sessionFiles = findSessionFiles(rig.homeDir!);
    expect(sessionFiles).toHaveLength(1);
    // Under a container sandbox the transcript can only persist if it was
    // written through the mounted runtime directory on the host.
    const sandboxEnv = process.env['M31A_SANDBOX'];
    if (sandboxEnv === 'docker' || sandboxEnv === 'podman') {
      expect(sessionFiles[0]).toContain(
        `${path.sep}sandbox-runtime${path.sep}`,
      );
    }
    const transcript = fs.readFileSync(sessionFiles[0], 'utf-8');
    expect(transcript).toContain('hello-runtime-179');
    expect(transcript).toContain('continue-runtime-179');
  });
});
