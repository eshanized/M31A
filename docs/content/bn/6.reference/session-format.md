---
title: সেশন ফাইল ফরম্যাট
description: JSONL কথোপকথন রেকর্ড স্ট্রাকচার, মেসেজ টাইপ, চেকপয়েন্ট, প্যাচ, এবং স্টোরেজ পথ।
---

M31A কথোপকথনকে JSONL ফাইল হিসেবে সংরক্ষণ করে যেগুলো `packages/core/src/services/chatRecordingService.ts` দ্বারা ম্যানেজ করা হয়। টাইপগুলো `chatRecordingTypes.ts`-এ ডিফাইন করা আছে।

## স্টোরেজ লেয়াউট

মুখ্য সেশনগুলো প্রজেক্ট টেম্প ডিরেক্টরির অধীনে `chats/`-এ থাকে:

```text
<temp>/<project-id>/chats/session-<YYYY-MM-DDTHH-MM>-<session-id-prefix>.jsonl
```

সাবএজেন্ট সেশন `<chats>/<parent-session-id/>`-এর অধীনে নেস্টেড থাকে এবং স্যানিটাইজড সেশন আইডি প্লাস `.jsonl` দিয়ে নামকৃত হয়। ফাইলনেম কলিশন পেতে `-1`, `-2`, ইত্যাদি। লিগ্যাসি `.json` ফাইল লোড হলে `.jsonl`-এ নরমালাইজ হয়।

## এনভেলপ

প্রথম লাইন মেটাডেটা; প্রতিটি পরবর্তী লাইন একটি মেসেজ বা কন্ট্রোল রেকর্ড। লেখা শুধু-অ্যেনড, প্রতি লাইন একটি JSON অবজেক্ট প্লাস একটি নিউলাইন।

```json
{
  "sessionId": "8f1c...",
  "projectHash": "....",
  "startTime": "2026-11-30T10:00:00.000Z",
  "lastUpdated": "2026-11-30T10:05:00.000Z",
  "messages": [],
  "summary": "optional summary",
  "directories": [],
  "kind": "main"
}
```

`kind` হলো `main` বা `subagent`। History V2 সেশনে `history` অবজেক্টে ব্রাঞ্চ পরিচয় ও ব্যবহারকারীর সংগঠনের তথ্য থাকতে পারে: `pinned`, `archived`, `tags`, এবং `branch`। `branch`-এ `version: 2`, `conversationId`, `branchId`, `name`, `parentBranchId`, এবং `forkedFromMessageId` থাকে। পুরনো সেশনে এই ফিল্ড না থাকলেও সেগুলো স্বতন্ত্র root conversation হিসেবে লোড হয়। অপশনাল `memoryScratchpad`-এ `version: 1` থাকে এবং এতে `workflowSummary`, `toolSequence`, `touchedPaths`, এবং `validationStatus` থাকতে পারে `passed`, `failed`, বা `unknown`।

## মেসেজ রেকর্ড

| ফিল্ড | অর্থ |
| --- | --- |
| `id` | মেসেজের জন্য UUID। |
| `timestamp` | ISO টাইমস্ট্যাম্প। |
| `content` | স্ট্রাকচার্ড কনটেন্ট পার্টস। |
| `displayContent` | অপশনাল প্রেজেন্টেশন ফরম। |
| `type` | `user`, `info`, `error`, `warning`, বা `m31a`। |

একটি `m31a` মেসেজ `toolCalls`, `thoughts`, `tokens`, এবং `model` যোগ করতে পারে। `tokens`-এ `input`, `output`, `cached`, `total`, এবং অপশনাল `thoughts` এবং `tool` কাউন্ট থাকে।

একটি টুল কল রেকর্ডে `id`, `name`, `args`, `result`, `status`, `timestamp`, এবং অপশনাল `agentId`, `displayName`, `description`, `resultDisplay`, এবং `renderOutputAsMarkdown` থাকে।

## কন্ট্রোল রেকর্ড

