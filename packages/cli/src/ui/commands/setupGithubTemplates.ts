export const GITHUB_WORKFLOW_PATHS = [
  'm31a-dispatch/m31a-dispatch.yml',
  'm31a-assistant/m31a-invoke.yml',
  'm31a-assistant/m31a-plan-execute.yml',
  'issue-triage/m31a-triage.yml',
  'issue-triage/m31a-scheduled-triage.yml',
  'pr-review/m31a-review.yml',
] as const;

export const GITHUB_COMMANDS_PATHS = [
  'm31a-assistant/m31a-invoke.toml',
  'm31a-assistant/m31a-plan-execute.toml',
  'issue-triage/m31a-scheduled-triage.toml',
  'issue-triage/m31a-triage.toml',
  'pr-review/m31a-review.toml',
] as const;

/**
 * Builds workflow templates parameterized by the active provider's
 * credential environment variable (and provider selection), so non-NIM
 * providers do not receive NIM secrets/env in CI. Defaults preserve the
 * original NVIDIA NIM templates.
 */
export function buildWorkflowTemplates(
  apiKeyEnvVar: string = 'NVIDIA_API_KEY',
  providerId?: string,
  providerBaseUrl?: string,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [path, template] of Object.entries(WORKFLOW_TEMPLATES)) {
    let built = template;
    if (apiKeyEnvVar !== 'NVIDIA_API_KEY') {
      built = built.replaceAll('NVIDIA_API_KEY', apiKeyEnvVar);
    }
    if (providerId && providerId !== 'nvidia-nim') {
      built = built.replace(
        new RegExp(
          `^([ \\t]*)${apiKeyEnvVar}:.*secrets\\.${apiKeyEnvVar}.*$`,
          'm',
        ),
        (match: string, indent: string) =>
          `${match}\n${indent}M31A_PROVIDER: '${providerId}'` +
          (providerBaseUrl
            ? `\n${indent}M31A_PROVIDER_BASE_URL: '${providerBaseUrl}'`
            : ''),
      );
    }
    result[path] = built;
  }
  return result;
}

