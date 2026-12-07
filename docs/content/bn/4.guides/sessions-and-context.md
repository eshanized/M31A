---
title: সেশন এবং কনটেক্স্ট
description: সেশন পারসিস্টেন্স, রিজিউম, চেকপয়েন্ট, রিওয়াইন্ড, মেমরি, এবং কনটেক্স্ট কম্প্রেশন।
---

M31A কথোপকথন লোকালি রেকর্ড করে যাতে আপনি কাজ রিজিউম করতে পারেন, অতীতের সেশন খুঁজে পেতে পারেন, এবং পরিবর্তন রিওয়াইন্ড করতে পারেন। কথোপকথন রেকর্ড `chatRecordingService.ts` দ্বারা লেখা হয়; একটি লোকাল SQLite ইনডেক্স সেশন সার্চ সমর্থন করে।

## সেশন শুরু এবং রিজিউম করা

```bash
m31a --resume latest
m31a --resume 5
m31a --session-file /path/to/session.json
m31a --session-id my-custom-id
m31a --list-sessions
m31a --delete-session 3
```

`--resume`, `--session-id`, এবং `--session-file` পারস্পরিকভাবে এক্সক্লুসিভ। `--prompt-interactive` একটি প্রম্পট এক্সিকিউট করে এবং তারপর ইন্টারঅ্যাক্টিভ UI-তে থাকে।

অ্যাপে, ব্যবহার করুন:

- `/chat` দিয়ে history browse করুন, transcript preview দেখুন এবং branch বদলান;
- `/chat tag <session-id-or-number> <tag>` দিয়ে ট্যাগ যোগ করুন (`-<tag>` দিয়ে সরান);
- `/chat list|save|resume|delete|share|checkpoints`,
- সেশন বেছে নিতে `/resume`,
- নতুন সেশন শুরু করতে `/clear` (এলিয়াস `/new`),
- সেশন রেকর্ড ডিস্কে লেখতে `/export-session`।

## চেকপয়েন্ট এবং রিওয়াইন্ড

চেকপয়েন্টিং ফাইল স্টেট রেকর্ড করে যাতে আপনি একটি সেশনে আগের পয়েন্টে রিস্টোর করতে পারেন। এটিকে সক্রিয় করুন:

```json
{
  "general": {"checkpointing": {"enabled": true}}
}
```

`/chat checkpoints` দিয়ে স্ন্যাপশট দেখুন এবং `/restore` দিয়ে ফাইল রিস্টোর করুন। `/rewind`-এ আগের প্রম্পট বেছে নিলে সেই প্রম্পটের আগের মেসেজ দিয়ে একটি নতুন ব্রাঞ্চ তৈরি হয় এবং প্রম্পটটি সম্পাদনার জন্য ইনপুটে ফেরত আসে। মূল সেশন কাটা হয় না। ব্রাঞ্চ বদলালে ফাইল স্বয়ংক্রিয়ভাবে রিস্টোর হয় না।

হিস্ট্রি ব্রাউজারে `i` প্রিভিউ, `p` পিন/আনপিন, `a` আর্কাইভ/আনআর্কাইভ, এবং `v` আর্কাইভ ভিউয়ের জন্য। পিন করা সেশন অটোমেটিক রিটেনশন থেকে সুরক্ষিত; আর্কাইভ করা সেশন রিটেনশন নীতির আওতায় থাকে।

## সেশন রিটেনশন

`general.sessionRetention` অটোমেটিক ক্লিনআপ কন্ট্রোল করে:

| কী | ডিফল্ট | অর্থ |
| --- | --- | --- |
| `enabled` | `true` | ক্লিনআপ এনাবল করুন। |
| `maxAge` | `30d` | এর চেয়ে পুরনো চ্যাট ডিলিট করুন। |
| `maxCount` | আনসেট | সর্বোচ্চ এতগুলো সাম্প্রতিক সেশন রাখুন। |
| `minRetention` | `1d` | রিটেনশনের জন্য সেফটি ফ্লোর। |

## কনটেক্স্ট কম্প্রেশন

যে Meisterschaft কথোপকথন বড় হয়, M31A ইতিহাস অটোমেটিকলি কম্প্যাক্ট করে। কোর `chatCompressionService.ts` কনটেক্স্ট উইন্ডোর একটি অংশে ট্রিগার হয় এবং সবচেয়ে সাম্প্রতিক টার্নসকে রক্ষা করে; রিট্রিভাল টুলসকে কোল্যাপ্স থেকে মুক্ত করা যায়।

```json
{
  "model": {
    "compressionThreshold": 0.5,
    "maxSessionTurns": -1,
    "summarizeToolOutput": {}
  },
  "contextManagement": {
    "historyWindow": {"maxTokens": 150000, "retainedTokens": 40000},
    "messageLimits": {
      "normalMaxTokens": 2500,
      "retainedMaxTokens": 12000,
      "normalizationHeadRatio": 0.25
    }
  }
}
```

ম্যানুয়াল কন্ট্রোল: `/compress` (এলিয়াস `/summarize`, `/compact`) এবং `/context-window`। `PreCompress` হুক ইভেন্ট কম্প্যাকশনের আগে চলে।

## ওয়ার্কস্পেস মেমরি (`M31A.md`)

M31A `M31A.md` ফাইলগুলোকে ডিউরেবল ইনস্ট্রাকশন হিসেবে আবিষ্কার করে। ডিসকভারি ওক কনফিগার্ড বাউন্ডরি মার্কার (ডিফল্ট `.git`) এ থামে। স্টার্টার ফাইল তৈরির জন্য `/init`, লোডেড মেমরি ইনস্পেক্ট করার জন্য `/memory show`, এবং এটি রিফ্রেশ করার জন্য `/memory reload` ব্যবহার করুন। সম্পর্কিত সেটিংসের জন্য [কনফিগারেশন](/bn/guides/configuration#context-files-m31amd) দেখুন।

## এক্সট্রা ডিরেক্টরি অন্তর্ভুক্ত করা

```bash
m31a --include-directories ../lib,../shared
```

অথবা সেটিংসে `context.includeDirectories` সেট করুন। মিসিং ডিরেক্টরি স্কিপ করা হয়, এবং `context.loadMemoryFromIncludeDirectories` কন্ট্রোল করে যে রিলোডের সময় তাদের `M31A.md` ফাইল স্ক্যান হয় কিনা।

## পরবর্তী ধাপ

- আইসোলেটেড সেশনের জন্য [ওয়ার্কট্রি](/bn/guides/worktrees) পড়ুন।
- স্ক্রিপ্টেড সেশন ব্যবহারের জন্য [হেডলেস মোড](/bn/guides/headless-mode) পড়ুন।