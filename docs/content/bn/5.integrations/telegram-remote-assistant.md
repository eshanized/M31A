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

সমর্থিত প্রাইভেট-চ্যাট Telegram কমান্ড: `/start`, `/help`, `/pair`, `/workspaces`, `/use`, `/task`, `/new`, `/sessions`, `/resume`, `/status`, `/summary`, `/result`, `/cancel`, `/disconnect` — সাথে `remote-cloud` এবং `telegram-serverless` উভয় ব্যাকএন্ডেই অনুমোদনের (`ap:a:`, `ap:r:`) এবং টাস্ক/সেশন কন্ট্রোলের (`ui:st:`, `ui:can:`, `ui:out:`, `ui:sum:`, `ui:res:`, `ui:status`, `ui:new`, `ui:sessions`) ইনলাইন বাটন সমর্থিত।

## নিরাপত্তা, নির্ভরযোগ্যতা ও রিটেনশন নীতি

- **গেটওয়ে লক ও স্টার্টআপ ক্রম:** `RemoteGatewayServer` যেকোনো টাস্ক পুনরুদ্ধার (`markInFlightTasksInterrupted`) বা কনফিগারেশন পরিবর্তনের **আগে** এক্সক্লুসিভ `gateway.lock.json` লক সংগ্রহ করে; স্টার্টআপ ব্যর্থ হলে শুধুমাত্র নিজস্ব `claimId`-এর লক মুক্ত করে।
- **কনকারেন্ট আইডেমপোটেন্সি:** Telegram Serverless SQLite-এ `processed_updates` অ্যাটমিক `ON CONFLICT DO NOTHING` ক্লেইম ব্যবহার করে (`60s` স্টেইল রিকভারি সহ), এবং গেটওয়ে `/v1/pair`, `/v1/sessions`, `/v1/tasks`, `/v1/approvals/:id` রুটগুলো `telegramUserId` ও পেলোড হ্যাশে আবদ্ধ `in_progress` ক্লেইম ব্যবহার করে (ইন-ফ্লাইট ডুপ্লিকেটে `409 Conflict`, ব্যর্থতায় ক্লেইম রিলিজ)।
- **বট টোকেন ও ডায়াগনস্টিকস:** Serverless মোডে আউটবাউন্ড নোটিফিকেশন ও ACP অনুমোদনের জন্য `m31a remote setup --mode serverless`-এ `@BotFather` টোকেন বাধ্যতামূলক; Relay মোডে `--cloud-url` বাধ্যতামূলক। `m31a remote doctor` সক্রিয় ট্রান্সপোর্ট (`api.telegram.org/getMe` বা রিলে `/health`) এবং চলমান গেটওয়ের আউটবাউন্ড প্রস্তুতি যাচাই করে।
- **ফেইল-ক্লোজড অনুমোদন:** **Allow once** শুধুমাত্র প্রকৃত ACP `allow_once` অপশন নির্বাচন করে (কখনো `allow_always` হিসেবে বদলায় না); `allow_once` অনুপস্থিত থাকলে বা নোটিফিকেশন ডেলিভারি ব্যর্থ হলে অনুরোধটি সাথে সাথে `cancelled` হয়ে ফেইল-ক্লোজড হয়।
- **Serverless ডেটাবেস রিটেনশন ও মাইগ্রেশন:** `processed_updates`-এর সম্পন্ন রেকর্ড **২৪ ঘণ্টা** এবং টার্মিনাল `task_refs` **৭ দিন** পর বাউন্ডেড ব্যাচে (`50` সারি) পরিষ্কার হয়; চলমান `processing` ক্লেইম, সক্রিয়/পেন্ডিং টাস্ক এবং সক্রিয় সেশনের রেফারেন্স সুরক্ষিত থাকে। আপগ্রেডের পর `npx tgcloud push && npx tgcloud migrate` চালান।
- **CI ও লাইভ সীমাবদ্ধতা:** `.github/workflows/ci.yml`-এর `integrations` জব Node 22, 24 ও 26-এ উভয় ইন্টিগ্রেশনের স্ট্যাটিক ভ্যালিডেশন ও ক্রেডেনশিয়াল-মুক্ত Vitest টেস্ট চালায়; প্রকৃত Telegram সার্ভার ডেলিভারি যাচাই করতে লাইভ `@BotFather` / `TGCLOUD_TOKEN` পরিবেশ প্রয়োজন।

বিস্তারিত ধাপে ধাপে অনুশীলনের জন্য দেখুন [Telegram দিয়ে রিমোট কন্ট্রোল টিউটোরিয়াল](/bn/tutorials/telegram-remote-assistant) এবং [CLI রেফারেন্স](/bn/reference/cli)।
