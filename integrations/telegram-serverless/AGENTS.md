# M31A Telegram Serverless — Agent & Runtime Rules

This directory is an independently deployable **Telegram Serverless**
(`tgcloud`) project.

## Hard Runtime Constraints

1. Modules inside `tgcloud/` run in Telegram's isolated V8 runtime.
2. **Do not** import Node.js built-ins (`node:fs`, `node:child_process`,
   `node:crypto`, `node:path`, etc.) or npm packages inside `tgcloud/`.
3. Only import platform modules (`sdk`, `sdk/db`) and relative ESM files ending
   in `.js`.
4. All outbound HTTP calls must use `import { fetch } from 'sdk'`. Note that
   `sdk`'s `fetch` does not reject on HTTP 4xx/5xx; check `response.ok`
   explicitly.
5. `tgcloud/schema.js` uses `sdk/db` SQLite tables without foreign-key
   enforcement. Maintain referential integrity in handler code.
6. Never move M31A agent execution, tool execution, or model API keys into
   `tgcloud/`. This backend is strictly a remote Telegram UI adapter
   communicating with the local M31A Remote Gateway over authenticated HTTPS.
7. Never commit `tgcloud/lib/config.js` or real credentials. Always edit
   `tgcloud/lib/config.js` locally from `tgcloud/lib/config.example.js`.
8. Keep `callback_data` payloads strictly within Telegram's 64-byte limit
   (`ap:a:<id>` / `ap:r:<id>`).
9. Deploy code with `npx tgcloud push` and apply schema changes separately with
   `npx tgcloud migrate`.