export const WORKFLOW_TEMPLATES: Record<string, string> = {
  'm31a-dispatch/m31a-dispatch.yml': `name: M31A Dispatch

on:
  issue_comment:
    types: [created]
  pull_request_review_comment:
    types: [created]
  issues:
    types: [opened, reopened]
  pull_request:
    types: [opened, synchronize, reopened]

permissions:
  contents: read
  issues: write
  pull-requests: write

jobs:
  dispatch:
    runs-on: ubuntu-latest
    if: >-
      (github.event_name == 'issue_comment' && contains(github.event.comment.body, '@m31a')) ||
      (github.event_name == 'pull_request_review_comment' && contains(github.event.comment.body, '@m31a')) ||
      github.event_name == 'issues' ||
      github.event_name == 'pull_request'
    steps:
      - name: Summarize dispatch event
        env:
          EVENT_NAME: \${{ github.event_name }}
        run: |
          echo "M31A dispatch triggered for event: \${EVENT_NAME}"
`,

  'm31a-assistant/m31a-invoke.yml': `name: M31A Assistant

on:
  issue_comment:
    types: [created]
  pull_request_review_comment:
    types: [created]

permissions:
  contents: read
  issues: write
  pull-requests: write

jobs:
  invoke:
    if: contains(github.event.comment.body, '@m31a') && !contains(github.event.comment.body, '@m31a /plan')
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0

      - uses: actions/setup-node@v4
        with:
          node-version: 20

      - name: Install M31A
        run: npm install -g m31a

      - name: Run M31A
        env:
          NVIDIA_API_KEY: \${{ secrets.NVIDIA_API_KEY }}
          M31A_TRUST_WORKSPACE: 'true'
          COMMENT_BODY: \${{ github.event.comment.body }}
          ISSUE_NUMBER: \${{ github.event.issue.number }}
        run: |
          printf '%s\n' "\${COMMENT_BODY}" | m31a --approval-mode plan \
            -p "Respond to the @m31a request on issue/PR #\${ISSUE_NUMBER}. Be concise and actionable." \
            --output-format json > m31a-response.json
          node -e "
          const fs = require('node:fs');
          const r = JSON.parse(fs.readFileSync('m31a-response.json', 'utf8'));
          if (r.error) { console.error(r.error); process.exit(1); }
          fs.writeFileSync('m31a-reply.md', r.response || 'No response generated.');
          "

      - name: Post comment
        env:
          GH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
          ISSUE_NUMBER: \${{ github.event.issue.number }}
        run: gh issue comment "\${ISSUE_NUMBER}" --body-file m31a-reply.md
`,

  'm31a-assistant/m31a-plan-execute.yml': `name: M31A Plan & Execute

on:
  issue_comment:
    types: [created]
  workflow_dispatch:
    inputs:
      issue_number:
        description: 'Issue number to plan'
        required: true
        type: string

permissions:
  contents: read
  issues: write
  pull-requests: write

jobs:
  plan:
    if: github.event_name == 'workflow_dispatch' || contains(github.event.comment.body, '@m31a /plan')
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0

      - uses: actions/setup-node@v4
        with:
          node-version: 20

      - name: Install M31A
        run: npm install -g m31a

      - name: Generate implementation plan
        env:
          NVIDIA_API_KEY: \${{ secrets.NVIDIA_API_KEY }}
          M31A_TRUST_WORKSPACE: 'true'
          ISSUE_NUMBER: \${{ github.event.inputs.issue_number || github.event.issue.number }}
          ISSUE_TITLE: \${{ github.event.issue.title }}
          COMMENT_BODY: \${{ github.event.comment.body }}
        run: |
          {
            printf 'Issue #%s: %s\n\n' "\${ISSUE_NUMBER}" "\${ISSUE_TITLE}"
            printf '%s\n' "\${COMMENT_BODY}"
          } | m31a --approval-mode plan \
            -p "Produce a step-by-step implementation and verification plan for this request." \
            --output-format json > m31a-plan.json
          node -e "
          const fs = require('node:fs');
          const r = JSON.parse(fs.readFileSync('m31a-plan.json', 'utf8'));
          if (r.error) { console.error(r.error); process.exit(1); }
          fs.writeFileSync('m31a-plan.md', r.response || 'No plan generated.');
          "

      - name: Post plan comment
        env:
          GH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
          ISSUE_NUMBER: \${{ github.event.inputs.issue_number || github.event.issue.number }}
        run: gh issue comment "\${ISSUE_NUMBER}" --body-file m31a-plan.md
`,

  'issue-triage/m31a-triage.yml': `name: M31A Issue Triage

on:
  issues:
    types: [opened, reopened]

permissions:
  contents: read
  issues: write

jobs:
  triage:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: 20

      - name: Install M31A
        run: npm install -g m31a

      - name: Triage issue
        env:
          NVIDIA_API_KEY: \${{ secrets.NVIDIA_API_KEY }}
          M31A_TRUST_WORKSPACE: 'true'
          ISSUE_NUMBER: \${{ github.event.issue.number }}
          ISSUE_TITLE: \${{ github.event.issue.title }}
          ISSUE_BODY: \${{ github.event.issue.body }}
        run: |
          {
            printf 'Title: %s\n\n' "\${ISSUE_TITLE}"
            printf '%s\n' "\${ISSUE_BODY}"
          } | m31a --approval-mode plan \
            -p "Triage issue #\${ISSUE_NUMBER}. Summarize the area, likely root cause or missing details, and suggested labels." \
            --output-format json > triage.json
          node -e "
          const fs = require('node:fs');
          const r = JSON.parse(fs.readFileSync('triage.json', 'utf8'));
          if (r.error) { console.error(r.error); process.exit(1); }
          fs.writeFileSync('triage.md', r.response || 'No triage output generated.');
          "

      - name: Comment triage summary
        env:
          GH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
          ISSUE_NUMBER: \${{ github.event.issue.number }}
        run: gh issue comment "\${ISSUE_NUMBER}" --body-file triage.md
`,

  'issue-triage/m31a-scheduled-triage.yml': `name: M31A Scheduled Issue Triage

on:
  schedule:
    - cron: '0 9 * * 1'
  workflow_dispatch:

permissions:
  contents: read
  issues: write

jobs:
  scheduled-triage:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: 20

      - name: Install M31A
        run: npm install -g m31a

      - name: Summarize open untriaged issues
        env:
          NVIDIA_API_KEY: \${{ secrets.NVIDIA_API_KEY }}
          M31A_TRUST_WORKSPACE: 'true'
          GH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
        run: |
          gh issue list --state open --limit 25 --json number,title,labels > open-issues.json
          cat open-issues.json | m31a --approval-mode plan \
            -p "Review these open issues, identify duplicates or stale items needing attention, and produce a concise triage summary." \
            --output-format json > scheduled-triage.json
          node -e "
          const fs = require('node:fs');
          const r = JSON.parse(fs.readFileSync('scheduled-triage.json', 'utf8'));
          if (r.error) { console.error(r.error); process.exit(1); }
          fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, (r.response || '') + '\n');
          "
`,

  'pr-review/m31a-review.yml': `name: M31A PR Review

on:
  pull_request:
    types: [opened, synchronize, reopened]

permissions:
  contents: read
  pull-requests: write

jobs:
  review:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0

      - uses: actions/setup-node@v4
        with:
          node-version: 20

      - name: Install M31A
        run: npm install -g m31a

      - name: Review diff
        env:
          NVIDIA_API_KEY: \${{ secrets.NVIDIA_API_KEY }}
          M31A_TRUST_WORKSPACE: 'true'
          BASE_REF: \${{ github.base_ref }}
        run: |
          git diff "origin/\${BASE_REF}...HEAD" \
            | m31a --approval-mode plan \
                -p "Review this diff for correctness, security issues, and regressions. List findings by severity." \
                --output-format json > review.json
          node -e "
          const fs = require('node:fs');
          const r = JSON.parse(fs.readFileSync('review.json', 'utf8'));
          if (r.error) { console.error(r.error); process.exit(1); }
          fs.writeFileSync('review.md', r.response || 'No findings.');
          "

      - name: Upload review artifact
        if: always()
        uses: actions/upload-artifact@v4
        with:
          name: m31a-review
          path: review.json

      - name: Comment on PR
        env:
          GH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
          PR_NUMBER: \${{ github.event.pull_request.number }}
        run: gh pr comment "\${PR_NUMBER}" --body-file review.md
`,
};

