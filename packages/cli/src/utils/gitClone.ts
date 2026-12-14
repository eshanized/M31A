import { simpleGit, type SimpleGitOptions } from 'simple-git';
import { getErrorMessage, getSafeGitEnv } from '@m31a/core';

/**
 * simple-git 4 refuses to run a command whose environment sets certain git
 * variables or settings, whatever their values are, unless the matching
 * `unsafe` option is enabled. `getSafeGitEnv()` sets GIT_ASKPASS,
 * SSH_ASKPASS, GIT_SSH_COMMAND, GIT_CONFIG_SYSTEM (and GIT_CONFIG_GLOBAL when
 * the user sets it), and GIT_CONFIG_COUNT entries that override
 * `credential.helper`, `core.fsmonitor`, `core.hooksPath`, `core.sshCommand`,
 * `core.pager`, `core.editor`, and `sequence.editor`, so git clones need
 * every option below.
 */
const GIT_CLONE_OPTIONS: Partial<SimpleGitOptions> = {
  unsafe: {
    allowUnsafeAskPass: true,
    allowUnsafeConfigEnvCount: true,
    allowUnsafeConfigPaths: true,
    allowUnsafeCredentialHelper: true,
    allowUnsafeEditor: true,
    allowUnsafeFsMonitor: true,
    allowUnsafeHooksPath: true,
    allowUnsafePager: true,
    allowUnsafeSshCommand: true,
  },
};

function getGitHubToken(): string | undefined {
  // An empty value counts as unset, so callers never see a blank token.
  return process.env['GITHUB_TOKEN'] || undefined;
}

/**
 * Clones a Git repository to a specified local path.
 * @param source The repository URL or SSH address to clone.
 * @param destination The destination path to clone the repository to.
 * @param ref Optional ref (branch/tag/commit) to check out after cloning.
 */
export async function cloneFromGit(
  source: string,
  destination: string,
  ref?: string,
): Promise<void> {
  try {
    const safeEnv = getSafeGitEnv();
    const git = simpleGit(destination, {
      ...GIT_CLONE_OPTIONS,
      allowEnvironment: Object.keys(safeEnv),
    }).env(safeEnv);
    let sourceUrl = source;
    const token = getGitHubToken();
    if (token) {
      try {
        const parsedUrl = new URL(sourceUrl);
        if (
          parsedUrl.protocol === 'https:' &&
          parsedUrl.hostname === 'github.com'
        ) {
          if (!parsedUrl.username) {
            parsedUrl.username = token;
          }
          sourceUrl = parsedUrl.toString();
        }
      } catch {
        // If source is not a valid URL, we don't inject the token.
        // We let git handle the source as is.
      }
    }
    await git.clone(sourceUrl, './', ['--depth', '1']);

    const remotes = await git.getRemotes(true);
    if (remotes.length === 0) {
      throw new Error(`Unable to find any remotes for repo ${source}`);
    }

    const refToFetch = ref || 'HEAD';

    await git.fetch(remotes[0].name, refToFetch);

    // After fetching, checkout FETCH_HEAD to get the content of the fetched ref.
    // This results in a detached HEAD state, which is fine for this purpose.
    await git.checkout('FETCH_HEAD');
  } catch (error) {
    throw new Error(
      `Failed to clone Git repository from ${source} ${getErrorMessage(error)}`,
      {
        cause: error,
      },
    );
  }
}
