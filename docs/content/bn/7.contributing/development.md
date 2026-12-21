---
title: ডেভেলপমেন্ট সেটআপ
description: M31A-কে সোর্স থেকে ক্লোন, বিল্ড, রান, এবং ডিবাগ করুন।
---

## পূর্বশর্ত

- **Node.js** `>=20.0.0` (রিপোজিটরি `.nvmrc`-এ `20` পিন করে)।
- **Git**।
- ঐচ্ছিক: কনটেইনার স্যান্ডবক্সিং-এর জন্য Docker বা Podman; `M31A_SANDBOX` এনাবল করলে স্যান্ডবক্স প্রোভাইডার প্রয়োজন।

## ক্লোন এবং ইনস্টল

```bash
git clone https://github.com/eshanized/M31A.git
cd M31A
npm install
```

## বিল্ড এবং রান

```bash
npm run build          # সব ওয়ার্কস্পেস কম্পাইল করুন
npm start              # ডেভেলপমেন্ট মোডে CLI চালান
npm run start:prod     # প্রোডাকশন-মোড লঞ্চ
npm run debug          # node --inspect-brk, ডিবাগার আট্যাক হওয়া পর্যন্ত থমকে
npm run bundle         # bundle/m31a.js উৎপন্ন করুন
```

`npm run build:all` স্যান্ডবক্স কনটেইনার ইমেজও বানায়। সাধারণ ডেভেলপমেন্টের জন্য এটি প্রয়োজন নয়।

## রিপোজিটরি স্ক্রিপ্ট

| স্ক্রিপ্ট | উদ্দেশ্য |
| --- | --- |
| `npm run format` | Prettier ফরম্যাটিং। |
| `npm run lint` | ESLint শূন্য ওয়ার্নিংসহ। |
| `npm run typecheck` | TypeScript প্রজেক্ট চেক। |
| `npm run preflight` | ক্লিন, ইনস্টল, ফরম্যাট, বিল্ড, লিন্ট, টাইপচেক, এবং টেস্ট। |
| `npm run clean` | জেনারেটেড আর্টিফ্যাক্ট সরান। |
| `npm run schema:settings` | সেটিংস JSON স্কিমা রি-জেনারেট করুন। |
| `npm run docs:settings` | সেটিংস ডকুমেন্টেশন সেকশন রি-জেনারেট করুন। |
| `npm run docs:keybindings` | কীবোর্ড শর্টকাট ডকুমেন্টেশন রি-জেনারেট করুন। |
| `npm run branches:purge` | পুরনো লোকাল ও রিমোট ব্রাঞ্চ মুছুন (`master`/`main` সুরক্ষিত); `--dry-run` সমর্থিত। |

টেস্ট কমান্ডের জন্য [টেস্টিং](/bn/contributing/testing) দেখুন।

## ডিবাগিং

### VS Code

`F5` লঞ্চ কনফিগারেশন ব্যবহার করুন, বা `npm run debug` শুরু করুন এবং "Attach" কনফিগারেশন দিয়ে আট্যাক করুন। প্রসেস ডিবাগার কানেক্ট হওয়া পর্যন্ত থেমে থাকে।

### Chrome DevTools

`npm run debug` চালান, তারপর `chrome://inspect` খুলুন।

### React DevTools

```bash
DEV=true npm start
npx react-devtools@6
```

CLI React DevTools ভার্সন ৬-এ কানেক্ট হয়।

### স্যান্ডবক্সের ভিতরে ডিবাগ করুন

```bash
DEBUG=1 m31a
```

মনে রাখবেন প্রজেক্ট `.env` ফাইলে `DEBUG=true` ডিফল্টভাবে এক্সক্লুড করা থাকে; M31A-স্পেসিফিক ডিবগ সেটিংসের জন্য `.m31a/.env` ব্যবহার করুন।

## প্রি-কমিট ওয়ার্কফ্লো

Husky এবং lint-staged কনফিগার্ড করা আছে। আরও স্ট্রিক্ট লোকাল গেট ইনস্টল করতে, রুট `CONTRIBUTING.md`-এ প্রি-কমিট হুক গাইডেন্স দেখুন। পুল রিকোয়েস্ট খোলার আগে সবসময় `npm run preflight` চালান।

## কোড কনভেনশন

- Conventional Commits ফলো করুন, উদাহরণ `feat(cli): add --json flag`।
- ইম্পোর্ট প্রতিটি ওয়ার্কস্পেস প্যাকেজের ভিতরে স্কোপড রাখুন (ESLint দ্বারা এনফোর্সড)।
- সোর্স ফাইল প্রতি-ফাইল লাইসেন্স হেডার ধারণ করে না; প্রজেক্ট MIT লাইসেন্সড।
- AI-অসিস্টেড ডেভেলপমেন্ট কনভেনশনের জন্য রুট `M31A.md` দেখুন।
- প্রতিটি পুল রিকোয়েস্টকে একটি ইস্যুর সাথে লিংক করুন; পরিবর্তনগুলো ছোট এবং ফোকাসড রাখুন।

## পরবর্তী ধাপ

- [টেস্টিং](/bn/contributing/testing)
- [ডকুমেন্টেশন অবদান](/bn/contributing/documentation)