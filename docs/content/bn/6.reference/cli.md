---
title: CLI রেফারেন্স
description: M31A কমান্ড-লাইন ফ্ল্যাগ, সাবকমান্ড, এবং ভ্যালিডেশন রুলের সম্পূর্ণ রেফারেন্স।
---

M31A-এর CLI yargs দিয়ে তৈরি। পার্সার `packages/cli/src/config/config.ts`-এ ডিফাইন করা আছে।

## সারসংক্ষেপ

```text
m31a [options] [query..]
m31a <subcommand> [options]
```

`m31a` কে কোনো সাবকমান্ড ছাড়া চালালে ইন্টারঅ্যাক্টিভ TUI খুলে। একটি পজিশনাল কোয়েরি TUI-কে একটি প্রাথমিক প্রম্পটের সাথে খুলে; নন-ইন্টারঅ্যাক্টিভ এক্সিকিউশনের জন্য `-p/--prompt` ব্যবহার করুন।

## গ্লোবাল অপশন

| অপশন | এলিয়াস | বর্ণনা |
| --- | --- | --- |
| `--version` | `-v` | M31A ভার্সন প্রিন্ট করুন এবং বের হোন। |
| `--help` | `-h` | সাহায্য দেখান এবং বের হোন। |
| `--debug` | `-d` | ডিবাগ কনসোল খুলুন (`F12` দিয়েও উপলব্ধ)। |

## মডেল এবং প্রোভাইডার

| অপশন | এলিয়াস | বর্ণনা |
| --- | --- | --- |
| `--model <name>` | `-m` | একটি মডেল স্লাগ, এলিয়াস, বা কনফিগার্ড মডেল বেছে নিন। |
| `--provider <id>` | — | `nvidia-nim`, `groq`, `openrouter`, `tokenrouter`, `orcarouter`, `cloudflare-workers-ai`, অথবা কনফিগার করা custom provider বেছে নিন (ডিফল্ট `nvidia-nim`)। |
| `--list-models` | — | উপলব্ধ মডেল লিস্ট করুন এবং বের হোন। |

## এক্সিকিউশন মোড

| অপশন | এলিয়াস | বর্ণনা |
| --- | --- | --- |
| `--prompt <text>` | `-p` | দেয়া প্রম্পটসহ নন-ইন্টারঅ্যাক্টিভলি (হেডলেস) চালান। |
| `--prompt-interactive <text>` | `-i` | একটি প্রম্পট এক্সিকিউট করুন, তারপর ইন্টারঅ্যাক্টিভ মোডে চালিয়ে যান। |
| `--acp` | — | এজেন্ট ক্লায়েন্ট প্রোটোকল সার্ভার শুরু করুন। |
| `--experimental-acp` | — | `--acp`-র জন্য ডিপ্রিকেটেড এলিয়াস। |

## সিকিউরিটি এবং পলিসি

| অপশন | এলিয়াস | বর্ণনা |
| --- | --- | --- |
| `--approval-mode <mode>` | — | `default`, `auto_edit`, `yolo`, বা `plan`। |
| `--yolo` | `-y` | সব অ্যাকশন অটো-আপ্রুভ করুন (`--approval-mode yolo`-এর সমতুল্য)। |
| `--sandbox` | `-s` | স্যান্ডবক্সে চালান। |
| `--skip-trust` | — | বর্তমান ওয়ার্কস্পেসকে এই সেশনের জন্য ট্রাস্ট করুন। |
| `--policy <path>` | — | অতিরিক্ত পলিসি ফাইল বা ডিরেক্টরি; রিপিটেবল/কমা-সেপারেটেড। |
| `--admin-policy <path>` | — | অতিরিক্ত অ্যাডমিন পলিসি ফাইল বা ডিরেক্টরি। |
| `--allowed-mcp-server-names <list>` | — | সীমাবদ্ধ করুন যে কোন MCP সার্ভার লোড হতে পারে। |
| `--allowed-tools <list>` | — | ডিপ্রিকেটেড; পলিসি ইঞ্জিন ব্যবহার করুন। |

## ওয়ার্কস্পেস এবং সেশন

| অপশন | এলিয়াস | বর্ণনা |
| --- | --- | --- |
| `--worktree [name]` | `-w` | একটি নতুন git ওয়ার্কট্রিতে শুরু করুন (`experimental.worktrees` প্রয়োজন)। |
| `--include-directories <list>` | — | ওয়ার্কস্পেস কনটেক্স্টে ডিরেক্টরি যোগ করুন। |
| `--resume [value]` | `-r` | `latest` বা সেশন ইনডেক্স রিজিউম করুন; बेयर ফ্ল্যাগ মানে `latest`। |
| `--session-file <path>` | — | JSON ফাইল থেকে সেশন লোড করুন। |
| `--session-id <id>` | — | একটি কাস্টম UUID-এর মতো id-সহ সেশন শুরু করুন। |
| `--list-sessions` | — | এই প্রজেক্টের জন্য সেশন লিস্ট করুন এবং বের হোন। |
| `--delete-session <index>` | — | ইনডেক্স দিয়ে সেশন ডিলিট করুন। |

## এক্সটেনশন এবং আউটপুট

| অপশন | এলিয়াস | বর্ণনা |
| --- | --- | --- |
| `--extensions <list>` | `-e` | সীমাবদ্ধ করুন যে কোন এক্সটেনশন লোড হবে। |
| `--list-extensions` | `-l` | এক্সটেনশন লিস্ট করুন এবং বের হোন। |
| `--output-format <format>` | `-o` | `text`, `json`, বা `stream-json`। |
| `--screen-reader` | — | প্লেইন-টেক্সট, স্ক্রিন-রিডার-ফ্রেন্ডলি আউটপুট। |
| `--raw-output` | — | আউটপুট স্যানিটাইজেশন ডিজেবল করুন (সিকিউরিটি ওয়ার্নিং)। |
| `--accept-raw-output-risk` | — | `--raw-output` ওয়ার্নিং দমন করুন। |

