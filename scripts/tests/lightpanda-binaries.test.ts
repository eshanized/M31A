import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  bundledLightpandaBinaryName,
  downloadLightpandaBinary,
  ensureHostLightpandaBinary,
  getLightpandaTarget,
  LIGHTPANDA_TARGETS,
  LIGHTPANDA_VERSION,
  lightpandaReleaseUrl,
  sha256File,
} from '../download-lightpanda-binaries.mjs';

function sha256Of(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

const silentLogger = { log: vi.fn(), warn: vi.fn() };

describe('Lightpanda binary targets', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const d of tempDirs.splice(0)) {
      rmSync(d, { recursive: true, force: true });
    }
    vi.clearAllMocks();
  });

  function makeTempDir() {
    const dir = mkdtempSync(join(tmpdir(), 'm31a-lp-bin-'));
    tempDirs.push(dir);
    return dir;
  }

  it('pins raw upstream assets with SHA-256 digests for linux/darwin x64+arm64 only', () => {
    expect(LIGHTPANDA_VERSION).toBe('1.0.7');
    expect(LIGHTPANDA_TARGETS).toHaveLength(4);
    for (const target of LIGHTPANDA_TARGETS) {
      expect(target.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(target.binaryName).toBe(
        `lightpanda-${target.platform}-${target.arch}`,
      );
      expect(target.asset).toMatch(/^lightpanda-/);
    }
    expect(getLightpandaTarget('linux', 'x64')?.asset).toBe(
      'lightpanda-x86_64-linux',
    );
    expect(getLightpandaTarget('darwin', 'arm64')?.asset).toBe(
      'lightpanda-aarch64-macos',
    );
    expect(getLightpandaTarget('win32', 'x64')).toBeNull();
    expect(getLightpandaTarget('linux', 'ia32')).toBeNull();
    expect(bundledLightpandaBinaryName('linux', 'arm64')).toBe(
      'lightpanda-linux-arm64',
    );
    expect(bundledLightpandaBinaryName('win32', 'x64')).toBeNull();
    expect(lightpandaReleaseUrl('lightpanda-x86_64-linux')).toBe(
      `https://github.com/lightpanda-io/browser/releases/download/${LIGHTPANDA_VERSION}/lightpanda-x86_64-linux`,
    );
  });

  it('downloads, verifies SHA-256, marks executable, and caches verified files', async () => {
    const vendorDir = makeTempDir();
    const payload = 'fake-lightpanda-binary';
    const target = {
      platform: 'linux',
      arch: 'x64',
      asset: 'lightpanda-x86_64-linux',
      sha256: sha256Of(payload),
      binaryName: 'lightpanda-linux-x64',
    };
    const fetchImpl = vi.fn(
      async () => new Response(new Blob([payload]).stream()),
    );

    const first = await downloadLightpandaBinary({
      target,
      vendorDir,
      fetchImpl,
      logger: silentLogger,
    });
    expect(first.downloaded).toBe(true);
    expect(readFileSync(first.path, 'utf8')).toBe(payload);
    await expect(sha256File(first.path)).resolves.toBe(target.sha256);

    const second = await downloadLightpandaBinary({
      target,
      vendorDir,
      fetchImpl,
      logger: silentLogger,
    });
    expect(second.downloaded).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('re-downloads when an existing vendor file fails checksum verification', async () => {
    const vendorDir = makeTempDir();
    const payload = 'fresh-binary';
    const target = {
      platform: 'linux',
      arch: 'x64',
      asset: 'lightpanda-x86_64-linux',
      sha256: sha256Of(payload),
      binaryName: 'lightpanda-linux-x64',
    };
    writeFileSync(join(vendorDir, target.binaryName), 'stale-binary');
    const fetchImpl = vi.fn(
      async () => new Response(new Blob([payload]).stream()),
    );

    const result = await downloadLightpandaBinary({
      target,
      vendorDir,
      fetchImpl,
      logger: silentLogger,
    });
    expect(result.downloaded).toBe(true);
    expect(readFileSync(result.path, 'utf8')).toBe(payload);
  });

  it('fails closed and leaves no file behind on SHA-256 mismatch', async () => {
    const vendorDir = makeTempDir();
    const target = {
      platform: 'linux',
      arch: 'x64',
      asset: 'lightpanda-x86_64-linux',
      sha256: sha256Of('expected-bytes'),
      binaryName: 'lightpanda-linux-x64',
    };
    const fetchImpl = vi.fn(
      async () => new Response(new Blob(['tampered-bytes']).stream()),
    );

    await expect(
      downloadLightpandaBinary({
        target,
        vendorDir,
        fetchImpl,
        logger: silentLogger,
      }),
    ).rejects.toThrow(/SHA-256 mismatch/);
    expect(existsSync(join(vendorDir, target.binaryName))).toBe(false);
  });

  it('surfaces HTTP errors without writing a binary', async () => {
    const vendorDir = makeTempDir();
    const target = getLightpandaTarget('linux', 'x64')!;
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      statusText: 'Not Found',
      body: null,
    }));

    await expect(
      downloadLightpandaBinary({
        target,
        vendorDir,
        fetchImpl,
        logger: silentLogger,
      }),
    ).rejects.toThrow(/Failed to fetch/);
    expect(existsSync(join(vendorDir, target.binaryName))).toBe(false);
  });

  it('ensureHost returns null without network on unsupported platforms', async () => {
    const vendorDir = makeTempDir();
    const fetchImpl = vi.fn();
    await expect(
      ensureHostLightpandaBinary({
        vendorDir,
        platform: 'win32',
        arch: 'x64',
        fetchImpl,
        logger: silentLogger,
      }),
    ).resolves.toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
