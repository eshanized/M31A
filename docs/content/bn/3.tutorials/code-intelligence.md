---
title: Impact ও Native LSP দিয়ে কোড ইন্টেলিজেন্স
description: নিরাপদে রিফ্যাক্টর করার আগে M31A Impact ডিপেন্ডেন্সি গ্রাফের সাথে নেটিভ LSP সিম্বল রেজোলিউশন ও রিনেম প্রিভিউ একসাথে ব্যবহার করুন।
---

এই টিউটোরিয়াল দেখায় কীভাবে শেয়ার করা কোড সম্পাদনার আগে **M31A Impact**
(ডিটারমিনিস্টিক স্ট্যাটিক ডিপেন্ডেন্সি গ্রাফ, git-ডিফ ব্লাস্ট রেডিয়াস ও LCOV
কভারেজ) এবং **Native LSP** (লাইভ ল্যাঙ্গুয়েজ-সার্ভার ডেফিনিশন, ডায়াগনস্টিকস ও
রিনেম প্রিভিউ) একত্রে ব্যবহার করবেন।

## পূর্বশর্ত

- একটি TypeScript, JavaScript বা Python রিপোজিটরিতে M31A `0.2.5` ইনস্টল থাকা।
- আপনার `PATH`-এ একটি stdio ল্যাঙ্গুয়েজ সার্ভার (যেমন TypeScript/JavaScript-এর
  জন্য `typescript-language-server` বা Python-এর জন্য `pyright-langserver`)। M31A
  কখনোই স্বয়ংক্রিয়ভাবে ল্যাঙ্গুয়েজ সার্ভার ইনস্টল করে না;
  [Native LSP](/bn/guides/lsp) দেখুন।

## ধাপ ১: Impact ইনডেক্স সিঙ্ক ও পরীক্ষা করুন

আপনার রিপোজিটরিতে একটি ইন্টারঅ্যাক্টিভ সেশন শুরু করে Impact কভারেজ দেখুন:

```text
/impact status
/impact index
```

M31A SHA-256 কনটেন্ট হ্যাশ ব্যবহার করে সমর্থিত ফাইলগুলো ইনক্রিমেন্টালি ইনডেক্স
করে এবং অনুমান না করে যেকোনো অসমর্থিত এক্সটেনশন বা ডাইনামিক কনস্ট্রাক্ট স্পষ্টভাবে
জানায়।

## ধাপ ২: সম্পাদনার আগে ব্লাস্ট রেডিয়াস পরিমাপ করুন

কোনো শেয়ার করা মডিউল বা সিম্বলের সিগনেচার বদলানোর আগে কারা এর ওপর নির্ভরশীল তা
দেখুন:

```text
/impact file packages/core/src/tools/tools.ts --compact
/impact symbol ImpactService --max-results 20
```

একটি ফাইল কেন অন্য একটি ফাইলের ওপর নির্ভরশীল তা জানতে:

```text
/impact explain packages/cli/src/ui/commands/impactCommand.ts packages/core/src/impact/service.ts
```

ওয়ার্কস্পেসে `coverage/lcov.info` থাকলে M31A Impact স্বয়ংক্রিয়ভাবে প্রভাবিত ফাইল
ও সিম্বলগুলোতে লাইন কভারেজ ম্যাপ করে এবং অপরিমাপকৃত কোড (`null`)-কে `0%`
কভারেজ থেকে স্পষ্টভাবে আলাদা রাখে।

## ধাপ ৩: প্ল্যান মোডে Native LSP ব্যবহার করুন

প্ল্যান মোডে (`Shift+Tab`) যান এবং এজেন্টকে `lsp` ব্যবহার করে ফাইল না বদলিয়েই
সঠিক সিম্বল লোকেশন, কম্পাইলার ডায়াগনস্টিকস ও নন-ডেস্ট্রাক্টিভ রিনেম প্রিভিউ
যাচাই করতে বলুন:

```text
Find all references to ImpactService, check current workspace diagnostics, and
preview renaming getStatus to fetchStatus using lsp without modifying any files.
```

যেহেতু `impact_analysis` এবং `lsp` উভয়ই প্ল্যান মোডে অনুমোদিত রিড-অনলি
(`Kind.Search`) টুল:

- `operation: "references"` সহ `lsp` লাইভ ল্যাঙ্গুয়েজ সার্ভার থেকে ১-ভিত্তিক
  ওয়ার্কস্পেস-আপেক্ষিক লোকেশন রিটার্ন করে।
- `operation: "diagnostics"` লাইভ টাইপ ত্রুটি দেখায়।
- `operation: "rename_preview"` ডিস্কে কোনো পরিবর্তন না করেই একটি
  `WorkspaceEdit` প্রিভিউ ফেরত দেয়।

## ধাপ ৪: পরিবর্তনের পর git ডিফ ইমপ্যাক্ট পরীক্ষা করুন

`default` বা `auto_edit` মোডে ফিরে গিয়ে রিফ্যাক্টর প্রয়োগ করার পর আপনার
আনকমিটেড বা স্টেজড পরিবর্তনের ব্লাস্ট রেডিয়াস যাচাই করুন:

```text
/impact diff
/impact diff --staged --json
```

## পরবর্তী ধাপ

- ভাষা কভারেজ, LCOV ইন্টিগ্রেশন এবং সীমাবদ্ধতার জন্য
  [Impact Analysis](/bn/guides/impact-analysis) পড়ুন।
- কাস্টম সার্ভার কনফিগারেশন এবং নিরাপত্তা সীমার জন্য
  [Native LSP](/bn/guides/lsp) পড়ুন।
