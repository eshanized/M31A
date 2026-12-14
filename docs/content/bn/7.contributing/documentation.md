---
title: ডকুমেন্টেশন অবদান
description: M31A Docus ডকুমেন্টেশন সাইট এবং জেনারেটেড রেফারেন্স মেটেরিয়াল কীভাবে মেইন্টেইন করবেন।
---

ডকুমেন্টেশন প্রোডাক্টের অংশ। যদি কোনো পরিবর্তন ইউজার-ফেসিং ফ্ল্যাগ, কমান্ড, সেটিং, বা আচরণ পরিবর্তন করে, তবে একই পুল রিকোয়েস্টে এই ডক্স আপডেট করুন।

## ডকুমেন্টেশন সাইট

পাবলিশড সাইট `docs/`-এ একটি **Docus** (Nuxt 4 + Nuxt Content) প্রজেক্ট:

```text
docs/
├── nuxt.config.ts            # Nuxt / Docus / i18n / baseURL কনফিগ
├── app/
│   ├── app.config.ts         # হেডার, GitHub লিংক, TOC, থিম কালার
│   ├── app.css               # ডিজাইন টোকেন, বাংলা/হিন্দি ফন্ট, ল্যান্ডিং স্টাইল
│   └── components/content/   # DocCards.vue, TerminalShowcase.vue
├── content/
│   ├── en/                   # ইংরেজি ল্যান্ডিং ও ডকুমেন্টেশন
│   ├── bn/                   # বাংলা ল্যান্ডিং ও ডকুমেন্টেশন
│   └── hi/                   # হিন্দি ল্যান্ডিং ও ডকুমেন্টেশন
├── public/                   # লোগো, ফেভিকন, সোশ্যাল কার্ড, .nojekyll
├── scripts/
│   └── check-docs.mjs        # লোকেল প্যারিটি ও রুট ভ্যালিডেশন
├── package.json
└── package-lock.json
```

লোকালি প্রিভিউ করুন:

```bash
cd docs
npm install
npm run dev
```

স্ট্যাটিক সাইট বিল্ড করুন:

```bash
npm run check:docs
npm run generate   # docs/.output/public
npm run preview
```

`npm run check:docs` ইংরেজি (`en`), বাংলা (`bn`), এবং হিন্দি (`hi`)-এর ফাইল-পাথ প্যারিটি, non-empty front matter ও page content, `.navigation.yml` মেটাডেটা, balanced code fence এবং অভ্যন্তরীণ Docus/relative Markdown link যাচাই করে। পুরো translated body ইংরেজির সঙ্গে অভিন্ন হলে এটি manual review-এর জন্য flag করে; অনুবাদের মান নিজে বিচার করতে পারে না।

## পৃষ্ঠা যোগ বা এডিট করা

১. `docs/content/en/` (এবং `docs/content/bn/` ও `docs/content/hi/`)-এর অধীনে একটি মার্কডাউন ফাইল তৈরি বা এডিট করুন।
২. `title` এবং `description`সহ ফ্রন্ট ম্যাটার যোগ করুন।
৩. `.navigation.yml` (`title` এবং `icon`) সহ নম্বরযুক্ত সেকশন ডিরেক্টরিতে পেজ সাজান।
৪. এক্সটেনশন ছাড়া লোকেল-প্রিফিক্সড Docus রুট লিংক ব্যবহার করুন (যেমন `/bn/reference/tools`)।
৫. হেডিং সেন্টেন্স কেসে রাখুন, সেকেন্ড পারসনে লিখুন, এবং কাজের উদাহরণ অন্তর্ভুক্ত করুন।

ভিজুয়াল সিস্টেম `app/app.css` ও `app/app.config.ts`-এ থাকে। রিইউজেবল MDC কম্পোনেন্ট `app/components/content/`-এ আছে। ইনডেক্স পেজে `:doc-cards` এবং হোম পেজে `:terminal-showcase` ব্যবহার করুন।

## ডিপ্লয়মেন্ট

`.github/workflows/docs.yml` `master`-এ পুশ হলে বিল্ড করে যা `docs/`-কে স্পর্শ করে এবং `actions/upload-pages-artifact` এবং `actions/deploy-pages` দিয়ে `docs/.output/public` ডিপ্লয় করে। পুল রিকোয়েস্ট ডিপ্লয় ছাড়া বিল্ড ভ্যালিডেট করে।

সাইট `https://eshanized.is-a.dev/M31A/`-এ পাবলিশড (`eshanized.github.io/M31A/` URL সেখানে রিডাইরেক্ট করে)। রিপোজিটরি Pages সেটিংস **GitHub Actions**-কে পাবলিশিং সোর্স হিসেবে ব্যবহার করে। ওয়ার্কফ্লো অ্যাকশন রিপোজিটরি পলিসি অনুযায়ী কমিট SHA-তে পিন করা থাকে।

## জেনারেটেড ডকুমেন্টেশন

রিপোজিটরি রুটে স্ক্রিপ্ট থাকে যা সোর্স অফ ট্রুথ থেকে রেফারেন্স মেটেরিয়াল জেনারেট করে:

| কমান্ড | আউটপুট |
| --- | --- |
| `npm run schema:settings` | `schemas/settings.schema.json` |
| `npm run docs:settings` | ইংরেজি, বাংলা ও হিন্দি Settings reference-এর `docs/content/<locale>/6.reference/settings.md`-এ generated setting-key index |
| `npm run docs:keybindings` | `docs/content/en/4.guides/keybindings.md`-এ generated default shortcut table; source keybinding বদলালে বাংলা ও হিন্দি table-ও আপডেট করুন |

এই স্ক্রিপ্টগুলো শুধু `<!-- SETTINGS-AUTOGEN:START -->` এবং `<!-- SETTINGS-AUTOGEN:END -->` এর মতো মার্কার কমেন্টের মাঝপথে লিখে, এবং যেসব ফাইল উপস্থিত নয় সেগুলো স্কিপ করে। জেনারেটেড কনটেন্ট ক্যারেন্ট কিনা ভেরিফাই করতে `--check` ব্যবহার করুন। কোনো সেটিং বা কীবোর্ডিং পরিবর্তন হলে, এই সাইটের সম্পর্কিত পেজও আপডেট করুন।

## রুট ডকুমেন্টেশন ফাইল

রিপোজিটরি রুট `README.md`, `CONTRIBUTING.md`, `ROADMAP.md`, `SECURITY.md`, এবং `M31A.md` রাখে। প্রোডাক্ট আচরণ পরিবর্তন হলে সেগুলো সিঙ্কে রাখুন।

## স্টাইল গাইড

- হেডিংর জন্য সেন্টেন্স কেস এবং প্রেজেন্ট টেন্স ব্যবহার করুন।
- রিডারকে "আপনি" হিসেবে এড্রেস করুন।
- প্যারাগ্রাফ ছোট রাখুন এবং ফলাফল দিয়ে শুরু করুন (BLUF)।
- কোড ফেন্স ভাষা দিয়ে ট্যাগ করুন (`bash`, `json`, `text`)।
- Docus কলআউট (`::note`, `::tip`, `::warning`) সংযতভাবে ব্যবহার করুন।
- কমিট করার আগে প্রতিটি কমান্ড উদাহরণ টেস্ট করুন।

## জমা দেওয়ার আগে

```bash
cd docs && npm run check:docs && npm run generate
cd .. && npm run preflight
```

## পরবর্তী ধাপ

[ডেভেলপমেন্ট](/bn/contributing/development) এবং [টেস্টিং](/bn/contributing/testing) দেখুন।
