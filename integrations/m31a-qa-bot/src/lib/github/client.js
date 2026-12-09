import { withRetry } from '../retry.js';

const API_BASE = 'https://api.github.com';

/**
 * Minimal GitHub REST client over fetch (zero runtime dependencies).
 * Every request is retried on transient network/5xx failures so a
 * single socket hiccup cannot abort a review.
 */
export class GitHubClient {
  /**
   * @param {{ getToken: (installationId: string) => Promise<string>, installationId: string | number, fetchImpl?: typeof fetch, sleep?: (ms: number) => Promise<void> }} options
   */
  constructor({ getToken, installationId, fetchImpl = fetch, sleep }) {
    this.getToken = getToken;
    this.installationId = installationId;
    this.fetchImpl = fetchImpl;
    this.sleep = sleep;
  }

  async request(path, { method = 'GET', body, accept } = {}) {
    const token = await this.getToken(this.installationId);
    return withRetry(
      async () => {
        const response = await this.fetchImpl(`${API_BASE}${path}`, {
          method,
          headers: {
            Accept: accept ?? 'application/vnd.github+json',
            Authorization: `Bearer ${token}`,
            'X-GitHub-Api-Version': '2022-11-28',
            'User-Agent': 'm31a-qa-bot',
            ...(body !== undefined
              ? { 'Content-Type': 'application/json' }
              : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        if (!response.ok) {
          const text = await response.text().catch(() => '');
          const error = new Error(
            `GitHub API ${method} ${path} failed with ${response.status}: ${text.slice(0, 300)}`,
          );
          error.status = response.status;
          throw error;
        }
        const contentType = response.headers?.get?.('content-type') ?? '';
        if (contentType.includes('application/json')) {
          return response.json();
        }
        return response.text();
      },
      {
        attempts: 3,
        ...(this.sleep ? { sleep: this.sleep } : {}),
        onRetry: (error, attempt) => {
          console.warn(
            JSON.stringify({
              stage: 'github.request.retry',
              method,
              path,
              attempt,
              error: String(error?.message ?? error),
            }),
          );
        },
      },
    );
  }

  async listPullRequestFiles(owner, repo, pullNumber) {
    const files = [];
    for (let page = 1; ; page++) {
      const batch = await this.request(
        `/repos/${owner}/${repo}/pulls/${pullNumber}/files?per_page=100&page=${page}`,
      );
      files.push(...batch);
      if (batch.length < 100) return files;
    }
  }

  async getPullRequestDiff(owner, repo, pullNumber) {
    return this.request(`/repos/${owner}/${repo}/pulls/${pullNumber}`, {
      accept: 'application/vnd.github.diff',
    });
  }

  async listIssueComments(owner, repo, issueNumber) {
    const comments = [];
    for (let page = 1; ; page++) {
      const batch = await this.request(
        `/repos/${owner}/${repo}/issues/${issueNumber}/comments?per_page=100&page=${page}`,
      );
      comments.push(...batch);
      if (batch.length < 100) return comments;
    }
  }

  async createIssueComment(owner, repo, issueNumber, body) {
    return this.request(
      `/repos/${owner}/${repo}/issues/${issueNumber}/comments`,
      {
        method: 'POST',
        body: { body },
      },
    );
  }

  async updateIssueComment(owner, repo, commentId, body) {
    return this.request(
      `/repos/${owner}/${repo}/issues/comments/${commentId}`,
      {
        method: 'PATCH',
        body: { body },
      },
    );
  }
}
