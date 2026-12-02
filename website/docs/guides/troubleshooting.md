---
title: Troubleshooting
description: Diagnose common M31A installation, authentication, tool, and UI issues.
---

## Command not found

- Confirm Node.js `>=20` and reinstall with `npm install -g m31a`.
- If running from source, use `npm run build && npm start` or the bundled
  `node bundle/m31a.js`.
- On Windows, ensure the npm global bin directory is on `PATH`.

## Authentication failures

- Export `NVIDIA_API_KEY` or run `/auth`.
- Run `m31a --list-models` to confirm credentials reach the NIM endpoint.
- Check quota and rate limits; NVIDIA NIM rate-limit errors are surfaced with a
  dedicated message.
- For custom providers, verify `M31A_PROVIDER_*` variables.

## Tools are denied

- Check whether the workspace is trusted (`/permissions trust`).
- Inspect the active mode with `/policies list` and `Shift+Tab`.
- Review `tools.allowed`, `tools.exclude`, and `admin` restrictions.
- In `plan` mode, writes and shell commands are intentionally blocked.

## Sandbox errors

- Verify the sandbox provider is installed and on `PATH`.
- Run `npm run build:all` once to build the sandbox image.
- For Podman, ensure rootless operation is configured.
- With `SEATBELT_PROFILE`, confirm the profile name matches a built-in or a
  `.m31a/sandbox-macos-<profile>.sb` file.

## UI rendering problems

- Try `ui.useAlternateBuffer: false` or `/terminal-setup`.
- Set `NO_COLOR=true` when capturing output in CI.
- Enable `ui.accessibility.screenReader` or `--screen-reader` for plain-text
  output.
- Toggle Markdown rendering with `Alt+M` and copy mode with `F9`.
- Press `F12` to open the debug console and `F8` to dump the current frame.

## Session issues

- Use `--list-sessions` to find available records.
- `--resume`, `--session-id`, and `--session-file` cannot be combined.
- If context grows too large, use `/compress` and review
  `model.compressionThreshold`.
- Check `general.sessionRetention` if old sessions disappear.

## Extension and MCP problems

- Run `m31a mcp list` and `/mcp schema` to inspect servers.
- Reload with `/mcp reload` or `/extensions reload`.
- Validate local extensions with `m31a extensions validate <path>`.

## WebFetch and Lightpanda issues

- **Lightpanda executable not found** — install Lightpanda separately from
  [lightpanda-io/browser#install](https://github.com/lightpanda-io/browser#install)
  and place it on `PATH`, or configure `web.lightpanda.executable`. In
  `web.renderer: "auto"`, M31A falls back to the HTTP response when Lightpanda is
  missing; explicit `web.renderer: "lightpanda"` reports the missing-executable
  error.
- **Native Windows error** — Lightpanda has no native Windows binary. Run M31A
  inside WSL2 or set `web.renderer` to `"http"` or `"auto"`.
- **Linux dynamic-linker / glibc errors** — prebuilt Linux Lightpanda binaries
  require glibc (`x86_64` / `aarch64`) and will not run on musl distributions
  such as Alpine without a glibc environment.
- **Bot challenges, `robots.txt`, or private-network blocks** — M31A always runs
  Lightpanda with `--obey-robots` and `--block-private-networks` and does not
  bypass bot challenges or CAPTCHAs.
- **Web search still requires `EXA_API_KEY`** — Lightpanda only renders pages
  for `web_fetch`; `google_web_search` remains separate and requires `EXA_API_KEY`.

## Still stuck

- Search [GitHub Issues](https://github.com/eshanized/M31A/issues).
- Use `/bug` to generate a report with redacted environment details.
- Report security issues privately through
  [GitHub Security Advisories](https://github.com/eshanized/M31A/security/advisories).

## Next steps

Review the [FAQ](../reference/faq.md) for additional answers.
