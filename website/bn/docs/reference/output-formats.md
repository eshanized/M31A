---
title: আউটপুট ফরম্যাট
description: M31A হেডলেস মোড দ্বারা এমিট করা সঠিক JSON এবং stream-json এনভেলপ।
---

হেডলেস আউটপুট ফরম্যাট `packages/core/src/output/types.ts`-এ ডিফাইন করা আছে এবং CLI `text`, `json`, এবং `stream-json` হিসেবে অ্যাক্সেপ্ট করে। ডিফল্ট `output.format` সেটিং দিয়েও সেট করা যায়।

## `text`

মানব-পঠনযোগ্য, স্যানিটাইজড টার্মিনাল আউটপুট। এটি ডিফল্ট এবং আউটপুট সরাসরি প্রদর্শিত হলে সবচেয়ে নিরাপদ অপশন।

## `json`

রান শেষে এমিট করা একটি সিঙ্গল প্রিটি-প্রিন্টেড JSON অবজেক্ট:

| ফিল্ড | টাইপ | অর্থ |
| --- | --- | --- |
| `session_id` | স্ট্রিং, অপশনাল | সেশন আইডেন্টিফায়ার। |
| `response` | স্ট্রিং | ANSI এস্কেপস স্ট্রিপ করে চূড়ান্ত রেসপন্স। |
| `stats` | অবজেক্ট | সেশন মেট্রিক্স। |
| `error` | অবজেক্ট, অপশনাল | `{ type, message, code? }`। |
| `warnings` | অ্যারে | ওয়ার্নিং স্ট্রিংস। |

```bash
m31a -p "ব্যর্থ টেস্ট সারাংশ করুন" --output-format json > result.json
`

## `stream-json`

নিউলাইন-ডিলিমিটেড JSON ইভেন্ট। প্রতিটি ইভেন্টে `type` এবং `timestamp` থাকে।

| `type` | ফিল্ডস | অর্থ |
| --- | --- | --- |
| `init` | `session_id`, `model` | রান শুরু হল। |
| `message` | `role` (`user`/`assistant`), `content`, অপশনাল `delta` | কনভারসেশন কনটেন্ট। |
| `tool_use` | `tool_name`, `tool_id`, `parameters` | একটি টুল কল প্রপোজ করা হয়েছে। |
| `tool_result` | `tool_id`, `status` (`success`/`error`), অপশনাল `output`, `error` | টুল রেজাল্ট। |
| `error` | `severity` (`warning`/`error`), `message` | ডায়াগনস্টিক ইভেন্ট। |
| `result` | `status` (`success`/`error`), অপশনাল `error`, `stats` | চূড়ান্ত রেজাল্ট। |

Stats ফিল্ডে `total_tokens`, `input_tokens`, `output_tokens`, `cached`, `input`, `duration_ms`, `tool_calls`, এবং মডেল নাম দ্বারা কিড করা `models` থাকে।

```bash
m31a -p "টেস্ট সুইট চালান" --output-format stream-json > events.jsonl
tail -n 1 events.jsonl | jq '.type, .status'
`

## র licha আউটপুট

`--raw-output` স্যানিটাইজেশন ডিজেবল করে, মডেল আউটপুট থেকে ANSI সিকোয়েন্স stdout-এ পৌঁছাতে দেয়। এটি অনবিশ্বস্ত কনটেন্টের সাথে খতরনাক হতে পারে; `--accept-raw-output-risk` ওয়ার্নিং দমন করে। অটোমেশনে স্যানিটাইজড আউটপুট পছন্দ করুন।

## ফরম্যাট বেছে নেওয়া

- **যেসব স্ক্রিপ্টকে একক উত্তর প্রয়োজন** — `json`।
- **প্রগ্রেস ড্যাশবোর্ড বা লম্বা চলমান জব** — `stream-json`।
- **টার্মিনাল আউটপুট পড়ার মানুষ** — `text`।

পুরো উদাহরণের জন্য [হেডলেস মোড](../guides/headless-mode.md) এবং [CI টিউটোরিয়াল](../tutorials/headless-ci.md) দেখুন।