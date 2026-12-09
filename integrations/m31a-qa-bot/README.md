# M31A QA Bot

A standalone GitHub App webhook service that reviews M31A pull requests:
deterministic QA checks on every PR, plus an optional AI review when an
OpenAI-compatible LLM endpoint is configured. It replaces the previous
externally deployed bot, whose reviews repeatedly died on single-attempt socket
failures (`write ETIMEDOUT` / `other side closed`) while minting a GitHub App
installation token from a serverless function.

## Why this replacement is more robust

| Old failure mode                                         | This implementation                                                                                                                                   |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fresh installation token minted per invocation, no retry | Module-level token cache (reused until 1 min before expiry) + bounded retry with backoff on transient network errors                                  |
| One socket hiccup aborted the whole review               | Every GitHub/LLM call retries transient failures (network codes, 5xx, 429) up to 3 attempts; a diff-fetch failure degrades to a file-list-only review |
| Duplicate comments on webhook redelivery                 | Single marker comment (`<!-- m31a-qa-bot -->`) is updated in place                                                                                    |
| Opaque failures                                          | Structured JSON stage logs (`auth.mint.retry`, `github.request.retry`, `review.failed`, …)                                                            |
| AI provider hard dependency                              | AI review is optional; deterministic checks always run and are posted even with no LLM configured                                                     |

Zero runtime dependencies: the GitHub API client is a small `fetch` wrapper and
the app JWT is signed with `node:crypto`, so there is no Octokit
cold-start/minting surface and nothing to install for deploys.

## Setup

### 1. Create the GitHub App

In GitHub: **Settings → Developer settings → GitHub Apps → New GitHub App**

- **Webhook URL**: `https://<your-deployment>/api/webhook`
- **Webhook secret**: generate a long random string (used as
  `QA_BOT_WEBHOOK_SECRET`)
- **Permissions**:
  - Metadata: Read-only (automatic)
  - Pull requests: Read & write
  - Issues: Read & write (for PR review comments)
  - Contents: Read-only is _not_ required — diffs come from the pulls API
- **Events to subscribe to**: `Pull request` only
- Generate and download the **private key** (.pem)
- Note the **App ID**, then install the app on the repository

### 2. Configure environment

| Variable                | Required | Description                                              |
| ----------------------- | -------- | -------------------------------------------------------- |
| `QA_BOT_APP_ID`         | Yes      | GitHub App ID                                            |
| `QA_BOT_PRIVATE_KEY`    | Yes      | App private key PEM (literal `\n` escapes are accepted)  |
| `QA_BOT_WEBHOOK_SECRET` | Yes      | Webhook secret from the app settings                     |
| `QA_BOT_LLM_API_KEY`    | No       | API key for an OpenAI-compatible chat endpoint           |
| `QA_BOT_LLM_BASE_URL`   | No       | Default `https://api.openai.com/v1`                      |
| `QA_BOT_LLM_MODEL`      | No       | Model name; AI review runs only when key + model are set |
| `QA_BOT_MAX_DIFF_CHARS` | No       | Prompt diff budget (default 100000)                      |

See `.env.example`.

### 3. Deploy (Vercel)

1. Import the repository in Vercel with **Root Directory** set to
   `integrations/m31a-qa-bot` (Framework preset: _Other_).
2. Add the environment variables above in project settings.
3. Deploy. `api/webhook.js` is the webhook function (60s budget, background
   processing via `waitUntil`).
4. Point the GitHub App's webhook URL at `https://<deployment>/api/webhook` and
   send a test delivery.

### 4. Local development

```bash
cd integrations/m31a-qa-bot
cp .env.example .env   # fill in values (Node >= 20)
npm run start          # http://localhost:3000/api/webhook
```

Expose it with a tunnel (ngrok/cloudflared) and paste the public `/api/webhook`
URL into the GitHub App settings while testing.

## Behavior

- Triggers on `pull_request` actions: `opened`, `reopened`, `synchronize`,
  `ready_for_review`. Draft PRs get deterministic checks only.
- Deterministic checks: linked issue referenced, Conventional Commit PR title,
  test files changed, PR size, and leftover
  `console.log`/`debugger`/`TODO`/`FIXME` markers in added lines.
- Optional AI review via any OpenAI-compatible Chat Completions endpoint.
- One upserted comment per PR (marker-based), so re-deliveries and new pushes
  update the same comment instead of spamming.
- Transient network failures are retried with bounded exponential backoff;
  failures are logged by stage and never block GitHub's webhook delivery (the
  endpoint acknowledges first, then processes in the background).

## Development

```bash
npm test        # vitest suite (retry, auth/JWT + token cache, webhook
                # signature/routing, checks, end-to-end review flow)
npm run validate  # syntax-check all sources
```
