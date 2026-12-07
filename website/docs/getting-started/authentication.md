---
title: Authentication
description: Configure NVIDIA NIM credentials, custom providers, and interactive authentication.
---

M31A uses **NVIDIA NIM** as its default model backend, with built-in support
for **Groq**, **OpenRouter**, and **TokenRouter** alongside custom OpenAI-compatible providers.
Authentication uses a provider API key sent as a bearer token to the configured
provider endpoint.

## Set an API key

Set the environment variable for the provider you want to use:

```bash
# NVIDIA NIM (default provider)
export NVIDIA_API_KEY="nvapi-..."

# Optional additional built-in providers
export GROQ_API_KEY="gsk_..."
export OPENROUTER_API_KEY="sk-or-..."
export TOKENROUTER_API_KEY="tr-..."
# TokenRouter defaults to https://api.tokenrouter.com/v1
# Optional: export TOKENROUTER_MODEL="z-ai/glm-5.2"

m31a
```

M31A currently uses TokenRouter's OpenAI-compatible **Chat Completions**
interface. Models that require the Responses API, Anthropic Messages, or
separate image/video-generation endpoints are not supported through this
provider integration.

You can also configure API keys interactively inside the app with the `/auth`
slash command or directly inside the `/model` browser (`Configure <Provider>
API key...`). Keys entered interactively are stored in the per-user credential
store (`default-api-key` for NVIDIA NIM, and `provider-api-key:<providerId>` for
Groq, OpenRouter, TokenRouter, and other named providers) rather than in plaintext workspace
files.

## Provider selection and credential precedence

For each built-in provider, the effective API key is resolved in this order:

1. the provider's environment variable (`NVIDIA_API_KEY`, `GROQ_API_KEY`,
   `OPENROUTER_API_KEY`, or `TOKENROUTER_API_KEY`),
2. a saved key in per-user credential storage,
3. an explicitly configured key on the provider entry (custom providers).

Related settings live under `security.auth` and `model` in your settings file:

- `security.auth.selectedType` — the currently selected authentication type,
- `security.auth.enforcedType` — a required type; a mismatch prompts you to switch,
- `security.auth.useExternal` — whether to use an external authentication flow,
- `model.provider` — persisted active provider ID (`nvidia-nim`, `groq`, `openrouter`, `tokenrouter`, or custom).

## List and refresh available models

```bash
m31a --list-models
m31a models providers
m31a models list --all
m31a models list --provider groq --refresh
m31a models refresh --all
```

Inside the TUI, run `/model` to open the provider-grouped model browser with
fuzzy search (`/`), favorites (`*`), recently used models, and provider/pricing
metadata, or run `/model set <name> [--provider <id>] [--persist]` to switch
models directly. The default NVIDIA NIM model is
`nvidia/nemotron-3-ultra-550b-a55b`.

## Custom OpenAI-compatible providers

M31A can target additional OpenAI-compatible endpoints. Provider selection is
exposed through:

- the `--provider <id>` CLI flag,
- the `M31A_PROVIDER`, `M31A_PROVIDER_API_KEY`, `M31A_PROVIDER_BASE_URL`,
  `M31A_PROVIDER_HEADERS`, and `M31A_PROVIDER_MODEL` environment variables,
- the provider registry in `@m31a/core`.

When using a custom provider, keep credentials in environment variables or the
secure credential store — never in a workspace `M31A.md` file or a committed
settings file.

## Model configuration

Model behavior is controlled by the `model` settings object:

```json
{
  "model": {
    "name": "nvidia/nemotron-3-ultra-550b-a55b",
    "thinkingEffort": "default",
    "contextWindow": 128000,
    "maxSessionTurns": -1,
    "compressionThreshold": 0.5
  }
}
```

See [Settings reference](../reference/settings.md) for all model keys, including
aliases, overrides, resolutions, and fallback chains in `modelConfigs`.

## Troubleshooting authentication

| Symptom | Resolution |
| --- | --- |
| "You must specify the NVIDIA_API_KEY environment variable" | Export the key or run `/auth`. |
| Rate-limit errors | Wait and retry; check your NVIDIA NIM quota. |
| Unknown model | Run `--list-models` and select a published NIM slug. |
| Key appears in tool output | Enable `security.environmentVariableRedaction.enabled`. |

## Next steps

Continue with the [quickstart](./quickstart.md).
