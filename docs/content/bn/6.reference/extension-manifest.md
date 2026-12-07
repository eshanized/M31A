---
title: এক্সটেনশন ম্যানিফেস্ট
description: m31a-extension.json ফিল্ড, অবদান ডিরেক্টরি, ইনস্টল মেটাডেটা, এবং ভেরিয়েবল হাইড্রেশন।
---

একটি এক্সটেনশন `~/.m31a/extensions/<name>/`-এর অধীনে ইনস্টল করা একটি ডিরেক্টরি যার একটি ম্যানিফেস্ট আছে যার নাম **`m31a-extension.json`**। লোডার `packages/cli/src/config/extension.ts` এবং `extension-manager.ts`।

## মিনিমাল ম্যানিফেস্ট

```json
{
  "name": "my-extension",
  "version": "1.0.0"
}
```

`name` এবং `version` উভয়ই আবশ্যক।

## ম্যানিফেস্ট ফিল্ড

| ফিল্ড | টাইপ | উদ্দেশ্য |
| --- | --- | --- |
| `name` | স্ট্রিং | আবশ্যক; লোড হলে ভ্যালিডেটেড। |
| `version` | স্ট্রিং | আবশ্যক। |
| `mcpServers` | অবজেক্ট | এক্সটেনশন দ্বারা অবদানকৃত নামকৃত MCP সার্ভার ডেফিনিশন। |
| `contextFileName` | স্ট্রিং বা অ্যারে | অতিরিক্ত কনটেক্স্ট ফাইল। |
| `excludeTools` | অ্যারে | এক্সটেনশন সক্রিয় থাকা অবস্থায় লুকানো টুলস। |
| `settings` | অ্যারে | `${...}` ভেরিয়েবলসহ ইউজার-কনফিগারেবল সেটিংস। |
| `themes` | অ্যারে | কাস্টম থিম ডেফিনিশন। |
| `plan.directory` | স্ট্রিং | প্ল্যান আর্টিফ্যাক্ট ডিরেক্টরি; রিলেটিভ হলে উচিত এবং `..` থাকতে পারবে না। |
| `migratedTo` | স্ট্রিং | মাইগ্রেশন মার্কার। |

একটি সেটিং এন্ট্রিতে `name`, `description`, `envVar`, এবং অপশনাল `sensitive` থাকে। সেনসিটিভ মান OS কিচেইনে যায়; অন্যান্য মান এক্সটেনশনের `.env` ফাইলে যায়। ওয়ার্কস্পেস মান ইউজার মানের ওপর প্রাধান্য পায়।

ম্যানিফেস্টের `${...}` ভেরিয়েবল `extensionPath`, `workspacePath`, পথ সেপারেটর, এবং `/` থেকে হাইড্রেটেড হয়।

## অবদান ডিরেক্টরি

এই এক্সটেনশন ফোল্ডার থেকে আবিষ্কৃত হয়, ম্যানিফেস্টে ঘোষিত হয় না:

| পথ | অবদান |
| --- | --- |
| `skills/` | `SKILL.md` সহ এজেন্ট স্কিলস। |
| `agents/` | এজেন্ট ডেফিনিশন। |
| `hooks/hooks.json` | `{ "hooks": { "<Event>": [...] } }` আকারে হুক ডেফিনিশন, শুধু `hooksConfig.enabled` true থাকলে লোড হয়। |
| `commands/*.toml` | কাস্টম স্ল্যাশ কমান্ড। |
| `policies/*.toml` | পলিসি রুল। এক্সটেনশন রুল `allow` বা YOLO দিতে পারে না। |

থিমগুলো ম্যানিফেস্টের `themes` অ্যারেতে ডিক্লেয়ার করা হয়।

## ইনস্টল মেটাডেটা

ইনস্টলড এক্সটেনশনে `.m31a-extension-install.json` থাকে:

```json
{
  "source": "https://github.com/owner/repo.git",
  "type": "git",
  "ref": "main",
  "autoUpdate": true
}
```

`type` হলো `git`, `local`, `link`, বা `github-release`; GitHub রিলিজ ইনস্টল `releaseTag`-ও স্টোর করে। সোর্স অপশনে `allowPreRelease` থাকে। একটি লক ফাইল `<extensionsDir>/<name>.lock` হিসেবে `proper-lockfile` দিয়ে তৈরি হয়।

## এক্সটেনশন ম্যানেজ করা

```bash
m31a extensions install <source>
m31a extensions list
m31a extensions link <path>
m31a extensions validate <path>
m31a extensions update [name]
m31a extensions disable <name>
m31a extensions enable <name>
```

একটি ইনভোকেশনের জন্য কোন এক্সটেনশন লোড হবে সেটি সীমাবদ্ধ করতে `m31a -e <list>` ব্যবহার করুন এবং সেগুলো লিস্ট করতে `-l`। TUI-তে, `/extensions` CLI অপারেশনের পাশাপাশি `explore`, `reload`, এবং `config` প্রদান করে।

## সিকিউরিটি

- হুক এবং MCP ডেফিনিশন রিভিউ করুন এক্সিকিউটেবল কোডের মতো।
- `security.blockGitExtensions` Git-ভিত্তিক ইনস্টল ব্লক করে; `security.allowedExtensions` রেগুলার এক্সপ্রেশন দিয়ে সোর্স সীমাবদ্ধ করে।
- `admin.extensions`-এর অধীনে অ্যাডমিন সেটিংস সংগঠন পলিসি প্রয়োগ করতে পারে।

## পরবর্তী ধাপ

[এক্সটেনশন](/bn/guides/extensions) এবং বান্ডেলড উদাহরণ `packages/cli/src/commands/extensions/examples/`-এর অধীনে দেখুন।