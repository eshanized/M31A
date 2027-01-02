---
title: Environment variables
description: Environment variables that affect M31A authentication, sandboxing, IDE integration, telemetry, and output.
---

M31A reads environment variables directly and through `.env` files. The list
below is a curated set of user-facing variables found in the source; additional
internal and test-only variables exist. Project `.env` files can be ignored with
`advanced.ignoreLocalEnv`.

## Authentication and model

| Variable | Purpose |
| --- | --- |
| `NVIDIA_API_KEY` | NVIDIA NIM API key. Required for default `nvidia-nim` authentication. |
| `NVIDIA_NIM_BASE_URL` | Override base URL for the `nvidia-nim` provider. |
| `NVIDIA_NIM_MODEL` | Override default model for `nvidia-nim`. |
| `GROQ_API_KEY` | Groq API key when using the `groq` provider. |
| `GROQ_BASE_URL` | Override base URL for the `groq` provider. |
| `GROQ_MODEL` | Override default model when `--provider groq` is selected. |
| `OPENROUTER_API_KEY` | OpenRouter API key when using the `openrouter` provider. |
| `OPENROUTER_BASE_URL` | Override base URL for the `openrouter` provider. |
| `OPENROUTER_MODEL` | Override default model when `--provider openrouter` is selected. |
| `TOKENROUTER_API_KEY` | TokenRouter API key when using the `tokenrouter` provider. |
| `TOKENROUTER_BASE_URL` | Override the TokenRouter base URL (defaults to `https://api.tokenrouter.com/v1`). |
| `TOKENROUTER_MODEL` | Override the default TokenRouter model ID. |
| `ORCAROUTER_API_KEY` | OrcaRouter API key when using the `orcarouter` provider. |
| `ORCAROUTER_BASE_URL` | Override the OrcaRouter base URL (defaults to `https://api.orcarouter.ai/v1`). |
| `ORCAROUTER_MODEL` | Override the default OrcaRouter model (defaults to `orcarouter/auto`). |
| `RAPIDROUTER_API_KEY` | RapidRouter API key when using the `rapidrouter` provider. |
| `RAPIDROUTER_BASE_URL` | Override the RapidRouter API base URL (defaults to `https://rapidrouter.ai/api/v1`). |
| `RAPIDROUTER_MODEL` | Override the default RapidRouter model (defaults to `rapidrouter/auto`). |
| `FREEAI_API_KEY` | FreeAI API key when using the `freeai` provider. |
| `FREEAI_BASE_URL` | Override the FreeAI API base URL (defaults to `https://www.freeai.com/api/v1`). |
| `FREEAI_MODEL` | Override the default FreeAI model (defaults to `auto/coding:free`). |
| `CLOUDFLARE_API_TOKEN` | Cloudflare API token used for Workers AI inference and model discovery. |
| `CLOUDFLARE_ACCOUNT_ID` | 32-character hexadecimal Cloudflare account ID used to build the account-scoped Workers AI endpoint. |
| `CLOUDFLARE_MODEL` | Override the default Cloudflare Workers AI model (defaults to `@cf/zai-org/glm-4.7-flash`). |
| `M31A_AUTH_OVERRIDE` | Internal auth-type handoff used during relaunch. |
| `M31A_DEFAULT_AUTH_TYPE` | Default authentication type. |
| `M31A_PROVIDER` | Active provider ID override (`nvidia-nim`, `groq`, `openrouter`, `tokenrouter`, `orcarouter`, `rapidrouter`, `cloudflare-workers-ai`, `freeai`, or custom). |
| `M31A_PROVIDER_API_KEY` | API key for a custom provider. |
| `M31A_PROVIDER_BASE_URL` | Base URL for a custom provider. |
| `M31A_PROVIDER_HEADERS` | Extra headers for a custom provider. |
| `M31A_PROVIDER_MODEL` | Model id for a custom provider. |
| `M31A_CUSTOM_HEADERS` | JSON-encoded custom request headers. |
| `M31A_API_HEADERS_TIMEOUT_MS` | Header timeout for API requests. |
| `M31A_MODEL` | Model override used when `--model` / provider-specific model overrides are not set. |
| `M31A_EMBEDDING_PROVIDER` | Independent embedding provider ID (defaults to the active chat provider; `nvidia-nim` preserves the legacy `nvidia/nv-embed-v1` default). |
| `M31A_EMBEDDING_MODEL` | Embedding model ID for the embedding provider. |
| `M31A_EMBEDDING_BASE_URL` | Embedding endpoint override for the embedding provider. |

## Sandboxing

| Variable | Purpose |
| --- | --- |
| `M31A_SANDBOX` | `true`, `docker`, `podman`, or a sandbox command. |
| `M31A_SANDBOX_PROXY_COMMAND` | Command that starts a proxy on `:::8877`. |
| `M31A_SANDBOX_IMAGE` | Override the sandbox container image. |
| `M31A_SANDBOX_IMAGE_TAG` | Override the sandbox image tag. |
| `SEATBELT_PROFILE` | macOS Seatbelt profile (default `permissive-open`). |
| `SANDBOX_MOUNTS` | Additional container mounts. |
| `SANDBOX_PORTS` | Additional exposed ports. |
| `SANDBOX_ENV` | Additional environment variables for the container. |
| `SANDBOX_FLAGS` | Extra CLI flags passed to the container runtime. |
| `SANDBOX_SET_UID_GID` | Map container user/group IDs to the host user (`true`/`false`). |
| `BUILD_SANDBOX` | Set to `1` to rebuild a custom sandbox. |
| `BUILD_SANDBOX_FLAGS` | Extra flags for the sandbox build. |

