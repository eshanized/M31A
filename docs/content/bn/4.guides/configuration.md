---
title: কনফিগারেশন
description: M31A সেটিংস কোথায় থাকে, স্কোপ কীভাবে মার্জ হয়, এবং সেগুলোকে নিরাপদে কীভাবে এডিট করুন।
---

M31A সেটিংস JSON ফাইল যেগুলো একটি জেনারেটেড JSON স্কিমার বনামে ভ্যালিডেটেড। স্কিমা রিপোজিটরিতে `schemas/settings.schema.json`-এ পাবলিশড।

## সেটিংস ফাইল

| স্কোপ | লোকেশন | উদ্দেশ্য |
| --- | --- | --- |
| ইউজার | `~/.m31a/settings.json` | সকল প্রজেক্ট জুড়ে পারসোনাল ডিফল্ট। |
| ওয়ার্কস্পেস | `<project>/.m31a/settings.json` | প্রজেক্ট-স্পেসিফিক ওভাররাইড, যখন কোনো সিক্রেট নেই তখন কমিট করার জন্য নিরাপদ। |
| সিস্টেম | সিস্টেম সেটিংস পথের মাধ্যমে কনফিগার্ড | মেশিন-ব্যাপী ডিফল্ট, প্রায়শ অ্যাডমিনিস্ট্রেটর দ্বারা ম্যানেজড। |
| অ্যাডমিন | রিমোট/অ্যাডমিন পলিসি পথ | প্রয়োগ করা সীমাবদ্ধতা যেগুলো ইউজার ওভাররাইড করতে পারে না। |

এনভায়রনমেন্ট ভেরিয়েবল ফাইল সেটিংসকে ওভাররাইড করতে পারে; [এনভায়রনমেন্ট ভেরিয়েবল](/bn/reference/environment-variables) দেখুন।

## মার্জ আচরণ

সেটিংস প্রতি-কি কৌশল ব্যবহার করে স্কোপ দ্বারা মার্জ করা হয়:

- `REPLACE` — সবচেয়ে স্পেসিফিক স্কোপ জয় করে।
- `CONCAT` — অ্যারে মান কনক্যাট হয়।
- `UNION` — ডুপ্লিকেট মান সরানো হয়।
- `SHALLOW_MERGE` — অবজেক্ট কির লেভেল মার্জ হয়।

স্কিমার প্রতিটি কি তার ক্যাটগরি, ডিফল্ট মান, এবং রিস্টার্ট প্রয়োজন কিনা রেকর্ড করে।

## সেটিংস এডিট করা

`/settings` ডায়ালগ ব্যবহার করে ভ্যালিডেশনসহ সেটিংস ব্রাউজ ও এডিট করুন, অথবা JSON ফাইলটি সরাসরি এডিট করুন। একটি মিনিমাম ইউজার সেটিংস ফাইল:

```json
{
  "general": {
    "defaultApprovalMode": "auto_edit",
    "vimMode": false,
    "checkpointing": {"enabled": true}
  },
  "model": {
    "name": "qwen/qwen4-35b-a3b",
    "thinkingEffort": "medium",
    "compressionThreshold": 0.5
  },
  "ui": {
    "theme": "M31A",
    "hideBanner": true
  },
  "tools": {
    "allowed": ["read_file", "glob", "grep_search"]
  }
}
```

`/settings` খুলে হাতে এডিট করা ফাইলটি ভ্যালিডেট করুন — অবৈধ মান স্কিমার বিরুদ্ধে ফ্ল্যাগ করা হয়।

## কনটেক্স্ট ফাইল (`M31A.md`)

`M31A.md` একটি প্লেইন মার্কডাউন ফাইল যা এজেন্টের কনটেক্স্টে লোড করা হয়। ডিফল্টভাবে M31A ডিরেক্টরি ট্রিয়ের উপরে `M31A.md` ফাইল খুঁজে বের করে, `.git` যেন বাউন্ডরিতে থামে। ডিসকভারি কন্ট্রোল করুন:

- `context.fileName` — একটি স্ট্রিং বা ফাইলনেমের অ্যারে,
- `context.includeDirectories` — স্ক্যান করার জন্য একস্ট্রা ডিরেক্টরি,
- `context.discoveryMaxDirs` — সার্চ লিমিট (ডিফল্ট `200`),
- `context.memoryBoundaryMarkers` — বাউন্ডরি নাম (ডিফল্ট `.git`),
- `context.loadMemoryFromIncludeDirectories` — `/memory reload`-এ একস্ট্রা ডিরেক্টরি অন্তর্ভুক্ত করুন,
- `context.fileFiltering` — গিট-অवেয়ার ইগ্নোর আচরণ।

