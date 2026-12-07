---
title: হুক
description: ভ্যালিডেশন, লগিং, এবং অটোমেশনের জন্য কমান্ড হুক দিয়ে এজেন্ট ইভেন্ট ইন্টারসেপ্ট করুন।
---

হুক এজেন্ট লাইফসাইকেলের নির্দিষ্ট পয়েন্টে ইউজার-ডিফাইনড কমান্ড চালায়। সেগুলো STDIN-এ JSON গ্রহণ করে এবং STDOUT-এ JSON রিটার্ন করে। বাস্তবায়ন `packages/core/src/hooks/`-এ থাকে (`hookSystem.ts`, `hookRegistry.ts`, `hookRunner.ts`, `hookAggregator.ts`, `hookPlanner.ts`, `hookEventHandler.ts`, `trustedHooks.ts`)।

## ইভেন্ট

| ইভেন্ট | এটি কখন চলে |
| --- | --- |
| `BeforeTool` | একটি টুল এক্সিকিউট হওয়ার আগে; কল ভ্যালিডেট বা মডিফাই করতে পারে। |
| `AfterTool` | একটি টুল এক্সিকিউট হওয়ার পরে; রেজাল্ট প্রসেস বা লগ করতে পারে। |
| `BeforeAgent` | একটি এজেন্ট রান শুরু হওয়ার আগে। |
| `AfterAgent` | একটি এজেন্ট রান শেষ হওয়ার পরে। |
| `Notification` | M31A একটি নোটিফিকেশন এমিট করার সময়। |
| `SessionStart` | সেশন স্টার্টআপে। |
| `SessionEnd` | সেশন শাটডাউনে। |
| `PreCompress` | কনটেক্স্ট কম্প্রেশনের আগে। |
| `BeforeModel` | একটি মডেল রিকোয়েস্টের আগে। |
| `AfterModel` | একটি মডেল রেসপন্সের পরে। |
| `BeforeToolSelection` | মডেল টুল সিলেক্ট করার আগে। |

## কনফিগারেশন

হুক সেটিংসে `hooksConfig` (গ্লোবাল কন্ট্রোল) এবং `hooks` (প্রতি-ইভেন্ট অ্যারে) এর অধীনে কনফিগার করা হয়:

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
            "name": "log-shell",
            "type": "command",
            "command": "tee -a ./m31a-hooks.log >/dev/null",
            "timeout": 5000
          }
        ]
      }
    ]
  }
}
```

`matcher` সঠিক নাম, `/^read_/` যেন রেগুলার এক্সপ্রেশন, এবং `*` যেন 와일্ডকার্ড সাপোর্ট করে। `hooksConfig.enabled` ডিফল্ট `true`; `hooksConfig.disabled` সেই হুককে নাম দেয় যেগুলো কখনো চলে না।

## ম্যানেজমেন্ট

```bash
m31a hooks migrate
```

`migrate` কমান্ড ক্লড কোড হুক ডেফিনিশনকে M31A ফরম্যাটে কনভার্ট করে। TUI-তে, `/hooks panel` (এলিয়াস `list`, `show`) কনফিগার্ড হুক প্রদর্শন করে, এবং `enable`, `disable`, `enable-all`, এবং `disable-all` তাদের স্টেট পরিবর্তন করে।

## সেফটি

- হুক কমান্ড M31A প্রসেসের প্রিবিলেজের সাথে চলে। শুধু যেসব সোর্সে আপনি আস্থা করেন সেগুলো থেকে হুক এনাবল করুন।
- `trustedHooks.ts` ট্রাস্টেড ডেফিনিশনকে আনট্রাস্টেড থেকে আলাদা করে।
- এজেন্টকে অনিশ্চিতকালে ব্লক করতে না পারার জন্য টাইমআউট ব্যবহার করুন।
- হুক অডিট লগিং এবং পলিসি-অవেয়ার ভ্যালিডেশনের জন্য একটি ভালো জায়গা, কিন্তু পলিসি ইঞ্জিনই প্রাইমারি অথরাইজেশন মেকানিজম।

## পরবর্তী ধাপ

অথরাইজেশনের জন্য [আপ্রুবাল মোড](/bn/guides/approval-modes) এবং ইনস্ট্রাকশন-ভিত্তিক এক্সটেনশনের জন্য [স্কিল](/bn/guides/skills) দেখুন।