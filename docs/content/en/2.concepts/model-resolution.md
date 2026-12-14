---
title: Model resolution
description: How aliases, model definitions, ID resolutions, fallback chains, and thinking effort turn a model request into a call on the active provider.
---

When M31A says "model," it may mean a user-facing alias, a configuration alias,
a concrete NIM model ID, or a position in a fallback chain. The resolution
system keeps those distinct.

Main source files:

| File | Responsibility |
| --- | --- |
| `packages/core/src/providers/registry.ts` | Built-in (`nvidia-nim`, `groq`, `openrouter`, `tokenrouter`, `orcarouter`, `rapidrouter`, `cloudflare-workers-ai`) and custom provider definitions. |
| `packages/core/src/providers/catalogue/` | Per-provider discovery adapters, normalization, disk caching, and `ModelCatalogueService`. |
| `packages/core/src/providers/openaiChatGenerator.ts` | Generic OpenAI chat-completions generator (used for Groq, OpenRouter, TokenRouter, OrcaRouter, RapidRouter, Cloudflare Workers AI, and custom endpoints). |
| `packages/core/src/services/modelConfigService.ts` | Alias chains, overrides, ID resolution, chains. |
| `packages/core/src/config/defaultModelConfigs.ts` | Built-in aliases, definitions, resolutions, chains. |
| `packages/core/src/config/models.ts` | Short aliases and the default NIM model. |
| `packages/core/src/availability/policyHelpers.ts` | Fallback chain selection and slicing. |
| `packages/core/src/core/nvidiaNimProtocolHelpers.ts` | NIM thinking effort to provider-specific fields. |

## 1. Two kinds of aliases

There are two layers that both call something an alias:

**Short aliases** in `packages/core/src/config/models.ts` are `auto`, `pro`,
`flash`, and `flash-lite`. Resolution is **provider-aware**
(`packages/core/src/providers/modelResolution.ts`): aliases and empty values
resolve within the active provider, never to another provider's model. For the
default `nvidia-nim` provider they keep their legacy behavior and resolve to
`nvidia/nemotron-3-ultra-550b-a55b`. For other providers, precedence is:
explicit model → provider-qualified saved selection → provider env/default
model → configured active model → documented provider default. If a provider
has no configured or documented default model (for example Groq without
`GROQ_MODEL` or a saved selection), resolution fails with a clear
"select a model for this provider" error instead of inventing a NIM fallback.
Concrete model IDs always pass through unchanged. With
`experimental.dynamicModelConfiguration` enabled, `resolveModel()` delegates to
`modelConfigService.resolveModelId()` on the NIM path.

Provider defaults are isolated: choosing `--provider orcarouter` without
`--model` selects `orcarouter/auto`; choosing `--provider rapidrouter` selects
`rapidrouter/auto`. These provider-qualified model IDs are distinct from
M31A's NIM `auto` alias. NIM aliases and thinking extensions are not rewritten
into router requests. `ORCAROUTER_MODEL` and `RAPIDROUTER_MODEL` override only
their respective provider defaults.

**Configuration aliases** in `modelConfigs.aliases` are named presets that can
inherit from a parent through `extends`. `ModelConfigService` builds the chain
from root to leaf and merges configs as it walks, so children override parents.

Built-in examples include:

| Alias | Extends | Notable config |
| --- | --- | --- |
| `base` | — | `temperature: 0`, `topP: 1` |
| `chat-base` | `base` | Thoughts on, 8192 thinking budget, `temperature: 1`, `topP: 0.95`, `topK: 64` |
| `flash-base` | `base` | Pins the default model ID |
| `classifier` | `base` | `flash-lite`, small output and thinking budget |
| `prompt-completion` | `base` | `flash-lite`, zero thinking budget |
| `summarizer-default` | `base` | `flash-lite`, 2000 output tokens |
| `chat-compression-default` | — | Pins the default model ID |

`customAliases` are merged over built-in aliases, and other runtime subsystems
can register additional aliases programmatically. Alias chains are
depth-limited to 100 entries.

## 2. Overrides

Overrides match a `ModelConfigKey`: `model`, optional `overrideScope` (for
example a subagent name), and `isRetry`. Each override assigns a level based on
where it matches in the alias hierarchy, then applies in order of level,
specificity, and declaration order. Every field is treated equally, so a more
specific override can even change the target model.

The built-in override is:

```text
match: { model: "chat-base", isRetry: true }
=> temperature: 1
```

Set `modelConfigs.overrides` and `modelConfigs.customOverrides` in settings to
add your own. This is an advanced feature; verify with `/model list` and a
headless probe before relying on it in automation.

## 3. Model definitions

`modelDefinitions` is metadata, not routing logic. Each entry can declare
`displayName`, `tier` (`pro`, `flash`, `flash-lite`, `custom`, `auto`), `family`,
`isPreview`, `isVisible`, `dialogDescription`, and `features` such as
`thinking` and `multimodalToolUse`.

`ModelConfigService.getAvailableModelOptions()` uses these entries, filtered by
resolution context (for example `hasAccessToPreview`), to populate the TUI and
ACP model lists. Hidden aliases such as `pro` and `flash` exist in the registry
but are not shown as separate choices.

## 4. ID resolutions

`modelIdResolutions` maps a requested name to a concrete ID:

