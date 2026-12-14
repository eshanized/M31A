---
title: পলিসি ফাইল ফরম্যাট
description: TOML রুল ফরম্যাট, টিয়ার প্রেসিডেন্স, ম্যাচ সেম্যান্টিক্স, এবং পলিসি ডিসকভারি পথ।
---

M31A পলিসি হলো কোর পলিসি ইঞ্জিন দ্বারা পার্স করা TOML ফাইল। লোডার `packages/core/src/policy/toml-loader.ts`; ইভ্যালুয়েশন `policy-engine.ts` এবং `config.ts`-এ।

## ফাইল ডিসকভারি

| স্কোপ | পথ |
| --- | --- |
| বিল্ট-ইন ডিফল্টস | `<কোর প্যাকেজ>/policies/` |
| ইউজার | `~/.m31a/policies/` |
| ওয়ার্কস্পেস | `<প্রজেক্ট>/.m31a/policies/` |
| সিস্টেম/অ্যাডমিন | macOS `/Library/Application Support/M31A/policies`, Windows `C:\ProgramData\m31a\policies`, Linux `/etc/m31a/policies` |
| UI "সর্বদা অনুমতি দাও" | ইউজার বা ওয়ার্কস্পেস পলিসি ডিরেক্টরিতে `auto-saved.toml` |

একটি পলিসি পথ একটি ডিরেক্টরি হতে পারে (শুধু `.toml` দিয়ে শেষ হওয়া ফাইলগুলো পড়া হয়, নন-রিকারসিভলি) বা একটি একক `.toml` ফাইল। মিসিং পথ কোনো রুল অবদান করে না। অতিরিক্ত পথ `policyPaths`, `adminPolicyPaths`, `--policy`, এবং `--admin-policy` থেকে আসে।

## মিনিমাল রুল

```toml
[[rule]]
toolName = "glob"
decision = "allow"
priority = 100
```

## রুল ফিল্ডস

| ফিল্ড | টাইপ | নোটস |
| --- | --- | --- |
| `toolName` | স্ট্রিং বা অ্যারে | আবশ্যক। `*` সকল টুলসহ ম্যাচ করে; অ্যারে প্রতি নামের জন্য একটি রুলে এক্সপ্যান্ড হয়। |
| `decision` | স্ট্রিং | আবশ্যক। `allow`, `deny`, বা `ask_user`। |
| `priority` | ইন্টিজার | আবশ্যক, `0..999`; `tier + priority / 1000`-এ কনভার্ট হয়। |
| `subagent` | স্ট্রিং | সাবএজেন্ট আইডেন্টিটির সাথে ম্যাচ করে। |
| `mcpName` | স্ট্রিং | রুলকে ফুলি-কোয়ালিফাইড MCP টুল নেমে রূপান্তর করে। |
| `argsPattern` | স্ট্রিং | টুল আর্গুমেন্টের স্টেবল JSON-এর বিরুদ্ধে ম্যাচ করা RE2-সামঞ্জস্যপূর্ণ রেগেক্স। |
| `commandPrefix` | স্ট্রিং বা অ্যারে | শুধু `run_shell_command` এর সাথে; `argsPattern` এবং `commandRegex` এর সাথে পারস্পরিকভাবে এক্সক্লুসিভ। |
| `commandRegex` | স্ট্রিং | `commandPrefix` এর মতোই সীমাবদ্ধতা। |
| `modes` | অ্যারে | অপশনাল ফিল্টার: `default`, `autoEdit`, `yolo`, `plan`। |
| `interactive` | বুলিয়ান | `true` = শুধু ইন্টারঅ্যাক্টিভ সেশন, `false` = শুধু নন-ইন্টারঅ্যাক্টিভ। |
| `toolAnnotations` | টেবিল | প্রতিটি কি/মান টুলের এনোটেশনর সাথে মিলতে হবে। |
| `allowRedirection` | বুলিয়ান | ক্যামেলকেস জয় করে; ডিপ্রিকেটেড `allow_redirection` অ্যাক্সেপ্ট করা হয়। |
| `allowCommandSubstitution` | বুলিয়ান | ক্যামেলকেস জয় করে; ডিপ্রিকেটেড ফরম অ্যাক্সেপ্ট করা হয়। |
| `denyMessage` | স্ট্রিং | রুল কল ডিনি করলে দেখায় এমন মেসেজ। |

## উদাহরণ রুল

