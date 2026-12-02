---
title: হুক ইভেন্ট
description: প্রতিটি M31A হুক ইভেন্ট, এটি কখন ফায়ার হয়, এবং হুক কী করতে পারে।
---

হুক লাইফসাইকেল ইভেন্টে আহ্বান করা কমান্ড ডেফিনিশন। ইভেন্ট এনাম `packages/core/src/hooks/types.ts`-এ ডিফাইন করা আছে; রানটাইম অর্কেস্ট্রেশন `hookSystem.ts`, `hookRegistry.ts`, `hookRunner.ts`, এবং `hookAggregator.ts`-এ থাকে।

## কমন ফিল্ডস

প্রতিটি হুক ইনপুটে `session_id`, `transcript_path`, `cwd`, `hook_event_name`, এবং একটি ISO `timestamp` থাকে। কমন আউটপুট ফিল্ড হলো `continue`, `stopReason`, `suppressOutput`, `systemMessage`, `decision` (`ask`, `block`, `deny`, `approve`, `allow`), `reason`, এবং `hookSpecificOutput`।

এগريغেশন `block` এবং `deny`-কে `ask`-এর ওপর প্রায়োরিটি দেয়; অন্যথায় ডিসিশন `allow`। `continue: false` এক্সিকিউশন বন্ধ করে।

## ইভেন্ট রেফারেন্স

| ইভেন্ট | কখন ফায়ার হয় | সাধারণ ব্যবহার |
| --- | --- | --- |
| `BeforeTool` | একটি টুল এক্সিকিউট হওয়ার ঠিক আগে। | টুল কল ভ্যালিডেট বা এনোটেট করুন। |
| `AfterTool` | একটি টুল রিটার্ন হওয়ার পরে। | অডিট লগিং, রেজাল্ট এনরিচমেন্ট। |
| `BeforeAgent` | একটি এজেন্ট রান শুরু হওয়ার আগে। | কনটেক্স্ট ইনজেক্ট করুন বা প্রিফ্লাইট চেক। |
| `AfterAgent` | একটি এজেন্ট রান সম্পূর্ণ হওয়ার পরে। | সারাংশ, ক্লিনআপ। |
| `Notification` | M31A একটি ইউজার নোটিফিকেশন এমিট করে। | নোটিফিকেশন ফরওয়ার্ড করুন। |
| `SessionStart` | একটি সেশন তৈরি বা রিজিউম করা হয়। | প্রতি-সেশন স্টেট ইনিশিয়ালাইজ করুন। |
| `SessionEnd` | একটি সেশন শেষ হয়। | লগ বা স্টেট ফাইনালাইজ করুন। |
| `PreCompress` | কনটেক্স্ট কম্প্রেশনের ঠিক আগে। | ট্রান্সক্রিপ্ট আর্কাইভ বা এনোটেট করুন। |
| `BeforeModel` | একটি মডেল রিকোয়েস্টের আগে। | আউটগোইং রিকোয়েস্ট ইনস্পেক্ট বা রেকর্ড করুন। |
| `AfterModel` | একটি মডেল রেসপন্সের পরে। | রেসপন্স ইনস্পেক্ট বা রেকর্ড করুন। |
| `BeforeToolSelection` | টুল লিস্ট মডেলকে প্রেজেন্ট হওয়ার আগে। | টুল ডেফিনিশন যোগ, রিমুভ, বা মডিফাই করুন। |

## কনফিগারেশন শেপ

```json
{
  "hooksConfig": {
    "enabled": true,
    "disabled": [],
    "notifications": true
  },
  "hooks": {
    "BeforeTool": [
      {
        "matcher": "run_shell_command",
        "hooks": [
          {
            "name": "shell-audit",
            "type": "command",
            "command": "tee -a .m31a/shell-audit.log >/dev/null",
            "timeout": 5000
          }
        ]
      }
    ]
  }
}
`

