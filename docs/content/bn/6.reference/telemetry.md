---
title: টেলিমেট্রি
description: টেলিমেট্রি সেটিংস, এনভায়রনমেন্ট ভেরিয়েবল, প্রেসিডেন্স, এবং প্রাইভেসি কন্ট্রোল।
---

টেলিমেট্রি `packages/core/src/telemetry/`-এ বাস্তবায়ন করা হয়েছে। এটি **সক্রিয় না হওয়া পর্যন্ত বন্ধ** — সেটিংস ডিফল্ট আনডিফাইন্ড এবং SDK টেলিমেট্রি ডিজেবল থাকলে দ্রুত বের হয়।

## সেটিংস

`telemetry` সেটিংস অবজেক্ট গ্রহণ করে:

| কী | অর্থ |
| --- | --- |
| `enabled` | মাস্টার সুইচ। |
| `traces` | ট্রেস এক্সপোর্ট এনাবল করুন। |
| `target` | `local` বা `gcp`। |
| `otlpEndpoint` | কালেক্টর এন্ডপয়েন্ট; ডিফল্ট `http://localhost:4317`। |
| `otlpProtocol` | `grpc` বা `http`। |
| `otlpHeaders` | কালেক্টরের জন্য হেডার। |
| `logPrompts` | টেলিমেট্রিতে প্রম্পট টেক্সট এবং টুল আর্গুমেন্ট অন্তর্ভুক্ত করুন। |
| `outfile` | টেলিমেট্রি JSON হিসেবে লোকাল ফাইলে অ্যেনড করুন। |
| `useCollector` | কালেক্টর পাইপলাইন ব্যবহার করুন। |
| `useCliAuth` | টেলিমেট্রি অথের জন্য CLI ক্রেডেনশিয়াল ব্যবহার করুন। |

```json
{
  "telemetry": {
    "enabled": true,
    "target": "local",
    "otlpProtocol": "grpc"
  },
  "privacy": {"usageStatisticsEnabled": false}
}
```

## এনভায়রনমেন্ট ভেরিয়েবল

টেলিমেট্রি কনফিগ একটি অ্যালো-লিস্ট অফ ভেরিয়েবল ব্যবহার করে:

- `M31A_TELEMETRY_ENABLED`
- `M31A_TELEMETRY_TRACES_ENABLED`
- `M31A_TELEMETRY_TARGET`
- `M31A_TELEMETRY_OTLP_ENDPOINT`
- `M31A_TELEMETRY_OTLP_PROTOCOL`
- `M31A_TELEMETRY_OTLP_HEADERS`
- `M31A_TELEMETRY_LOG_PROMPTS`
- `M31A_TELEMETRY_OUTFILE`
- `M31A_TELEMETRY_USE_COLLECTOR`
- `M31A_TELEMETRY_USE_CLI_AUTH`
- `OTEL_EXPORTER_OTLP_ENDPOINT`
- `OTEL_EXPORTER_OTLP_HEADERS`

বুলিয়ান মান শুধু `true` বা `1`-এর জন্য ট্রু। অবৈধ `target` বা প্রোটোকল মান কনফিগারেশন এরর। সম্পর্কিত ভেরিয়েবল থাকে `M31A_STRICT_TELEMETRY_LIMITS`, `M31A_MEMORY_MONITOR_INTERVAL`, এবং `M31A_EVENT_LOOP_MONITOR_ENABLED`।

## প্রেসিডেন্স

উচ্চতম থেকে নিম্নতম: **CLI আর্গুমেন্ট → এনভায়রনমেন্ট → সেটিংস**। এক্সেপশন: `traces`, `useCollector`, এবং `useCliAuth`-এর কোনো CLI-আর্গুমেন্ট ওভাররাইড নেই। হেডার সেটিংস, `OTEL_EXPORTER_OTLP_HEADERS`, `M31A_TELEMETRY_OTLP_HEADERS`, এবং CLI আর্গুমেন্ট থেকে মার্জ হয়।

## এক্সপোর্টার

- বৈধ এন্ডপয়েন্ট এবং কোনো `outfile` নেই — gRPC বা HTTP-তে OTLP এক্সপোর্ট।
- `outfile` সেট — JSON অ্যেনড এক্সপোর্টার একটি লোকাল ফাইলে।
- কোনোটিই নেই — কনসোল এক্সপোর্টার।

মেট্রিক এক্সপোর্ট ১০-সেকেন্ড ইন্টারভাল ব্যবহার করে।

## প্রাইভেসি

- প্রম্পট টেক্সট এবং টুল আর্গুমেন্ট শুধু তখন ইমিট করা হয় যখন `logPrompts` ট্রু। অন্যথায় রেকর্ডেড প্রম্পট বডি লেথ-ওনলি মেসেজ।
- ইভেন্ট নাম কনফিগারেশন, ইউজার প্রম্পট, টুল কল, API রিকোয়েস্ট, এরর ও রেসপন্স, কম্প্রেশন, রিওয়াইন্ড, স্ল্যাশ কমান্ড, মডেল রাউটিং, আপ্রুবাল মোড, হুক, এবং এজেন্ট লাইফসাইকেল কভার করে।
- সংবেদনশীল কাজের জন্য `logPrompts` আনসেট রাখুন, এবং লগস ও এক্সপোর্টেড সেশন থেকে সিক্রেট রক্ষা করতে `security.environmentVariableRedaction` ব্যবহার করুন।

## পরবর্তী ধাপ

[সেটিংস](/bn/reference/settings), [এনভায়রনমেন্ট ভেরিয়েবল](/bn/reference/environment-variables), এবং [সিকিউরিটি](/bn/contributing/security) দেখুন।