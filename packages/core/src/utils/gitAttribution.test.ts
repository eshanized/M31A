import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_GIT_ATTRIBUTION_EMAIL,
  DEFAULT_GIT_ATTRIBUTION_ENABLED,
  DEFAULT_GIT_ATTRIBUTION_NAME,
  formatCommitMessageWithAttribution,
  formatGitCoAuthorTrailer,
  formatGitGeneratedByFooter,
  isValidGitEmail,
  normalizeGitAttributionConfig,
  renderGitAttributionPolicy,
} from './gitAttribution.js';
import {
  SHADOW_REPO_AUTHOR_EMAIL,
  SHADOW_REPO_AUTHOR_NAME,
} from '../services/gitService.js';

describe('gitAttribution', () => {
  describe('isValidGitEmail', () => {
    it.each([
      'bot@example.com',
      'm31a-bot@users.noreply.github.com',
      '12345+m31a@users.noreply.github.com',
      '373349270+m31a-code[bot]@users.noreply.github.com',
      '  dev+ai@sub.domain.org  ',
    ])('accepts valid email %j', (email) => {
      expect(isValidGitEmail(email)).toBe(true);
    });

    it.each([
      '',
      '   ',
      'not-an-email',
      'missing@domain',
      'missing@.domain.com',
      'missing@domain..com',
      'missing@domain.com.',
      `!@!${'.!'.repeat(200)}`,
      `${'a'.repeat(250)}@example.com`,
      'has space@example.com',
      'evil<x>@example.com',
      'evil@example.com\nSigned-off-by: Fake <fake@example.com>',
      'evil@example.com\r\nX-Test: 1',
      '@example.com',
    ])('rejects invalid or unsafe email %j', (email) => {
      expect(isValidGitEmail(email)).toBe(false);
    });
  });

  describe('normalizeGitAttributionConfig', () => {
    it('returns enabled default with M31A name and configured default email', () => {
      const config = normalizeGitAttributionConfig();
      expect(config).toEqual({
        enabled: DEFAULT_GIT_ATTRIBUTION_ENABLED,
        name: DEFAULT_GIT_ATTRIBUTION_NAME,
        email: DEFAULT_GIT_ATTRIBUTION_EMAIL,
      });
      expect(config.enabled).toBe(true);
      expect(config.name).toBe('M31A');
      expect(config.email).toBe(
        '373349270+m31a-code[bot]@users.noreply.github.com',
      );
      expect(config.email).not.toBe(SHADOW_REPO_AUTHOR_EMAIL);
    });

    it('accepts custom name, email, and disabled flag', () => {
      expect(
        normalizeGitAttributionConfig({
          enabled: false,
          name: '  Custom Bot  ',
          email: '  custom-bot@example.com  ',
        }),
      ).toEqual({
        enabled: false,
        name: 'Custom Bot',
        email: 'custom-bot@example.com',
      });
    });

    it('omits blank or invalid emails and sanitizes unsafe display names', () => {
      expect(
        normalizeGitAttributionConfig({
          name: 'Bad\nName <x>',
          email: 'not-valid',
        }),
      ).toEqual({
        enabled: true,
        name: 'M31A',
      });

      expect(normalizeGitAttributionConfig({ email: '   ' }).email).toBe(
        undefined,
      );
      expect(normalizeGitAttributionConfig({ name: '   ' }).name).toBe('M31A');
    });

    it('falls back to default enabled boolean for non-boolean values', () => {
      expect(
        normalizeGitAttributionConfig({
          enabled: 'false' as unknown as boolean,
        }).enabled,
      ).toBe(true);
    });
  });

  describe('formatters', () => {
    it('formats footer and co-author trailer', () => {
      expect(formatGitGeneratedByFooter('M31A')).toBe('🤖 Generated with M31A');
      expect(formatGitCoAuthorTrailer('M31A', 'm31a-bot@example.com')).toBe(
        'Co-Authored-By: M31A <m31a-bot@example.com>',
      );
    });

    it('throws when building a co-author trailer with an invalid email', () => {
      expect(() => formatGitCoAuthorTrailer('M31A', 'invalid')).toThrow(
        /Invalid git attribution email/,
      );
    });
  });

  describe('formatCommitMessageWithAttribution', () => {
    const baseMessage =
      'feat(auth): improve authentication lifecycle\n\nImprove token refresh handling and preserve authentication\nstate across application restarts.';

    it('appends footer and Co-Authored-By trailer for qualifying commits', () => {
      const result = formatCommitMessageWithAttribution(
        baseMessage,
        {
          enabled: true,
          name: 'M31A',
          email: 'm31a-bot@example.com',
        },
        { m31aAuthored: true },
      );

      expect(result).toBe(
        `${baseMessage}\n\n🤖 Generated with M31A\n\nCo-Authored-By: M31A <m31a-bot@example.com>`,
      );
    });

    it('keeps footer and omits Co-Authored-By when email is explicitly cleared', () => {
      const result = formatCommitMessageWithAttribution(
        baseMessage,
        { enabled: true, name: 'M31A', email: '' },
        { m31aAuthored: true },
      );

      expect(result).toBe(`${baseMessage}\n\n🤖 Generated with M31A`);
      expect(result).not.toContain('Co-Authored-By:');
      expect(result).not.toContain(SHADOW_REPO_AUTHOR_EMAIL);
    });

    it('omits Co-Authored-By when configured email is blank or invalid', () => {
      const result = formatCommitMessageWithAttribution(
        baseMessage,
        { enabled: true, name: 'M31A', email: 'not-an-email' },
        { m31aAuthored: true },
      );

      expect(result).toBe(`${baseMessage}\n\n🤖 Generated with M31A`);
      expect(result).not.toContain('Co-Authored-By:');
    });

    it('returns message unchanged when disabled', () => {
      const result = formatCommitMessageWithAttribution(
        baseMessage,
        { enabled: false, name: 'M31A', email: 'm31a-bot@example.com' },
        { m31aAuthored: true },
      );

      expect(result).toBe(baseMessage);
    });

    it('returns message unchanged for user-only or review-only tasks', () => {
      const result = formatCommitMessageWithAttribution(
        baseMessage,
        { enabled: true, name: 'M31A', email: 'm31a-bot@example.com' },
        { m31aAuthored: false },
      );

      expect(result).toBe(baseMessage);
    });

    it('respects explicit user opt-out and repository opt-out', () => {
      expect(
        formatCommitMessageWithAttribution(
          baseMessage,
          { enabled: true, name: 'M31A', email: 'm31a-bot@example.com' },
          { m31aAuthored: true, userOptOut: true },
        ),
      ).toBe(baseMessage);

      expect(
        formatCommitMessageWithAttribution(
          baseMessage,
          { enabled: true, name: 'M31A', email: 'm31a-bot@example.com' },
          { m31aAuthored: true, repoOptOut: true },
        ),
      ).toBe(baseMessage);
    });

    it('prevents duplicate attribution trailers and is idempotent', () => {
      const once = formatCommitMessageWithAttribution(
        baseMessage,
        { enabled: true, name: 'M31A', email: 'm31a-bot@example.com' },
        { m31aAuthored: true },
      );
      const twice = formatCommitMessageWithAttribution(
        once,
        { enabled: true, name: 'M31A', email: 'm31a-bot@example.com' },
        { m31aAuthored: true },
      );

      expect(twice).toBe(once);
      expect(twice.match(/🤖 Generated with M31A/g)).toHaveLength(1);
      expect(twice.match(/Co-Authored-By: M31A/g)).toHaveLength(1);
    });

    it('preserves existing body and unrelated trailers', () => {
      const messageWithTrailers = `${baseMessage}\n\nSigned-off-by: Alice <alice@example.com>\nCo-Authored-By: Bob <bob@example.com>`;
      const result = formatCommitMessageWithAttribution(
        messageWithTrailers,
        { enabled: true, name: 'M31A', email: 'm31a-bot@example.com' },
        { m31aAuthored: true },
      );

      expect(result).toBe(
        `${baseMessage}\n\n🤖 Generated with M31A\n\nSigned-off-by: Alice <alice@example.com>\nCo-Authored-By: Bob <bob@example.com>\nCo-Authored-By: M31A <m31a-bot@example.com>`,
      );
    });
  });

  describe('renderGitAttributionPolicy', () => {
    it('instructs not to fabricate email when email is explicitly cleared', () => {
      const policy = renderGitAttributionPolicy({ enabled: true, email: '' });
      expect(policy).toContain('🤖 Generated with M31A');
      expect(policy).toContain(
        'no valid `git.attribution.email` is configured',
      );
      expect(policy).not.toContain(SHADOW_REPO_AUTHOR_EMAIL);
    });

    it('includes the default co-author email when unset', () => {
      const policy = renderGitAttributionPolicy({ enabled: true });
      expect(policy).toContain('🤖 Generated with M31A');
      expect(policy).toContain(
        'Co-Authored-By: M31A <373349270+m31a-code[bot]@users.noreply.github.com>',
      );
      expect(policy).not.toContain(SHADOW_REPO_AUTHOR_EMAIL);
    });

    it('includes configured identity when email is valid', () => {
      const policy = renderGitAttributionPolicy({
        enabled: true,
        name: 'Custom M31A',
        email: 'custom@example.com',
      });
      expect(policy).toContain('🤖 Generated with Custom M31A');
      expect(policy).toContain(
        'Co-Authored-By: Custom M31A <custom@example.com>',
      );
    });

    it('prohibits attribution when disabled', () => {
      const policy = renderGitAttributionPolicy({
        enabled: false,
        name: 'M31A',
        email: 'm31a-bot@example.com',
      });
      expect(policy).toContain('AI Contribution Attribution (Disabled)');
      expect(policy).toContain('Do **NOT** add');
    });
  });

  describe('real git repository integration', () => {
    const tempDirs: string[] = [];

    afterEach(async () => {
      while (tempDirs.length > 0) {
        const dir = tempDirs.pop()!;
        await fs.rm(dir, { recursive: true, force: true });
      }
    });

    function runGit(cwd: string, args: string[], input?: string): string {
      return execFileSync('git', args, {
        cwd,
        input,
        encoding: 'utf8',
        env: {
          ...process.env,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_AUTHOR_NAME: undefined,
          GIT_AUTHOR_EMAIL: undefined,
          GIT_COMMITTER_NAME: undefined,
          GIT_COMMITTER_EMAIL: undefined,
        },
      }).trim();
    }

    async function createTempRepo(): Promise<string> {
      const repoDir = await fs.mkdtemp(
        path.join(os.tmpdir(), 'm31a-git-attribution-'),
      );
      tempDirs.push(repoDir);
      runGit(repoDir, ['init', '-q']);
      runGit(repoDir, ['config', 'user.name', 'Alice Developer']);
      runGit(repoDir, ['config', 'user.email', 'alice@example.com']);
      runGit(repoDir, ['config', 'commit.gpgsign', 'false']);
      return repoDir;
    }

    it('preserves author, committer, user config, and git-parsed trailers on real commits', async () => {
      const repoDir = await createTempRepo();
      const targetFile = path.join(repoDir, 'feature.ts');
      await fs.writeFile(targetFile, 'export const feature = true;\n');
      runGit(repoDir, ['add', 'feature.ts']);

      const originalMessage =
        'feat(auth): improve token refresh\n\nPreserve authentication state across restarts.\n\nSigned-off-by: Alice Developer <alice@example.com>';
      const attributedMessage = formatCommitMessageWithAttribution(
        originalMessage,
        {
          enabled: true,
          name: 'M31A',
          email: 'm31a-bot@example.com',
        },
        { m31aAuthored: true },
      );

      runGit(repoDir, ['commit', '-q', '-F', '-'], attributedMessage);

      expect(runGit(repoDir, ['config', '--local', 'user.name'])).toBe(
        'Alice Developer',
      );
      expect(runGit(repoDir, ['config', '--local', 'user.email'])).toBe(
        'alice@example.com',
      );
      expect(runGit(repoDir, ['config', '--local', 'commit.gpgsign'])).toBe(
        'false',
      );
      expect(runGit(repoDir, ['log', '-1', '--format=%an <%ae>'])).toBe(
        'Alice Developer <alice@example.com>',
      );
      expect(runGit(repoDir, ['log', '-1', '--format=%cn <%ce>'])).toBe(
        'Alice Developer <alice@example.com>',
      );

      const fullBody = runGit(repoDir, ['log', '-1', '--format=%B']);
      expect(fullBody).toContain(
        'Preserve authentication state across restarts.',
      );
      expect(fullBody).toContain('🤖 Generated with M31A');

      const trailers = runGit(repoDir, ['log', '-1', '--format=%(trailers)']);
      expect(trailers).toContain(
        'Signed-off-by: Alice Developer <alice@example.com>',
      );
      expect(trailers).toContain('Co-Authored-By: M31A <m31a-bot@example.com>');
    });

    it('keeps shadow repository identity constants unchanged', () => {
      expect(SHADOW_REPO_AUTHOR_NAME).toBe('M31A');
      expect(SHADOW_REPO_AUTHOR_EMAIL).toBe('m31a@users.noreply.github.com');
    });
  });
});