`matcher` একটি সঠিক টুল নাম, `/^read_/` যেন রেগুলার এক্সপ্রেশন, বা `*` অ্যাক্সেপ্ট করে। প্রতিটি হুকের একটি ইউনিক `name`, `type: "command"`, একটি শেল `command`, একটি অপশনাল `description`, এবং মিলিসেকেন্ডে একটি অপশনাল `timeout` থাকে। হুক কমান্ড STDIN-এ JSON গ্রহণ করে এবং STDOUT-এ JSON এমিট করার আশা করা হয়।

`hooksConfig.enabled` ডিফল্ট `true`; `hooksConfig.disabled` সে হুক নামগুলো লিস্ট করে যেগুলো চলে না। `hooksConfig`-এ নন-ইভেন্ট ফিল্ড হলো `enabled`, `disabled`, এবং `notifications`।

### ইভেন্ট-স্পেসিফিক পেলোড

| ইভেন্ট | অতিরিক্ত ইনপुट | উল্লেখযোগ্য আউটপুট |
| --- | --- | --- |
| `BeforeTool` | `tool_name`, `tool_input`, অপশনাল `mcp_context` | রিপ্লেসমেন্ট `tool_input`; ব্লক বা আস্ক। |
| `AfterTool` | `llmContent`, `returnDisplay`, `error` সহ `tool_response` | `additionalContext`, `tailToolCallRequest`। |
| `BeforeAgent` | `prompt` | `additionalContext`। |
| `Notification` | `notification_type`, `message`, `details` | `suppressOutput`, `systemMessage`। |
| `AfterAgent` | `prompt`, `prompt_response`, `stop_hook_active` | `clearContext` চ্যাট রিসেট করে। |
| `SessionStart` | `source` `startup`, `resume`, বা `clear`-এর | `additionalContext`। |
| `SessionEnd` | `reason` `exit`, `clear`, `logout`, `prompt_input_exit`, `other`-এর | শুধু কমন আউটপুট। |
| `PreCompress` | `trigger` `manual` বা `auto`-এর | `suppressOutput`, `systemMessage`। |
| `BeforeModel` | `model`, `messages`, `config`, `toolConfig` সহ `llm_request` | পার্শিয়াল `llm_request` মার্জ বা সিনথেটিক `llm_response`। |
| `AfterModel` | `llm_request`, `llm_response` | রিপ্লেসমেন্ট `llm_response`। |
| `BeforeToolSelection` | `llm_request` | `mode` এবং `allowedFunctionNames` সহ `toolConfig`। |

### ইভেন্ট মডিফাই করা

এই একমাত্র ইভেন্ট যাদের আউটপুট আগামীতে কী হবে সেটি পরিবর্তন করতে পারে: `BeforeToolHookOutput` এবং `BeforeToolSelectionHookOutput` টুল-স্পেসিফিক মডিফিকেশন বহন করে। অন্যান্য ইভেন্ট পর্যবেক্ষণমূলক।

## ম্যানেজমেন্ট

```bash
m31a hooks migrate
`

`/hooks panel` (এলিয়াস `list`, `show`) TUI-তে হুক প্রদর্শন করে; `enable`, `disable`, `enable-all`, এবং `disable-all` তাদের স্টেট পরিবর্তন করে।

## সেফটি

হুক কমান্ড M31A প্রসেসের প্রিবিলেজের সাথে চলে। সেগুলোর রিভিউ করুন যেকোনো অন্যান্য এক্সিকিউটেবল কোডের মতো, টাইমআউট সেট করুন, এবং তাদের আউটপুট থেকে সিক্রেট বাদ রাখুন।

## পরবর্তী ধাপ

ওয়ার্কড উদাহরণের জন্য [হুক](../guides/hooks.md) এবং একটি বানানোর জন্য [হুক টিউটোরিয়াল](../tutorials/custom-hook.md) দেখুন।