```json
{
  "modelConfigs": {
    "modelIdResolutions": {
      "auto": {
        "default": "nvidia/nemotron-3-ultra-550b-a55b",
        "contexts": [
          {
            "condition": {"requestedModels": ["my-favorite"]},
            "target": "my-provider/my-model"
          }
        ]
      }
    }
  }
}
```

`resolveModelId()` walks `contexts` in order and returns the first `target`
whose condition matches; otherwise it returns `default`. If the requested name
has no resolution entry, it is returned unchanged. `classifierIdResolutions`
works the same way for classifier tiers and falls back to regular model
resolution when absent. Conditions can test flags such as `useCustomTools`,
`hasAccessToPreview`, and `requestedModels`.

On the NIM provider the built-in short aliases resolve to the single default
NIM model. On other providers, customization comes from the provider's own
configuration (model env var, saved `model.name`/`model.provider` selection, or
explicit `--model`), not from NIM resolutions; dynamic resolutions targeting
the NIM default are remapped onto the active provider for internal roles.

## 5. Fallback chains

`modelChains` maps a chain name to an ordered list of `ModelPolicy` entries.
Each entry declares a model, `isLastResort`, optional `maxAttempts`, `actions`
(`prompt` or `silent`) per failure kind, and `stateTransitions` per failure kind.

Built-in chains:

| Chain | Behavior |
| --- | --- |
| `default` | One last-resort model; prompts on every failure kind. |
| `auto-default` | One last-resort model with `maxAttempts: 3`; silent on transient failures with `sticky_retry`. |
| `lite` | One last-resort model; silent on all failure kinds. |

`applyModelSelection()` chooses a chain:

- In the dynamic path, `flash-lite` requests use `lite`; auto-preferred or
  auto-configured models use a chain named after the configured alias or
  `auto-default`; otherwise it falls back to a single-model chain.
- `resolveChain()` resolves each entry's model ID through `modelIdResolutions`
  before use.
- `applyDynamicSlicing()` rotates the chain so the currently resolved model is
  first. Auto and same-family selections wrap around; a model that is not in
  the chain produces a single-model chain with only that model.
- In Plan Mode, chain actions are replaced with silent actions.

`experimental.dynamicModelConfiguration` is off by default, so the legacy
hard-coded chain selection is used unless you opt in.

## 6. Provider-qualified selection & thinking effort

Models are uniquely qualified by `{ providerId, modelId }`. When the active
provider is `nvidia-nim`, aliases (`auto`, `pro`, `flash`, `flash-lite`) resolve
through `modelIdResolutions`, and `resolveNimThinkingBodyPatch()` maps
`model.thinkingEffort` (`default`, `off`, `minimal`, `low`, `medium`, `high`) to
NIM-specific fields (`reasoning_effort`, `reasoning_budget`,
`chat_template_kwargs`).

For non-NIM built-in providers (`groq`, `openrouter`, `tokenrouter`,
`orcarouter`, `cloudflare-workers-ai`) and generic `openai-chat` custom
providers, selected model IDs are sent verbatim to the active provider's
endpoint via `OpenAICompatibleChatGenerator` without inheriting NIM-only body
extensions (`top_k`, `chat_template_kwargs`, `reasoning_budget`, empty
`tools: []`). Custom OpenAI-compatible providers use the generic generator
directly, not the NIM adapter with extensions disabled. Atomic runtime
switching is performed by `Config.selectModel()`.

Internal agents and helper roles (engineering agents, codebase investigator,
browser agent, skill extraction, compression, summarization, classification,
loop detection, prompt completion) inherit the active provider's resolved
model through the same mechanism; explicit per-agent model overrides still
win. Fallback candidates belong to the active provider — there is no implicit
cross-provider substitution.

Embeddings are configured independently of chat (`model.embeddingProvider`,
`model.embeddingModel`, `model.embeddingBaseUrl`, or `M31A_EMBEDDING_*`
environment variables). The legacy NIM default `nvidia/nv-embed-v1` applies
only when the embedding provider is `nvidia-nim`; chat-only providers without
embedding configuration fail with a clear configuration error.

## 7. Verifying resolution

```bash
m31a --list-models
m31a models providers
m31a models list --all
m31a models list --provider groq --output-format json
m31a models refresh --all
m31a -p "Reply with one word" --model nvidia/nemotron-3-ultra-550b-a55b -o json
```

In the TUI, `/model` opens the provider-grouped model browser (with live
type-to-filter fuzzy search, `*` / `Ctrl+F` favorites, recent selections,
pricing/capability metadata, `Ctrl+R` refresh, and `Tab` persistence), while
`/model set <name> [--provider <id>] [--persist]` applies a direct selection.
`GROQ_MODEL`, `OPENROUTER_MODEL`, `TOKENROUTER_MODEL`, `ORCAROUTER_MODEL`,
`CLOUDFLARE_MODEL`, `NVIDIA_NIM_MODEL`, and `M31A_MODEL` override the starting
model for their respective provider scopes; `--model` takes precedence. For
custom gateways, see [Custom provider](/en/tutorials/custom-provider).

## Next steps

- Read [The agent loop](/en/concepts/agent-loop) for where resolution happens.
- Read [Settings reference](/en/reference/settings) for `modelConfigs` keys.
- Read [Custom provider](/en/tutorials/custom-provider) for a concrete setup.