```toml
# সব মোডে সকল রিড-ওনলি সার্চ টুলের অনুমতি দিন।
[[rule]]
toolName = ["glob", "grep_search", "read_file", "list_directory"]
decision = "allow"
priority = 100
modes = ["default", "autoEdit", "plan"]

# একটি সংকীর্ণ স্কোপড শেল কমান্ড অনুমতি দিন।
[[rule]]
toolName = "run_shell_command"
commandPrefix = "git status"
decision = "allow"
priority = 220

# একটি সহায়ক মেসেজসহ একটি ধ্বংসাত্মক কমান্ড প্যাটার্ন ব্লক করুন।
[[rule]]
toolName = "run_shell_command"
argsPattern = "(?s).*rm\\s+-rf.*"
decision = "deny"
priority = 300
denyMessage = "Destructive removal is blocked by workspace policy."
```

## টিয়ার প্রেসিডেন্স

রুল ডিক্রিজিং ইফেক্টিভ প্রায়োরিটি অনুযায়ী সর্টেড হয় এবং **প্রথম ম্যাচিং রুল জয় করে**। প্রায়োরিটি ব্যান্ড স্কোপ শক্তি এনকোড করে:

| টিয়ার | স্কোপ |
| --- | --- |
| `1.x` | বিল্ট-ইন ডিফল্টস |
| `2.x` | ওয়ার্কস্পেস |
| `3.x` | ইউজার |
| `4.x` | অ্যাডমিন |

তাই অ্যাডমিন রুল ইউজার রুলকে ওভাররাঙ্ক করে, যা ওয়ার্কস্পেস এবং বিল্ট-ইন রুলকে ওভাররাঙ্ক করে। জেনারেটেড রুল পরিচিত স্লটে থাকে: এক্সক্লুডেড MCP সার্ভার `3.9`, `--exclude-tools` `3.4`, কনফার্মেশন-রিকোয়ার্ড `3.35`, `--allowed-tools` `3.3`, কোর টুলস `3.25`, ট্রাস্টেড MCP `3.2`, অ্যালোড MCP `3.1`, এবং "সর্বদা অনুমতি দাও" `2.95` (ওয়ার্কস্পেস ব্যান্ড)।

## ম্যাচ সেম্যান্টিক্স

- টুল নাম সঠিকভাবে, ওয়াইল্ডকার্ডের মাধ্যমে, বা লিগ্যাসি এলিয়াসের মাধ্যমে ম্যাচ করে।
- `invoke_agent`-এর জন্য, সাবএজেন্ট নাম ভার্চুয়াল এলিয়াস হিসেবে ইনজেক্ট করা হয় যাতে রুল একটি নির্দিষ্ট এজেন্ট টার্গেট করতে পারে।
- `mcpName` আইডেন্টিটি সার্ভার মেটাডেটার বিরুদ্ধে স্ট্রিক্টলি চেক করা হয়।
- কোনো ম্যাচিং রুল নেই মানে ইন্টারঅ্যাক্টিভলি `ask_user` এবং নন-ইন্টারঅ্যাক্টিভলি `deny`। `yolo` মোডে ডিফল্ট `allow` হয়ে যায়।
- শেল কমান্ড রিডাইরেকশন এবং কমান্ড-সাবস্টিটিউশন চেকও পাস করে।

## সেফটি চেকার

পলিসি `[[safety_checker]]` এন্ট্রিও ডিফাইন করতে পারে যাতে একটি `[safety_checker.checker]` সাব-টেবিল থাকে:

- `type = "in-process"` সহ `name` `allowed-path`, `conseca`, বা `plan-mode-command-guard`،
- `type = "external"` সহ যেকোনো কমান্ড নাম,
- অপশনাল `required_context` এবং `config`।

## স্যান্ডবক্স পলিসি

`~/.m31a/policies/sandbox.toml`-এ একটি আলাদা স্কিমা `[modes.plan|default|accepting_edits]` সেকশন (`network`, `readonly`, `approvedTools`, অপশনাল `allowOverrides`, `yolo`) এবং একটি নর্মালাইজড কমান্ড দ্বারা কিড করা `[commands]` টেবিলসহ প্রসেস স্যান্ডবক্স আচরণ কন্ট্রোল করে। প্যাকেজড ফলব্যাক `sandbox-default.toml`।

## ইনস্পেক্টিং এবং টেস্টিং

```bash
m31a --policy ./policies --policy ./more-policies
```

অ্যাপে, ইফেক্টিভ রুল देखने `/policies list` ব্যবহার করুন। একটি `deny` রুলসহ একটি স্ক্র্যাচ ওয়ার্কস্পেসে শুরু করুন, পলিসি ব্যাপকভাবে ডিপ্লয় করার আগে।

## পরবর্তী ধাপ

[পলিসি ইভ্যালুয়েশন](/bn/concepts/policy-evaluation), [আপ্রুবাল মোড](/bn/guides/approval-modes), এবং [হুক ইভেন্ট](/bn/reference/hook-events) দেখুন।