---
title: Retries and rate limits
description: Understand M31A's retry budget, backoff schedule, provider reset headers, and recovery steps.
---

M31A retries selected transient failures instead of immediately ending a model or network operation. The shared retry policy includes a bounded attempt count, progressive delays, jitter, provider-specific rate-limit headers, and per-provider concurrency limits. A retry is not a guarantee of success: invalid credentials, unsupported models, malformed requests, and other permanent failures must be corrected.

## Default retry budget

The shared default is 10 retries after the initial attempt: up to 11 attempts total. The main chat-model setting is \`general.maxAttempts\`; its default and maximum are both 11.

| Retry number | Base wait before next attempt |
| ---: | ---: |
| 1 | 10 seconds |
| 2 | 30 seconds |
| 3 | 60 seconds |
| 4 | 120 seconds |
| 5 | 240 seconds |
| 6–10 | Capped at 300 seconds (5 minutes) |

These are base delays, not exact wall-clock promises. M31A applies symmetric jitter of up to ±20% to avoid synchronized retries. Each wait is capped at five minutes.

To reduce the main chat-model attempt count:

\`\`\`json
{
  "general": {
    "maxAttempts": 5
  }
}
\`\`\`

The value cannot exceed 11. A lower value reduces the maximum time spent retrying; it does not change provider quotas.

## Provider-directed reset times

When a response includes a recognized retry or rate-limit reset header, M31A can use the provider's suggested wait instead of the default schedule. Recognized headers include \`Retry-After\`, \`Retry-After-Ms\`, \`RateLimit-Reset\`, and provider-specific \`X-RateLimit-Reset\` headers. Anthropic reset headers are also recognized.

Built-in policies cover NVIDIA NIM, OpenAI Chat Completions and Responses, Anthropic, and WebFetch. Anthropic additionally treats HTTP 529 as retryable. Provider responses and headers determine the reset delay when available.

## When retries are exhausted

1. Read the final error and HTTP status. A quota/rate-limit error differs from an invalid-key or unknown-model error.
2. For 429 or quota responses, check request and token limits in the provider account and wait for its reset window.
3. For connection failures or timeouts, check DNS, proxy, firewall, and provider availability before retrying manually.
4. Confirm the selected model is available to your provider account.
5. Reduce parallel requests or long-running automation if you repeatedly reach provider limits.
6. Do not repeatedly restart a request while the provider's quota window is still closed.

M31A also limits concurrent retry work per provider by default to avoid an unbounded retry storm.

## Retryable and permanent failures

The policy targets transient failures such as rate limits, selected server errors, timeouts, and network errors. Status handling can differ by provider. Fix permanent configuration errors instead of retrying them.

A 429 response may include a provider reset time. When present, use it rather than guessing when quota will recover. If no reset header is supplied, M31A falls back to its backoff policy.

## Diagnostics

When reporting a retry problem, include the provider and model identifier, HTTP status and final error, whether it is intermittent, the failure time and any provider reset time, and whether other requests to that provider succeed. Never include API keys, authorization headers, cookies, or unredacted request dumps.

Related: [Authentication](../getting-started/authentication.md), [Configuration](./configuration.md), [Troubleshooting](./troubleshooting.md), [Settings](../reference/settings.md).
