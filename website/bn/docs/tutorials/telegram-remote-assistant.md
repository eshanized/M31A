---
title: Telegram দিয়ে M31A রিমোট কন্ট্রোল
description: আপনার নিজস্ব Telegram বট তৈরি করে স্থানীয় M31A ওয়ার্কস্পেস সংযোগ করা, টাস্ক চালানো, ইনলাইন অনুমোদন দেওয়া এবং সেশন পুনরায় চালু করার ধাপে ধাপে টিউটোরিয়াল।
---

# Telegram দিয়ে M31A রিমোট কন্ট্রোল

এই টিউটোরিয়ালে আপনি `@BotFather` থেকে একটি Telegram বট তৈরি করে আপনার স্থানীয় M31A ওয়ার্কস্টেশনের সাথে যুক্ত করবেন, ওয়ার্কস্পেস অনুমোদন করবেন, টাস্ক পাঠাবেন, টুল পারমিশন কার্ড অনুমোদন করবেন এবং গেটওয়ে রিস্টার্টের পরেও সেশন পুনরায় চালু করবেন।

- **সময়:** ১০ মিনিট
- **প্রয়োজনীয়তা:** সক্রিয় M31A ইনস্টলেশন ও প্রোভাইডার অথ, Node.js 20+, এবং একটি Telegram অ্যাকাউন্ট।

## ধাপ ১: Telegram-এ বট তৈরি করুন

1. Telegram-এ **`@BotFather`**-এ `/newbot` পাঠান।
2. আপনার বটের নাম ও ইউজারনেম সেট করে **Bot API টোকেন** কপি করুন।

## ধাপ ২: ওয়ার্কস্পেস নিবন্ধন ও যাচাই করুন

```bash
cd ~/Projects/M31A
m31a remote workspaces add m31a . --name "M31A"
m31a remote doctor
```

*(সোর্স চেকআউট থেকে চালালে `m31a`-এর বদলে `node bundle/m31a.js` ব্যবহার করুন।)*

## ধাপ ৩: আপনার বট ব্যাকএন্ড চালু করুন

**টার্মিনাল ১ (`integrations/remote-cloud` লং-পোলিং মোডে, কোনো ফায়ারওয়াল পোর্ট ছাড়াই):**

```bash
cd ~/Projects/M31A/integrations/remote-cloud
npm install
TELEGRAM_BOT_TOKEN="<your-botfather-token>" TELEGRAM_POLLING=true npm start
```

**টার্মিনাল ২ (আপনার প্রোজেক্ট ডিরেক্টরি থেকে):**

```bash
cd ~/Projects/M31A
m31a remote connect --cloud-url http://127.0.0.1:8787
```

*(বিকল্প হিসেবে আপনি `integrations/telegram-serverless` + `cloudflared` ও ব্যবহার করতে পারেন।)*

## ধাপ ৪: পেয়ার করুন ও টাস্ক চালান

1. টার্মিনাল ২-এ প্রিন্ট হওয়া `https://t.me/<YourBot>?start=pair_...` লিংকে ক্লিক করে প্রাইভেট চ্যাটে **Start** চাপুন।
2. `/start` বা **📁 Workspaces** বাটনে ট্যাপ করে আপনার রিপোজিটরি দেখুন।
3. সরাসরি যেকোনো প্রম্পট লিখুন, যেমন: `Read package.json and list the workspaces.`
4. টুল অনুমোদনের কার্ড এলে **✅ Allow once** অথবা **🛑 Reject** চাপুন।
5. চলমান টাস্ক থামাতে `/cancel`, রিপোর্টের জন্য `/summary` ও `/result`, এবং সেশন পুনরায় শুরু করতে `/sessions` ও `/resume <id>` ব্যবহার করুন।

## আরও পড়ুন

- [Telegram রিমোট অ্যাসিস্ট্যান্ট রেফারেন্স](../integrations/telegram-remote-assistant.md)
- [ACP ইন্টিগ্রেশন গাইড](../guides/acp.md)
