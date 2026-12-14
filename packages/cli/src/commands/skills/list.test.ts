import {
  vi,
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  type MockInstance,
} from 'vitest';
import { type Config } from '@m31a/core';
import { handleList, listCommand } from './list.js';
import { loadSettings, type LoadedSettings } from '../../config/settings.js';
import { loadCliConfig } from '../../config/config.js';
import chalk from 'chalk';

vi.mock('@m31a/core', async (importOriginal) => {
  const { mockCoreDebugLogger } = await import(
    '../../test-utils/mockDebugLogger.js'
  );
  return mockCoreDebugLogger(
    await importOriginal<typeof import('@m31a/core')>(),
    {
      stripAnsi: false,
    },
  );
});

vi.mock('../../config/settings.js');
vi.mock('../../config/config.js');
vi.mock('../utils.js', () => ({
  exitCli: vi.fn(),
}));

describe('skills list command', () => {
  const mockLoadSettings = vi.mocked(loadSettings);
  const mockLoadCliConfig = vi.mocked(loadCliConfig);
  let stdoutWriteSpy: MockInstance<typeof process.stdout.write>;

  beforeEach(async () => {
    vi.clearAllMocks();
    mockLoadSettings.mockReturnValue({
      merged: {},
    } as unknown as LoadedSettings);
    stdoutWriteSpy = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation(() => true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('handleList', () => {
    it('should log a message if no skills are discovered', async () => {
      const mockConfig = {
        initialize: vi.fn().mockResolvedValue(undefined),
        getSkillManager: vi.fn().mockReturnValue({
          getAllSkills: vi.fn().mockReturnValue([]),
        }),
      };
      mockLoadCliConfig.mockResolvedValue(mockConfig as unknown as Config);

      await handleList({});

      expect(stdoutWriteSpy).toHaveBeenCalledWith('No skills discovered.\n');
    });

    it('should list all discovered skills', async () => {
      const skills = [
        {
          name: 'skill1',
          description: 'desc1',
          disabled: false,
          location: '/path/to/skill1',
        },
        {
          name: 'skill2',
          description: 'desc2',
          disabled: true,
          location: '/path/to/skill2',
        },
      ];
      const mockConfig = {
        initialize: vi.fn().mockResolvedValue(undefined),
        getSkillManager: vi.fn().mockReturnValue({
          getAllSkills: vi.fn().mockReturnValue(skills),
        }),
      };
      mockLoadCliConfig.mockResolvedValue(mockConfig as unknown as Config);

      await handleList({});

      expect(stdoutWriteSpy).toHaveBeenCalledWith(
        chalk.bold('Discovered Agent Skills:') + '\n\n',
      );
      expect(stdoutWriteSpy).toHaveBeenCalledWith(
        expect.stringContaining('skill1'),
      );
      expect(stdoutWriteSpy).toHaveBeenCalledWith(
        expect.stringContaining(chalk.green('[Enabled]')),
      );
      expect(stdoutWriteSpy).toHaveBeenCalledWith(
        expect.stringContaining('skill2'),
      );
      expect(stdoutWriteSpy).toHaveBeenCalledWith(
        expect.stringContaining(chalk.red('[Disabled]')),
      );
    });

    it('should show built-in skills by default in a separate group (#192)', async () => {
      const skills = [
        {
          name: 'regular',
          description: 'desc1',
          disabled: false,
          location: '/loc1',
        },
        {
          name: 'builtin',
          description: 'desc2',
          disabled: false,
          location: '/loc2',
          isBuiltin: true,
        },
      ];
      const mockConfig = {
        initialize: vi.fn().mockResolvedValue(undefined),
        getSkillManager: vi.fn().mockReturnValue({
          getAllSkills: vi.fn().mockReturnValue(skills),
        }),
      };
      mockLoadCliConfig.mockResolvedValue(mockConfig as unknown as Config);

      // Default: built-ins are visible, grouped separately.
      await handleList({ all: false });
      expect(stdoutWriteSpy).toHaveBeenCalledWith(
        expect.stringContaining('regular'),
      );
      expect(stdoutWriteSpy).toHaveBeenCalledWith(
        expect.stringContaining('builtin'),
      );
      expect(stdoutWriteSpy).toHaveBeenCalledWith(
        expect.stringContaining('User / Workspace Skills:'),
      );
      expect(stdoutWriteSpy).toHaveBeenCalledWith(
        expect.stringContaining('Built-in Skills:'),
      );

      vi.clearAllMocks();

      // With all: true
      await handleList({ all: true });
      expect(stdoutWriteSpy).toHaveBeenCalledWith(
        expect.stringContaining('regular'),
      );
      expect(stdoutWriteSpy).toHaveBeenCalledWith(
        expect.stringContaining('builtin'),
      );
      expect(stdoutWriteSpy).toHaveBeenCalledWith(
        expect.stringContaining(chalk.gray(' [Built-in]')),
      );
    });

    it('sorts builtin-first input so user skills print first (#192)', async () => {
      const skills = [
        {
          name: 'zbuiltin',
          description: 'desc',
          disabled: false,
          location: '/loc1',
          isBuiltin: true,
        },
        {
          name: 'aregular',
          description: 'desc',
          disabled: false,
          location: '/loc2',
        },
      ];
      const mockConfig = {
        initialize: vi.fn().mockResolvedValue(undefined),
        getSkillManager: vi.fn().mockReturnValue({
          getAllSkills: vi.fn().mockReturnValue(skills),
        }),
      };
      mockLoadCliConfig.mockResolvedValue(mockConfig as unknown as Config);

      await handleList({ all: false });

      const writes = stdoutWriteSpy.mock.calls
        .map((c) => String(c[0]))
        .join('');
      expect(writes.indexOf('aregular')).toBeGreaterThanOrEqual(0);
      expect(writes.indexOf('aregular')).toBeLessThan(
        writes.indexOf('zbuiltin'),
      );
    });

    it('should list builtin-only skills without a user group header (#192)', async () => {
      const skills = [
        {
          name: 'builtin',
          description: 'desc',
          disabled: false,
          location: '/loc',
          isBuiltin: true,
        },
      ];
      const mockConfig = {
        initialize: vi.fn().mockResolvedValue(undefined),
        getSkillManager: vi.fn().mockReturnValue({
          getAllSkills: vi.fn().mockReturnValue(skills),
        }),
      };
      mockLoadCliConfig.mockResolvedValue(mockConfig as unknown as Config);

      await handleList({ all: false });

      expect(stdoutWriteSpy).toHaveBeenCalledWith(
        expect.stringContaining('Built-in Skills:'),
      );
      expect(stdoutWriteSpy).not.toHaveBeenCalledWith(
        expect.stringContaining('User / Workspace Skills:'),
      );
      expect(stdoutWriteSpy).toHaveBeenCalledWith(
        expect.stringContaining('builtin'),
      );
    });

    it('marks tagged skills matched by the project profile (#192)', async () => {
      const skills = [
        {
          name: 'nextjs',
          description: 'Next guidance',
          disabled: false,
          location: '/loc1',
          isBuiltin: true,
          applicability: ['next'],
        },
        {
          name: 'vue-nuxt',
          description: 'Vue guidance',
          disabled: false,
          location: '/loc2',
          isBuiltin: true,
          applicability: ['vue'],
        },
        {
          name: 'legacy',
          description: 'Legacy guidance',
          disabled: false,
          location: '/loc3',
        },
      ];
      const mockConfig = {
        initialize: vi.fn().mockResolvedValue(undefined),
        getSkillManager: vi.fn().mockReturnValue({
          getAllSkills: vi.fn().mockReturnValue(skills),
        }),
        getProjectProfile: vi.fn().mockReturnValue({
          root: '/ws',
          projectType: 'web-application',
          isMonorepo: false,
          packages: [],
          technologies: [
            {
              id: 'next',
              name: 'Next.js',
              category: 'framework',
              evidence: [],
            },
          ],
          packageManagers: [],
          ambiguities: [],
          truncated: false,
          observedAt: new Date().toISOString(),
        }),
      };
      mockLoadCliConfig.mockResolvedValue(mockConfig as unknown as Config);

      await handleList({ all: false });

      const joined = stdoutWriteSpy.mock.calls
        .map((c) => String(c[0]))
        .join('');
      expect(joined.split('[Matches project]')).toHaveLength(2);
      expect(joined).toContain('nextjs');
      expect(joined).toContain('vue-nuxt');
    });

    it('should throw an error when listing fails', async () => {
      mockLoadCliConfig.mockRejectedValue(new Error('List failed'));

      await expect(handleList({})).rejects.toThrow('List failed');
    });
  });

  describe('listCommand', () => {
    const command = listCommand;

    it('should have correct command and describe', () => {
      expect(command.command).toBe('list [--all]');
      expect(command.describe).toBe('Lists discovered agent skills.');
    });

    it('builder registers --all and handler forwards it (#192)', async () => {
      const fakeYargs: { option: ReturnType<typeof vi.fn> } = {
        option: vi.fn(() => fakeYargs),
      };
      const builder = command.builder as unknown as (y: unknown) => unknown;
      builder(fakeYargs);
      expect(fakeYargs.option).toHaveBeenCalledWith(
        'all',
        expect.objectContaining({ type: 'boolean', default: false }),
      );

      const mockConfig = {
        initialize: vi.fn().mockResolvedValue(undefined),
        getSkillManager: vi.fn().mockReturnValue({
          getAllSkills: vi.fn().mockReturnValue([]),
        }),
      };
      mockLoadCliConfig.mockResolvedValue(mockConfig as unknown as Config);
      const handler = command.handler as unknown as (
        argv: Record<string, unknown>,
      ) => Promise<void>;
      await handler({ all: true });
      expect(stdoutWriteSpy).toHaveBeenCalledWith('No skills discovered.\n');
    });
  });
});
