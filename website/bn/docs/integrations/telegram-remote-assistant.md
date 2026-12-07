---
title: Telegram রিমোট অ্যাসিস্ট্যান্ট
description: আপনার স্থানীয় ওয়ার্কস্টেশনে চলা M31A কোডিং এজেন্টকে Telegram থেকে নিরাপদে পরিচালনা করার সম্পূর্ণ গাইড, আর্কিটেকচার, CLI এবং API রেফারেন্স।
---

# M31A রিমোট অ্যাসিস্ট্যান্ট

**M31A রিমোট অ্যাসিস্ট্যান্ট** আপনার স্থানীয় ওয়ার্কস্টেশনে চলা M31A কোডিং এজেন্টের জন্য একটি ঐচ্ছিক Telegram-ভিত্তিক রিমোট কন্ট্রোল ইন্টারফেস। সমস্ত রিপোজিটরি বিশ্লেষণ, ফাইল সম্পাদনা, শেল কমান্ড, Git অপারেশন, স্যান্ডবক্সিং, অনুমোদন নীতি, সেশন সংরক্ষণ এবং মডেল প্রোভাইডার কল আপনার ওয়ার্কস্টেশনেই M31A-এর ACP রানটাইমের (`@m31a/core` এবং `packages/cli/src/acp/`) ভেতরে ঘটে।

Telegram শুধুমাত্র একটি প্রমাণীকৃত রিমোট UI হিসেবে কাজ করে — এটি কোনো আলাদা এজেন্ট ইঞ্জিন নয়।

> **ব্যবহারকারী-নিয়ন্ত্রিত অবকাঠামো:** **আপনি নিজেই আপনার Telegram বট এবং ক্লাউড ব্যাকএন্ড পরিচালনা করেন।** M31A আপনার কোড, প্রম্পট বা টোকেনের জন্য কোনো কেন্দ্রীয় শেয়ার্ড ক্লাউড সার্ভার চালায় না। আপনি **Telegram Serverless (`tgcloud`)** অথবা আপনার নিজস্ব **Self-Hosted Cloud Relay (`integrations/remote-cloud`)** বেছে নিতে পারেন।

## দুটি ডিপ্লয়মেন্ট ট্র্যাক

| বৈশিষ্ট্য | ট্র্যাক A: Telegram Serverless (`integrations/telegram-serverless`) | ট্র্যাক B: Self-Hosted Cloud Relay (`integrations/remote-cloud`) |
| --- | --- | --- |
| **বট রানটাইম** | Telegram Serverless আইসোলেটেড V8 + SQLite (`tgcloud`) | আপনার নিজস্ব VPS, Docker, Fly.io, Cloud Run, অথবা লোকাল হোস্ট |
| **ওয়ার্কস্টেশন সংযোগ** | ইনবাউন্ড HTTPS (`cloudflared`, Tailscale Funnel, Caddy, Nginx) | আউটবাউন্ড WebSocket (`/ws/tunnel`), `m31a remote connect` দ্বারা |
| **ফায়ারওয়াল / টানেল** | স্থানীয় পোর্ট `38470`-এ HTTPS টানেল প্রয়োজন | কোনো ইনবাউন্ড পোর্ট বা `cloudflared` ছাড়াই কাজ করে |
| **নোটিফিকেশন ডেলিভারি** | স্থানীয় কীচেইনের বট টোকেন দিয়ে সরাসরি Bot API | `/ws/tunnel`-এর মাধ্যমে রিলে সার্ভার হয়ে পাঠানো হয় |

## দ্রুত গাইডেড সেটআপ (`m31a remote setup`)

যেকোনো প্রোজেক্ট ফোল্ডারে চালাতে পারেন:

```bash
m31a remote setup
```

উইজার্ডটি স্বয়ংক্রিয়ভাবে গেটওয়ে সিক্রেট তৈরি করে, বর্তমান ওয়ার্কস্পেস অনুমোদন করে, `serverless` বা `relay` মোড বেছে নিতে সাহায্য করে এবং একবার ব্যবহারযোগ্য `/pair` কমান্ড প্রিন্ট করে।

## চারটি আলাদা ক্রেডেনশিয়াল

| ক্রেডেনশিয়াল | অবস্থান | কাজ |
| --- | --- | --- |
| **M31A প্রোভাইডার API কী** | স্থানীয় env / কীচেইন (`NVIDIA_API_KEY` ইত্যাদি) | `m31a --acp` থেকে LLM প্রোভাইডারে প্রমাণীকরণ করে। |
| **Telegram Bot API টোকেন** | ট্র্যাক A-তে কীচেইন (`telegram-bot-token`); ট্র্যাক B-তে রিলে `TELEGRAM_BOT_TOKEN` | Telegram Bot API কল (`sendMessage`, `editMessageText`, `getUpdates`, `setMyCommands`) প্রমাণীকরণ করে। |
| **গেটওয়ে অথ সিক্রেট** | কীচেইন (`gateway-auth-secret`) + `tgcloud/lib/config.js` | স্থানীয় গেটওয়ের `/v1/*` রিকোয়েস্টে Bearer প্রমাণীকরণ করে। |
| **ডিপ্লয় / টানেল সিক্রেট** | শেলে `TGCLOUD_TOKEN` (ট্র্যাক A), অথবা `relay-tunnel-secret` (ট্র্যাক B) | `npx tgcloud push`/`migrate` বা `/ws/tunnel` WebSocket প্রমাণীকরণ করে। |

## সেটআপ সারাংশ

### ট্র্যাক A (`tgcloud`)

```bash
m31a remote config set-bot-token --bot-token "<botfather-token>"
m31a remote workspaces add m31a ~/Projects/M31A --name "M31A"
m31a remote doctor
m31a remote start
cloudflared tunnel --url http://127.0.0.1:38470
cd integrations/telegram-serverless
cp tgcloud/lib/config.example.js tgcloud/lib/config.js
export TGCLOUD_TOKEN="<tgcloud-token>"
npx tgcloud push && npx tgcloud migrate
m31a remote pair
```

### ট্র্যাক B (`remote-cloud`)

```bash
cd integrations/remote-cloud
npm install
TELEGRAM_BOT_TOKEN="<botfather-token>" TELEGRAM_POLLING=true npm start

# দ্বিতীয় টার্মিনালে আপনার প্রোজেক্ট ডিরেক্টরি থেকে
m31a remote connect --cloud-url http://127.0.0.1:8787
```

## Gateway CLI ও Telegram কমান্ড

```bash
m31a remote <setup|start|connect|stop|status|pair|workspaces|config|doctor>
```

সমর্থিত প্রাইভেট-চ্যাট Telegram কমান্ড: `/start`, `/help`, `/pair`, `/workspaces`, `/use`, `/task`, `/new`, `/sessions`, `/resume`, `/status`, `/summary`, `/result`, `/cancel`, `/disconnect` — সাথে টাস্ক, ওয়ার্কস্পেস, সেশন এবং টুল অনুমোদনের (**✅ Allow once** / **🛑 Reject**) জন্য ইনলাইন বাটন।

বিস্তারিত ধাপে ধাপে অনুশীলনের জন্য দেখুন [Telegram দিয়ে রিমোট কন্ট্রোল টিউটোরিয়াল](../tutorials/telegram-remote-assistant.md) এবং [CLI রেফারেন্স](../reference/cli.md)।
