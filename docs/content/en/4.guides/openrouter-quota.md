---
title: OpenRouter quota in the sidebar
description: Understand OpenRouter's free-model daily allowance, key spending information, observed requests per minute, and rate-limit status in M31A.
---

M31A can display OpenRouter quota and key-usage information in the workspace
sidebar. The display combines account data returned by OpenRouter with a
request counter observed by the current M31A process. These values describe
different scopes and must not be read as one account-wide rate measurement.

## Enable the sidebar item

The configurable sidebar item is named `openrouter-quota`. It is included in
the default sidebar order. To add it explicitly, include the item in
`ui.sidebar.items` in your settings:

```json
{
  "ui": {
    "sidebar": {
      "items": [
        "workspace",
        "model-name",
        "openrouter-quota",
        "context-used"
      ]
    }
  }
}
```

The quota display is shown when OpenRouter is the active provider. It is not
shown for other providers.

## What the values mean

| Display | Source and scope |
| --- | --- |
| Daily free-model quota | OpenRouter's current-key API response. Shows requests used, the allowance, and requests remaining when the API supplies valid values. |
| Key spending | OpenRouter key-level usage and spending-limit fields, when returned by the API. |
| Daily, weekly, and monthly usage | Period totals returned for the current OpenRouter key. |
| BYOK usage | Bring-your-own-key usage fields returned by OpenRouter, when available. |
| M31A observed RPM | Requests counted by this M31A process in a rolling 60-second window, shown against the 20 RPM free-model reference value. |
| Server 429 | The most recent OpenRouter rate-limit response observed by M31A, with the server-reported remaining and limit values when available. |

**M31A observed RPM is process-local.** It counts requests made by this
running M31A process. It is not a measurement of all requests made by your
OpenRouter account, API key, other terminals, or other applications. The
`20 RPM` reference is the free-model threshold used by the display; it is
not an account-wide usage figure.

The daily allowance comes from OpenRouter's current-key response. M31A
refreshes key data approximately once per minute. The daily countdown uses
the next UTC day boundary.

## Availability and stale data

The display can show a status instead of quota values in these cases:

- **No OpenRouter key:** M31A cannot query key usage until an OpenRouter API
  key is configured.
- **Custom endpoint:** M31A queries OpenRouter's official
  `https://openrouter.ai/api/v1` endpoint for this information. A custom
  OpenAI-compatible endpoint does not expose this OpenRouter-specific quota
  view.
- **Quota unavailable:** The API response is missing required fields, is
  invalid, or the request fails before a usable snapshot is available.
- **Stale:** A refresh failed after M31A had received usable data. The previous
  snapshot remains visible and is marked stale; it is not replaced with
  fabricated zero values.

Some key fields are optional. When OpenRouter does not return a field, M31A
treats it as unavailable rather than displaying zero. A returned `null`
spending limit means that no spending limit is configured; it is different
from a value that the API did not return.

## Rate-limit responses

When OpenRouter returns a rate-limit response, M31A records the server
information and refreshes the key snapshot. The sidebar can show the server
`429` status alongside the observed RPM counter. A successful refresh clears
a reconciled older rate-limit status; a newer rate-limit response remains
visible until a later successful refresh.

A quota or rate-limit error can stop the current request. Use `/model` to
select another available OpenRouter model, or retry after the provider's
reported retry window. The sidebar is informational; it does not increase
your provider allowance or bypass provider-side limits.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Quota item is missing | Confirm OpenRouter is the active provider and `openrouter-quota` is present in `ui.sidebar.items`. |
| No key or usage data | Configure an OpenRouter API key with `/auth` or `OPENROUTER_API_KEY`. |
| Custom endpoint message | The OpenRouter quota endpoint is only queried for the official OpenRouter API base URL. |
| Stale or unavailable values | Check network access to OpenRouter and wait for the next refresh. Missing API fields remain unavailable. |
| Server 429 appears | Follow the provider's rate-limit response and retry guidance; consider selecting another model with `/model`. |

Related: [Authentication](/en/getting-started/authentication),
[Settings](/en/reference/settings), and
[Environment variables](/en/reference/environment-variables).
