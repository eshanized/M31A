---
title: ডকুমেন্টেশন অবদান
description: M31A ডকুমেন্টেশন সাইট এবং জেনারেটেড রেফারেন্স মেটেরিয়াল কীভাবে মেইন্টেইন করবেন।
---

ডকুমেন্টেশন প্রোডাক্টের অংশ। যদি কোনো পরিবর্তন ইউজার-ফেসিং ফ্ল্যাগ, কমান্ড, সেটিং, বা আচরণ পরিবর্তন করে, তবে একই পুল রিকোয়েস্টে এই ডক্স আপডেট করুন।

## ডকুমেন্টেশন সাইট

পাবলিশড সাইট `website/`-এ একটি **VitePress 1** প্রজেক্ট:

```text
website/
├── index.md              # ল্যান্ডিং পেজ (layout: home)
├── docs/                 # মার্কডাউন ডকুমেন্টেশন
│   ├── index.md          # /docs/ ল্যান্ডিং পেজ
│   ├── concepts/
│   ├── tutorials/
│   ├── getting-started/
│   ├── guides/
│   ├── reference/
│   └── contributing/
├── .vitepress/
│   ├── config.mjs        # সাইট কনফিগ, নেভ, সাইডবার, সার্চ
│   ├── theme/            # কাস্টম থিম, CSS, Vue কম্পোনেন্ট
│   └── public/           # লোগো, ফেভিকন, সোশ্যাল কার্ড, .nojekyll
├── package.json
└── package-lock.json
`

লোকালি প্রিভিউ করুন:

```bash
cd website
npm install
npm run dev
```

স্ট্যাটিক সাইট বিল্ড করুন:

```bash
npm run build      # website/.vitepress/dist
npm run preview
`

VitePress ডেড ইন্টারন্যাল লিংকে বিল্ড ফেইল করে, তাই পুল রিকোয়েস্ট খোলার আগে লোকালি ভেরিফাই করুন।

## পৃষ্ঠা যোগ বা এডিট করা

১. `website/docs/`-এর অধীনে একটি মার্কডাউন ফাইল তৈরি বা এডিট করুন।
২. `title` এবং `description`সহ ফ্রন্ট ম্যাটার যোগ করুন।
৩. `.vitepress/config.mjs`-এ `themeConfig.sidebar`-এ এর রুট ব্যবহার করে পৃষ্ঠা রেজিস্টার করুন (যেন `/docs/reference/tools`)।
৪. ডক্সের মাঝপথে রিলেটিভ `.md` লিংক ব্যবহার করুন; VitePress সেগুলোকে সঠিক URL-এ রিরাইট করে এবং `/M31A/` বেস অটোমেটিকলি প্রিপেন্ড করে।
৫. হেডিং সেন্টেন্স কেসে রাখুন, সেকেন্ড পারসনে লিখুন, এবং কাজের উদাহরণ অন্তর্ভুক্ত করুন।

ভিজুয়াল সিস্টেম `.vitepress/theme/custom.css`-এ থাকে। রিইউজেবল Vue কম্পোনেন্ট `.vitepress/theme/components/`-এ আছে এবং `.vitepress/theme/index.js`-এ গ্লোবালি রেজিস্টারড। ইনডেক্স পেজে `<DocCards />` এবং হোম পেজে `<TerminalShowcase />` ব্যবহার করুন।

## ডিপ্লয়মেন্ট

`.github/workflows/docs.yml` `master`-এ পুশ হলে বিল্ড করে যা `website/`-কে স্পর্শ করে এবং `actions/upload-pages-artifact` এবং `actions/deploy-pages` দিয়ে `.vitepress/dist` ডিপ্লয় করে। পুল রিকোয়েস্ট ডিপ্লয় ছাড়া বিল্ড ভ্যালিডেট করে।

সাইট `https://eshanized.is-a.dev/M31A/`-এ পাবলিশড (`eshanized.github.io/M31A/` URL সেখানে রিডাইরেক্ট করে)। রিপোজিটরি Pages সেটিংস **GitHub Actions**-কে পাবলিশিং সোর্স হিসেবে ব্যবহার করে। ওয়ার্কফ্লো অ্যাকশন রিপোজিটরি পলিসি অনুযায়ী কমিট SHA-তে পিন করা থাকে।

## জেনারেটেড ডকুমেন্টেশন

রিপোজিটরি রুটে স্ক্রিপ্ট থাকে যা সোর্স অফ ট্রুথ থেকে রেফারেন্স মেটেরিয়াল জেনারেট করে:

| কমান্ড | আউটপুট |
| --- | --- |
| `npm run schema:settings` | `schemas/settings.schema.json` |
| `npm run docs:settings` | `docs/reference/configuration.md` এবং `docs/cli/settings.md`-এ সেটিংস সেকশন (যখন সেই ফাইলগুলো বিদ্যমান থাকে) |
| `npm run docs:keybindings` | `docs/reference/keyboard-shortcuts.md`-এ শর্টকাট টেবিল (যখন ফাইলটি বিদ্যমান থাকে) |

এই স্ক্রিপ্টগুলো শুধু `<!-- SETTINGS-AUTOGEN:START -->` এবং `<!-- SETTINGS-AUTOGEN:END -->` যেন মার্কার কমেন্টের মাঝপথে লিখে, এবং যেসব ফাইল উপস্থিত নয় সেগুলো স্কিপ করে। জেনারেটেড কনটেন্ট ক্যারেন্ট কিনা ভেরিফাই করতে `--check` ব্যবহার করুন। কোনো সেটিং বা কীবোর্ডিং পরিবর্তন হলে, এই সাইটের সম্পর্কিত পেজও আপডেট করুন।

## রুট ডকুমেন্টেশন ফাইল

রিপোজিটরি রুট `README.md`, `CONTRIBUTING.md`, `ROADMAP.md`, `SECURITY.md`, এবং `M31A.md` রাখে। প্রোডাক্ট আচরণ পরিবর্তন হলে সেগুলো সিঙ্কে রাখুন।

## স্টাইল গাইড

- হেডিংর জন্য সেন্টেন্স কেস এবং প্রেজেন্ট টেন্স ব্যবহার করুন।
- রিডারকে "আপনি" হিসেবে এড্রেস করুন।
- প্যারাগ্রাফ ছোট রাখুন এবং ফলাফল দিয়ে শুরু করুন (BLUF)।
- কোড ফেন্স ভাষা দিয়ে ট্যাগ করুন (`bash`, `json`, `text`)।
- VitePress কলআউট (`::: note`, `::: tip`, `::: warning`) সयंমিত ব্যবহার করুন।
- কমিট করার আগে প্রতিটি কমান্ড উদাহরণ টেস্ট করুন।

## জমা দেওয়ার আগে

```bash
cd website && npm run build
cd .. && npm run preflight
`

## পরবর্তী ধাপ

[ডেভেলপমেন্ট](./development.md) এবং [টেস্টিং](./testing.md) দেখুন।