লুকানো টেস্টিং ফ্ল্যাগ (`--fake-responses`, `--fake-responses-non-strict`, `--record-responses`, `--isCommand`) সাধারণ ব্যবহারের জন্য নয়।

## ভ্যালিডেশন রুল

পার্সার সেই কম্বিনেশনগুলোকে রিজেক্ট করে যা অস্পষ্ট বা অনসেফ:

- `--resume`, `--session-id`, এবং `--session-file` পারস্পরিকভাবে এক্সক্লুসিভ।
- একটি পজিশনাল প্রম্পট `--prompt`-এর সাথে কাম্বাইন করা যাবে না।
- `--prompt` `--prompt-interactive`-এর সাথে কাম্বাইন করা যাবে না।
- `--yolo` `--approval-mode`-এর সাথে কাম্বাইন করা যাবে না; `--approval-mode=yolo` ব্যবহার করুন।
- `--output-format` অবশ্যই `text`, `json`, বা `stream-json` হতে হবে।
- `--worktree`-র জন্য `experimental.worktrees` এনাবল থাকতে হবে।

## সাবকমান্ড

### `m31a mcp`

```text
m31a mcp add <name> <commandOrUrl> [args...]
m31a mcp remove <name>
m31a mcp list
m31a mcp enable <name>
m31a mcp disable <name>
```

### `m31a extensions`

এলিয়াস: `m31a extension`।

```text
m31a extensions install <source>
m31a extensions uninstall <name>
m31a extensions list
m31a extensions update [name]
m31a extensions disable <name>
m31a extensions enable <name>
m31a extensions link <path>
m31a extensions new <name>
m31a extensions validate <path>
m31a extensions config <name>
```

### `m31a skills`

এলিয়াস: `m31a skill`।

```text
m31a skills list [--all]
m31a skills enable <name>
m31a skills disable <name> [--scope]
m31a skills install <source> [--scope] [--path]
m31a skills link <path>
m31a skills uninstall <name> [--scope]
```

### `m31a hooks`

```text
m31a hooks migrate
```

### `m31a models`

```text
m31a models
m31a models providers [-o text|json]
m31a models list [--provider <id>] [--all] [--refresh] [-o text|json]
m31a models refresh [--provider <id>] [--all] [-o text|json]
```

### `m31a space`

M31A Engineering Workspace (`.m31a/.space/`) এবং লাইফসাইকেল স্টেট পরিচালনা করুন:

```text
m31a space status [--json]
m31a space init [--depth lightweight|standard|comprehensive] [--goal <text>] [--json]
m31a space discover [--depth lightweight|standard|comprehensive] [--json]
m31a space consistency [--json]
m31a space stale [--json]
m31a space plan-review <planPath> [--wp <id>] [--json]
m31a space verify [--name <label>] [--task <id>] [--wp <id>] [--milestone <id>] [--json] -- <command> [args...]
m31a space accept <milestone|work_package|task> <targetId> <accepted|rejected|changes_requested|partially_accepted|not_applicable> --reviewer <name> --rationale <text> [--unmet <criterion>...] [--json]
```

দেখুন [Engineering Workspace](/bn/guides/engineering-workspace)।

### `m31a hub`

```text
m31a hub [status|start|stop|ensure]
```

ডিফল্ট অ্যাকশন: `status`।

### `m31a schedule`

```text
m31a schedule create <name> <cron> <prompt...>
m31a schedule list
m31a schedule delete <id>
m31a schedule trigger <id>
m31a schedule tick
```

ডিফল্ট অ্যাকশন: `list`।

### `m31a connect`

```text
m31a connect list
m31a connect start <connector>
m31a connect stop <connector>
m31a connect send <connector> <channel> <text...>
```

ডিফল্ট অ্যাকশন: `list`।

### `m31a remote`

```text
m31a remote setup [--mode serverless|relay] [--public-url <url>] [--cloud-url <url>] [--bot-token <tok>] [--tgcloud-dir <dir>] [--yes]
m31a remote start [--foreground] [--host <addr>] [--port <port>] [--cloud] [--cloud-url <url>]
m31a remote connect [--cloud-url <url>] [--ttl <sec>] [--host <addr>] [--port <port>]
m31a remote stop
m31a remote status [--json]
m31a remote pair [--ttl <sec>] [--list] [--revoke [userId|all]]
m31a remote workspaces [list|add [id] <path> [--name <name>]|remove <id>]
m31a remote config [show|set ...|set-bot-token [--bot-token <tok>]|clear-bot-token|rotate-secret|show-secret]
m31a remote doctor
```

ডিফল্ট অ্যাকশন: `status`। দেখুন [Telegram Remote Assistant](/bn/integrations/telegram-remote-assistant)।

## উদাহরণ

```bash
m31a
m31a -m nvidia/nemotron-3-ultra-550b-a55b
m31a --approval-mode auto_edit
m31a --include-directories ../lib,../shared
m31a --worktree
m31a --resume latest
m31a -p "এই কোডবেসের আর্কিটেকচার ব্যাখ্যা করুন" -o json
```

## পরবর্তী ধাপ

- ইন-অ্যাপ কমান্ডের জন্য [স্ল্যাশ কমান্ড](/bn/guides/slash-commands)।
- স্থায়ী কনফিগারেশনের জন্য [সেটিংস](/bn/reference/settings)।