প্রজেক্ট মেমরি ইনস্পেক্ট ও মেইনটেইন করতে `/memory show`, `/memory reload`, এবং `/init` ব্যবহার করুন।

## ইগ্নোর ফাইল

- সার্চের সময় `.gitignore` মেনে চলা হয় (`context.fileFiltering.respectGitIgnore`)।
- `.m31aignore` ডিফল্টভাবে মেনে চলা হয় (`context.fileFiltering.respectM31aIgnore`)।
- `advanced.excludedEnvVars` নামকৃত এনভায়রনমেন্ট ভেরিয়েবলকে প্রজেক্ট কনটেক্স্ট থেকে বাদ রাখে; `advanced.ignoreLocalEnv` জেনেরিক `.env` ফাইল উপেক্ষা করে।

## থিম

বিল্ট-ইন থিম হিসেবে **M31A** এবং **Dracula** আছে। `ui.theme` সেট করুন বা `/theme` ব্যবহার করুন। কাস্টম থিম `ui.customThemes`-এ ডিক্লেয়ার করা হয়।

## সাইডবার কাস্টমাইজেশন

লাইভ প্রিভিউসহ ইন্টারঅ্যাক্টিভ সাইডবার এডিটর খুলতে `/sidebar` (এলিয়াস `/statusline`) চালান। অর্ডারড সেকশনগুলোতে `workspace`, `git-branch`, `sandbox`, `model-name`, `openrouter-quota`, `context-used`, `memory-usage`, `session-id`, `hostname`, `auth`, `code-changes`, `token-count`, `mcp-status`, এবং `skill-activity` অন্তর্ভুক্ত। অর্ডারড লিস্টের বাইরের ডিসপ্লে ব্লকগুলো টগল করা যায়:

- `ui.sidebar.showProviderBadge` (ডিফল্ট `true`)
- `ui.sidebar.showApiKeys` (ডিফল্ট `true`)
- `ui.sidebar.showSessionStatus` (ডিফল্ট `true`)
- `ui.sidebar.showFooter` (ডিফল্ট `true`)

জরুরি স্ট্যাটাস দুর্ঘটনাবশত লুকিয়ে যাওয়া ঠেকাতে ট্রানজিয়েন্ট অ্যাপ্রুভাল/মোড/এরর নির্দেশকগুলো স্বয়ংক্রিয় থাকে।

## AI অবদান অ্যাট্রিবিউশন

`git.attribution` আপনার নিজস্ব Git author/committer পরিচয় বা শ্যাডো চেকপয়েন্টিং পরিবর্তন না করে ঐচ্ছিক কমিট ট্রেইলার কনফিগার করে:

- `git.attribution.enabled` (ডিফল্ট `true`)
- `git.attribution.name` (ডিফল্ট `M31A`)
- `git.attribution.email` (ডিফল্ট `373349270+m31a-code[bot]@users.noreply.github.com`)

ভ্যালিডেশন ও অপ্ট-আউট বিবরণের জন্য [সেটিংস রেফারেন্স](/bn/reference/settings) দেখুন।

## জেনারেটেড ডকুমেন্টেশন এবং স্কিমা

রিপোজিটরি মেশিন-রিডেবল এবং হিউম্যান-রিডেবল সেটিংস ডকুমেন্টেশন রি-জেনারেট করতে পারে:

```bash
npm run schema:settings     # schemas/settings.schema.json লেখে
npm run docs:settings       # ডক্সে জেনারেটেড সেকশন লেখে
npm run docs:keybindings    # ডক্সে জেনারেটেড শর্টকাট টেবিল লেখে
```

জেনেরেটর `<!-- SETTINGS-AUTOGEN:START -->` যেন মার্কার কমেন্ট ব্যবহার করে এবং যেসব ফাইল উপস্থিত নয় সেগুলো স্কিপ করে। তারা `--check`-ও সাপোর্ট করে যাতে জেনারেটেড আউটপুট ক্যארেন্ট কিনা ভেরিফাই করা যায়।

## পরবর্তী ধাপ

- পুরো [সেটিংস রেফারেন্স](/bn/reference/settings) ব্রাউজ করুন।
- [আপ্রুবাল মোড](/bn/guides/approval-modes) এবং পলিসি সম্পর্কে জানুন।