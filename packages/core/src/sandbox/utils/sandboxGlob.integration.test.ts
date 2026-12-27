import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LinuxSandboxManager } from '../linux/LinuxSandboxManager.js';
import { SandboxedFileSystemService } from '../../services/sandboxedFileSystemService.js';

function canRunRealBwrap(): boolean {
  if (os.platform() !== 'linux') {
    return false;
  }
  try {
    execFileSync('bwrap', ['--ro-bind', '/', '/', '--', 'true'], {
      stdio: 'ignore',
    });
    return true;
  } catch {
    return false;
  }
}

describe.skipIf(!canRunRealBwrap())(
  'SandboxedFileSystemService.glob real bwrap integration',
  () => {
    const tempDirs: string[] = [];

    afterEach(async () => {
      await Promise.all(
        tempDirs
          .splice(0)
          .map((dir) => fs.rm(dir, { recursive: true, force: true })),
      );
    });

    async function makeTempDir(prefix: string): Promise<string> {
      const raw = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
      const real = await fs.realpath(raw);
      tempDirs.push(real);
      return real;
    }

    function createSandboxedFs(workspace: string): SandboxedFileSystemService {
      const manager = new LinuxSandboxManager({
        workspace,
        modeConfig: { readonly: true, network: false, allowOverrides: true },
      });
      return new SandboxedFileSystemService(manager, workspace);
    }

    it('advertises glob capability and matches recursive, hidden, case-insensitive, and literal metacharacter files inside bwrap', async () => {
      const workspace = await makeTempDir('m31a-bwrap-glob-');
      await fs.mkdir(path.join(workspace, 'src', 'app', '[test]', '(group)'), {
        recursive: true,
      });
      await fs.mkdir(path.join(workspace, 'node_modules', 'pkg'), {
        recursive: true,
      });
      await fs.writeFile(
        path.join(workspace, 'alpha.ts'),
        'export const a = 1;',
      );
      await fs.writeFile(
        path.join(workspace, 'BETA.TS'),
        'export const b = 2;',
      );
      await fs.writeFile(
        path.join(workspace, '.hidden.ts'),
        'export const h = 3;',
      );
      await fs.writeFile(path.join(workspace, 'file[1].txt'), 'bracket file');
      await fs.writeFile(
        path.join(workspace, 'src', 'app', '[test]', '(group)', 'page.tsx'),
        'export default null;',
      );
      await fs.writeFile(
        path.join(workspace, 'node_modules', 'pkg', 'ignored.ts'),
        'ignored',
      );

      const fsService = createSandboxedFs(workspace);
      expect(fsService.getCapabilities().glob).toBe(true);

      const ciMatches = await fsService.glob('**/*.ts', {
        cwd: workspace,
        dot: true,
        nocase: true,
        nodir: true,
        follow: false,
        ignore: ['**/node_modules/**'],
      });
      const ciPaths = ciMatches.map((e) => e.fullPath);
      expect(ciPaths).toContain(path.join(workspace, 'alpha.ts'));
      expect(ciPaths).toContain(path.join(workspace, 'BETA.TS'));
      expect(ciPaths).toContain(path.join(workspace, '.hidden.ts'));
      expect(ciPaths).not.toContain(
        path.join(workspace, 'node_modules', 'pkg', 'ignored.ts'),
      );
      expect(ciMatches.every((e) => typeof e.mtimeMs === 'number')).toBe(true);

      const csMatches = await fsService.glob('*.ts', {
        cwd: workspace,
        dot: false,
        nocase: false,
        nodir: true,
        follow: false,
      });
      const csPaths = csMatches.map((e) => e.fullPath);
      expect(csPaths).toEqual([path.join(workspace, 'alpha.ts')]);

      const bracketMatches = await fsService.glob('file[1].txt', {
        cwd: workspace,
        dot: true,
        nocase: false,
        nodir: true,
        follow: false,
      });
      expect(bracketMatches.map((e) => e.fullPath)).toEqual([
        path.join(workspace, 'file[1].txt'),
      ]);

      const routeMatches = await fsService.glob(
        'src/app/[test]/(group)/page.tsx',
        {
          cwd: workspace,
          dot: true,
          nocase: false,
          nodir: true,
          follow: false,
        },
      );
      expect(routeMatches.map((e) => e.fullPath)).toEqual([
        path.join(workspace, 'src', 'app', '[test]', '(group)', 'page.tsx'),
      ]);
    });

    it('blocks symlink escapes outside workspace and deduplicates in-workspace symlinks', async () => {
      const workspace = await makeTempDir('m31a-bwrap-sym-ws-');
      const outside = await makeTempDir('m31a-bwrap-sym-out-');
      const realInside = path.join(workspace, 'inside.txt');
      const linkInside = path.join(workspace, 'link-inside.txt');
      const secretOutside = path.join(outside, 'secret.txt');
      const escapeLink = path.join(workspace, 'escape.txt');
      const escapeDirLink = path.join(workspace, 'escape-dir');

      await fs.writeFile(realInside, 'inside');
      await fs.writeFile(secretOutside, 'top-secret');
      await fs.symlink(realInside, linkInside);
      await fs.symlink(secretOutside, escapeLink);
      await fs.symlink(outside, escapeDirLink, 'dir');

      const fsService = createSandboxedFs(workspace);
      const matches = await fsService.glob('**/*.txt', {
        cwd: workspace,
        dot: true,
        nocase: true,
        nodir: true,
        follow: false,
      });
      const paths = matches.map((e) => e.fullPath);

      expect(paths).toContain(realInside);
      expect(paths.filter((p) => p === realInside)).toHaveLength(1);
      expect(paths).not.toContain(linkInside);
      expect(paths).not.toContain(secretOutside);
      expect(paths).not.toContain(escapeLink);
    });

    it('enforces bounded maxEntries and rejects AbortSignal cancellation', async () => {
      const workspace = await makeTempDir('m31a-bwrap-bound-');
      for (let i = 0; i < 20; i++) {
        await fs.writeFile(path.join(workspace, `item-${i}.txt`), 'x');
      }

      const fsService = createSandboxedFs(workspace);
      const bounded = await fsService.glob('*.txt', {
        cwd: workspace,
        dot: true,
        nocase: false,
        nodir: true,
        follow: false,
        maxEntries: 5,
      });
      expect(bounded).toHaveLength(5);

      const controller = new AbortController();
      controller.abort();
      await expect(
        fsService.glob('*.txt', {
          cwd: workspace,
          dot: true,
          nocase: false,
          nodir: true,
          follow: false,
          signal: controller.signal,
        }),
      ).rejects.toMatchObject({ name: 'AbortError' });
    });

    it('rejects directory traversal outside workspace', async () => {
      const workspace = await makeTempDir('m31a-bwrap-ws-');
      const outside = await makeTempDir('m31a-bwrap-out-');
      const fsService = createSandboxedFs(workspace);

      await expect(
        fsService.glob('*', {
          cwd: outside,
          dot: true,
          nocase: false,
          nodir: true,
          follow: false,
        }),
      ).rejects.toThrow(/outside the workspace/i);
    });
  },
);