## Workspace and trust

| Variable | Purpose |
| --- | --- |
| `M31A_HOME` | Override the per-user configuration home. |
| `M31A_CONFIG_DIR` | Override the configuration directory. |
| `M31A_TRUST_WORKSPACE` | `true` or `false` to force workspace trust state. |
| `M31A_RESTRICTED_MODE` | Set to `true` to force untrusted/restricted workspace mode. |
| `M31A_SYSTEM_MD` | Additional system context content. |
| `M31A_WRITE_SYSTEM_MD` | Controls writing system context to disk. |
| `M31A_PLANS_DIR` | Directory used for plan artifacts in hooks. |
| `M31A_AUTO_FORMAT` | Disable automatic formatting when set to `false`. |
| `M31A_FORCE_FILE_STORAGE` | Force file-backed secret storage instead of OS keychain. |
| `M31A_SYSTEM_DEFAULTS_PATH` | Override the system defaults JSON file path. |
| `M31A_SYSTEM_SETTINGS_PATH` | Override the system settings JSON file path. |
| `M31A_TRUSTED_FOLDERS_PATH` | Override the trusted folders JSON file path. |
| `M31A_RUNTIME_DIR` | Override the runtime-state directory (sessions, checkpoints, project registry). In Docker/Podman sandboxes this must be an absolute host path and is mounted at `/home/node/.m31a-runtime` in the container; it must not be `~/.m31a` or its parent. Ignored under macOS Seatbelt, which uses `~/.cache/.m31a`. |

## Web and DevTools

| Variable | Purpose |
| --- | --- |
| `M31A_WEB_FETCH_MAX_BYTES` | Maximum decoded response body size for `web_fetch` (default `10485760`, range 1 KiB–50 MiB). |
| `M31A_LIGHTPANDA_BINARY` | Override the Lightpanda executable path for JS-rendered `web_fetch`. |
| `M31A_DEVTOOLS_PORT` | Override the `@m31a/devtools` inspector port. |
| `M31A_DEVTOOLS_INCLUDE_LOCALHOST` | Allow localhost traffic capture in `@m31a/devtools`. |

## Hub and remote gateway

| Variable | Purpose |
| --- | --- |
| `M31A_HUB_DATA_DIR` | Data directory for the hub daemon and schedules. |
| `M31A_REMOTE_DATA_DIR` | Data directory for M31A Remote Gateway state (`config.json`, `auth.json`, `sessions.json`, `tasks.json`). |
| `M31A_REMOTE_CLOUD_URL` | Default self-hosted M31A Remote Cloud relay URL for `m31a remote connect` / `m31a remote start --cloud`. |

## Telemetry and observability

| Variable | Purpose |
| --- | --- |
| `M31A_TELEMETRY_ENABLED` | Enable telemetry. |
| `M31A_TELEMETRY_OUTFILE` | Write telemetry to a file. |
| `M31A_TELEMETRY_TARGET` | Telemetry target. |
| `M31A_TELEMETRY_OTLP_ENDPOINT` | OTLP endpoint. |
| `M31A_TELEMETRY_OTLP_HEADERS` | OTLP headers. |
| `M31A_TELEMETRY_OTLP_PROTOCOL` | OTLP protocol. |
| `M31A_TELEMETRY_TRACES_ENABLED` | Enable traces. |
| `M31A_TELEMETRY_LOG_PROMPTS` | Log prompt content (avoid with sensitive data). |
| `M31A_DEBUG` | Enable debug logging. |
| `M31A_DEBUG_LOG_FILE` | Write debug logs to this file. |
| `M31A_ACTIVITY_LOG` | Activity log output target. |
| `M31A_ACTIVITY_LOG_TARGET` | Activity log destination. |
| `M31A_CONTEXT_TRACE_DIR` | Directory for writing context tracing debug output. |
| `M31A_STRICT_TELEMETRY_LIMITS` | Enforce strict telemetry payload/attribute limits. |
| `M31A_MEMORY_MONITOR_INTERVAL` | Interval for memory monitoring telemetry. |
| `M31A_EVENT_LOOP_MONITOR_ENABLED` | Enable event-loop lag monitoring telemetry. |
| `M31A_TRANSPARENCY_OUT_DIR` | Override output directory for `npm run transparency:generate` (default `dist/transparency`). |

## Terminal and rendering

| Variable | Purpose |
| --- | --- |
| `NO_COLOR` | Disable color output. |
| `FORCE_COLOR` | Force color output. |
| `TERM` / `COLORTERM` | Terminal capability detection. |
| `M31A_REDUCED_MOTION` | Reduce UI spinner/animation updates when set. |
| `M31A_ICON_MODE` | Override terminal icon mode (e.g. `ascii` or `nerd-font`); takes precedence over `ui.iconMode`. |
| `M31A_NO_FONT_INSTALL` | Set to `1` to skip automatic per-user Cascadia Mono NF font installation on Windows. |
| `M31A_NO_RELAUNCH` | Disable automatic process relaunching (used by hub, remote gateway, schedules, and ACP adapters). |
| `DEBUG` | General debug flag; excluded from project context by default. |
| `CI` / `GITHUB_ACTIONS` | CI environment detection. |

## Precedence

Environment variables generally override file settings, and command-line flags
override environment variables. For example, `--skip-trust` sets
`M31A_TRUST_WORKSPACE=true` for the current process.

## Next steps

See [Sandboxing](/en/guides/sandboxing) and
[Configuration](/en/guides/configuration) for the corresponding settings.