| রেকর্ড | প্রভাব |
| --- | --- |
| `{ "$rewindTo": "<messageId>" }` | সেই আইডি থেকে itibার মেসেজগুলো ট্রানকেট করুন। |
| `{ "$patch": { ... } }` | কনটেন্ট, টুল-কল, অর্ডারিং, বা রিমুভাল প্যাচ অ্যাপ্লাই করুন। |
| `{ "$set": { ... } }` | মেটাডেটা আপডেট করুন। লিগ্যাসি ফুল-হিস্টরি চেকপয়েন্টসও ব্যবহার করে। |
| `{ "$historyEvent": { ... } }` | ব্রাঞ্চ তৈরি বা সেশন মেটাডেটা পরিবর্তনের টাইপযুক্ত History V2 ইভেন্ট যোগ করে। |
| `{ "$assistantDelta": { ... } }` | চলমান অ্যাসিস্ট্যান্ট টার্নে ব্যাচ করা দৃশ্যমান টেক্সট যোগ করে (`id`, `attemptId`, ক্রমবর্ধমান `seq`, `text`, `timestamp`)। |
| `{ "$assistantTurn": { ... } }` | অ্যাসিস্ট্যান্ট টার্ন প্রচেষ্টার লাইফসাইকেল পরিবর্তন রেকর্ড করে (স্ট্যাটাস, প্রচেষ্টা সূচক, মডেল, প্রম্পট, টাইমস্ট্যাম্প, অপশনাল এরর)। |
| `sessionId` এবং `projectHash` সহ একটি রেকর্ড | পার্শিয়াল মেটাডেটা আপডেট। |

`$patch` `id`, `content`, `toolCalls`, `updates`, `removeIds`, এবং `orderIds` স্পেসিফাই করতে পারে। নতুন `/rewind` `$rewindTo` দিয়ে উৎস সেশন ছোট করে না; এটি আলাদা ব্রাঞ্চ তৈরি করে। পুরনো `$rewindTo` রেকর্ড এখনও পড়া হয়। `$historyEvent`-এ `branch.created` এবং `session.metadata.updated` ইভেন্ট থাকে; এগুলো মডেল ইনপুটের অংশ নয়।

## লিমিটস এবং রিকভারি

- ইন-মেমরি হিস্ট্রি উইন্ডো ৫০ মেসেজে ক্যাপ্ড।
- টুল আউটপুট প্রতি রেকর্ড ৫০ KiB-এ ক্যাপ্ড।
- রিকভারি `.tmp-<pid>` ফাইল দিয়ে অ্যাটোমিকলি ফাইল রিরাইট করে এবং রিনেম করে।آنরিডেবল ফাইলগুলো `.unreadable-<timestamp>` হিসেবে সংরক্ষিত হয়।
- অবৈধ বা কাটা পৃথক লাইন (যেমন আংশিক লেখা শেষ ডেল্টা) এড়িয়ে যাওয়া হয়; আগের সব বৈধ রেকর্ড সংরক্ষিত থাকে।
- কোনো সেশন খুললে জার্নাল এখনো `streaming` অবস্থায় শেষ হওয়া প্রচেষ্টাকে ঠিক একবার `interrupted` হিসেবে চিহ্নিত করে। বাধাপ্রাপ্ত টুল স্বয়ংক্রিয়ভাবে আবার চালানো হয় না।

## সেশনর সাথে কাজ করা

```bash
m31a --list-sessions
m31a --resume latest
m31a --session-file /path/to/session.jsonl
m31a --delete-session 3
```

TUI-তে: `/chat list`, `/chat checkpoints`, `/rewind`, `/restore`, এবং `/export-session`। [সেশন এবং কনটেক্স্ট](/bn/guides/sessions-and-context) দেখুন।

## সাবধানতা

সেশন ফাইলগুলোতে প্রম্পট, ফাইল কনটেন্ট, এবং টুল আউটপুট থাকতে পারে। ইশু বা পুল রিকোয়েস্টে শেয়ার করার আগে সিক্রেট রিড্যাক্ট করুন। [রানবুক](/bn/reference/runbook) দেখুন।

## পরবর্তী ধাপ

রিটেনশন কনফিগারেশনের জন্য [সেশন স্টোরেজ](/bn/concepts/session-storage) এবং [সেটিংস](/bn/reference/settings) দেখুন।