export const COMMAND_TEMPLATES: Record<string, string> = {
  'm31a-assistant/m31a-invoke.toml': `description = "Respond to @m31a mentions in GitHub issues and pull requests"
prompt = """
Address the GitHub issue or pull request request concisely and accurately.
Inspect only the relevant files, verify claims against the codebase, and avoid modifying files unless explicitly requested.

Request context:
{{args}}
"""
`,

  'm31a-assistant/m31a-plan-execute.toml': `description = "Create a concrete implementation and verification plan for a GitHub issue"
prompt = """
Analyze the repository for the issue below and produce a step-by-step implementation and test plan.
Include affected files, edge cases, and verification commands.

Issue details:
{{args}}
"""
`,

  'issue-triage/m31a-triage.toml': `description = "Triage a newly opened or reopened GitHub issue"
prompt = """
Review the GitHub issue below against the codebase.
Summarize the affected subsystem, identify any missing reproduction details, and suggest appropriate labels.

Issue details:
{{args}}
"""
`,

  'issue-triage/m31a-scheduled-triage.toml': `description = "Summarize open GitHub issues for periodic triage"
prompt = """
Review the open GitHub issues provided below.
Group related issues, flag likely duplicates, and highlight high-priority items needing maintainer attention.

Open issues:
{{args}}
"""
`,

  'pr-review/m31a-review.toml': `description = "Review a pull request diff for correctness, security, and regressions"
prompt = """
Review the pull request diff below for correctness bugs, security risks, and missing test coverage.
Report findings ordered by severity with exact file paths and line references.

Diff:
{{args}}
"""
`,
};
