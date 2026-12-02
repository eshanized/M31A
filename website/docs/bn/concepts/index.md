---
title: কনসেপ্ট
description: এজেন্ট লুপ থেকে মডেল রেজোলিউশন পর্যন্ত, M31A রানটাইম গড়ে তোলার ধারণাগুলোর ম্যাপ।
---

এই সেকশন ব্যাখ্যা করে **M31A কীভাবে কাজ করে**, न কি কীভাবে এটি অপারেট করতে হয়। ইউজার-ফেসিং গাইড কমান্ড এবং সেটিংস কভার করে; এই পৃষ্ঠাগুলো রানটাইমের মাধ্যমে ডেটার পথ অনুসরণ করে এবং প্রতিটি ধাপকে বাস্তবায়ন করা সোর্স ফাইল назম করে।

[এজেন্ট লুপ](./agent-loop.md) দিয়ে শুরু করুন: এটি হলো রিড় যা প্রম্পট অ্যাসেম্বলি, NIM রিকোয়েস্ট, স্ট্রিম্ড ইভেন্ট, টুল এক্সিকিউশন, এবং সেশন পারসিস্টেন্সকে জোড়া দেয়।

## কনসেপ্ট ম্যাপ

| কনসেপ্ট | এটি কোন প্রশ্নের উত্তর দেয় | মূল বাস্তবায়ন |
| --- | --- | --- |
| [এজেন্ট লুপ](./agent-loop.md) | একটি প্রম্পট কীভাবে রেসপন্স এবং এরপর অন্য রিকোয়েস্টে পরিণত হয়? | `packages/core/src/core/m31aChat.ts`, `packages/core/src/core/turn.ts` |
| [কনটেক্স্ট লাইফসাইকिल](./context-lifecycle.md) | কোন কনটেক্স্ট লোড, কম্প্যাক্ট, ডিস্টিল্ড, মাস্ক, বা নারেটেড হয়? | `packages/core/src/context/`, `packages/core/src/utils/memoryDiscovery.ts` |
| [টুল এক্সিকিউশন](./tool-execution.md) | একটি টুল কল কীভাবে আবিষ্কৃত, অনুমোদিত, চালানো, এবং রিপোর্ট করা হয়? | `packages/core/src/scheduler/`, `packages/core/src/tools/` |
| [পলিসি ইভ্যালুয়েশন](./policy-evaluation.md) | ট্রাস্ট, মোড, অ্যালোওলিস্ট, এবং অ্যাডমিন রুল असামঞ্জস্যপূর্ণ হলে কোন রুল জয় করে? | `packages/core/src/policy/` |
| [সেশন স্টোরেজ](./session-storage.md) | কনভারসেশন এবং চেকপয়েন্ট কোথায় লেখা হয়, এবং কীভাবে খুঁজে পাওয়া যায়? | `packages/core/src/services/chatRecordingService.ts`, `packages/core/src/services/sessionSearchIndex.ts` |
| [এক্সটেনশন মডেল](./extension-model.md) | এক্সটেনশন, স্কিল, MCP সার্ভার, হুক, এবং কমান্ডের মধ্যে পার্থক্য কী? | `packages/cli/src/config/extension-manager.ts`, `packages/core/src/utils/extensionLoader.ts` |
| [মডেল রেজোলিউশন](./model-resolution.md) | একটি এলিয়াস কীভাবে একটি কংক্রিট NIM মডেল আইডি বने, কোন কনফিগ এবং ফলব্যাকসহ? | `packages/core/src/services/modelConfigService.ts` |

## কনসেপ্টগুলো কীভাবে একসাথে ফিট হয়

```text
user prompt
   |
   v
[Context lifecycle] ---- M31A.md, include dirs, compression, masking
   |
   v
[Agent loop] ---- [Model resolution] ---- NVIDIA NIM /chat/completions
   |                                          |
   |                                          v
   |                              streamed text / tool calls
   v
[Tool execution] ---- [Policy evaluation] ---- trust, modes, rules, admin
   |
   v
[Session storage] ---- JSONL records, checkpoints, FTS index
```

[এক্সটেনশন](./extension-model.md) প্রতিটি লেয়ার ছেটে: তারা স্কিল, টুল, হুক, পলিসি, কমান্ড, থিম, এবং কনটেক্স্ট ফাইলে অবদান রাখে। এজেন্ট লুপ শুরু হওয়ার আগে সেগুলো লোড হয় যাতে লুপ একটি সম্পূর্ণরূপে অ্যাসেম্বলড টুল রেজিস্ট্রি এবং পলিসি ইঞ্জিন দেখে।

## এই ক্রমে পড়ুন

১. [এজেন্ট লুপ](./agent-loop.md) — এন্ড-টু-এন্ড রিকোয়েস্ট সাইকেল।
২. [কনটেক্স্ট লাইফসাইকিল](./context-lifecycle.md) — প্রম্পটে কী যায়।
৩. [টুল এক্সিকিউশন](./tool-execution.md) এবং [পলিসি ইভ্যালুয়েশন](./policy-evaluation.md) — কল কীভাবে অনুমোদিত হয়।
৪. [সেশন স্টোরেজ](./session-storage.md) — রান শেষে কী থাকে।
৫. [এক্সটেনশন মডেল](./extension-model.md) এবং [মডেল রেজোলিউশন](./model-resolution.md) — রানটাইম কীভাবে কাস্টোমাইজ হয়।

## যখন আপনাকে গাইডের প্রয়োজন

- আচরণ পরিবর্তন করতে, [কনফিগারেশন](../guides/configuration.md) এবং [সেটিংস রেফারেন্স](../reference/settings.md) দেখুন।
- টুলস ইন্টারঅ্যাক্টিভলি অনুমোদিত করতে, [আপ্রুবাল মোড এবং পলিসি](../guides/approval-modes.md) দেখুন।
- ক্যাপাবিলিটি যোগ করতে, [MCP](../guides/mcp.md), [স্কিল](../guides/skills.md), [হুক](../guides/hooks.md), এবং [এক্সটেনশন](../guides/extensions.md) এর গাইড দেখুন।
- এজেন্ট স্ক্রিপ্ট করতে, [হেডলেস মোড](../guides/headless-mode.md) দেখুন।
- প্যাকেজ লেয়াউট শিখতে, [আর্কিটেকচার](../reference/architecture.md) দেখুন।

## হ্যান্ডস-অন প্র্যাকটিস

[টিউটোরিয়াল ইনডেক্স](../tutorials/index.md) এই কনসেপ্টগুলোকে এক্সারসাইজে রূপান্তর করে: একটি ডিফ রিভিউ করা, একটি MCP সার্ভার বানানো, একটি স্কিল বা হুক লেখা, একটি এক্সটেনশন প্যাকেজ করা, CI চালানো, ওয়ার্কট্রি ব্যবহার করা, একটি প্রোভাইডার যোগ করা, এবং একটি স্যান্ডবক্স হার্ডেন করা।

## পরবর্তী ধাপ

- [এজেন্ট লুপ](./agent-loop.md) প্রম্পট থেকে পারসিস্টেন্স পর্যন্ত ফলো করুন।
- তারপর একটি [টিউটোরিয়াল](../tutorials/index.md) বেছে নিন কনসেপ্টগুলো অ্যাপ্লাই করতে।