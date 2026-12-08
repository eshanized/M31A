---
title: এক্সটেনশন
description: M31A এক্সটেনশন ইনস্টল, লিঙ্ক, কনফিগার, এবং অথর করুন।
---

এক্সটেনশন কমান্ড, স্কিল, এজেন্ট, MCP সার্ভার, হুক, পলিসি, এবং থিমকে একটি পুনরাবৃত্তি করারযোগ্য ইউনিটে বান্ডল করে। এক্সটেনশন ম্যানেজমেন্ট `packages/cli/src/config/extension-manager.ts`-এ বাস্তবায়ন করা হয়েছে।

## CLI কমান্ড

```bash
m31a extensions install <source>
m31a extensions uninstall <name>
m31a extensions list
m31a extensions update [name]
m31a extensions disable <name>
m31a extensions enable <name>
m31a extensions link <path>
m31a extensions new <name>
m31a extensions validate <path>
m31a extensions config <name>
```

`extension` হলো `extensions` এর এলিয়াস। একটি `-e/--extensions` CLI ফ্ল্যাগ নির্বাচন করে যে কোন এক্সটেনশন একটি ইনভোকেশনের জন্য লোড হবে; `-l/--list-extensions` সেগুলো লিস্ট করে এবং বের হয়।

TUI-তে, `/extensions` `list`, `update`, `disable`, `enable`, `install`, `link`, `uninstall`, `explore`, `reload`, এবং `config` সাপোর্ট করে।

## ইনস্টলেশন সোর্স

- Git রিপোজিটরি, ক্লোন করা এবং এক্সটেনশন লকফাইলে ট্র্যাক করা।
- `link` দিয়ে লোকাল ডিরেক্টরি, ডেভেলপমেন্টের সময় উপযোগী।
- অফিসিয়াল ক্যাটালগ (`https://m31a.tonmoyinfrastructure.org/extensions/registry.json`) থেকে রেজিস্ট্রি এন্ট্রি, যখন `experimental.extensionRegistry` সক্রিয় থাকে (`/extensions explore`-এর মাধ্যমে ব্রাউজযোগ্য, অথবা `experimental.extensionRegistryURI` / `M31A_EXTENSION_REGISTRY_URI` দিয়ে কাস্টমাইজযোগ্য)।

`security.blockGitExtensions` Git-ভিত্তিক ইনস্টলেশন সম্পূর্ণরূপে ব্লক করে, এবং `security.allowedExtensions` রেগুলার এক্সপ্রেশন দিয়ে সোর্স সীমাবদ্ধ করে।

## বান্ডেলড উদাহরণ

রিপোজিটরিতে উদাহরণ এক্সটেনশন `packages/cli/src/commands/extensions/examples/` এবং `bundle/examples/`-এর অধীনে অন্তর্ভুক্ত:

| উদাহরণ | প্রদর্শন করে |
| --- | --- |
| `custom-commands` | কাস্টম স্ল্যাশ কমান্ড ডিফাইন করা। |
| `exclude-tools` | টুল সেট সীমাবদ্ধ করা। |
| `hooks` | ইভেন্ট হুক। |
| `mcp-server` | MCP সার্ভার বান্ডল করা। |
| `policies` | পলিসি রুল। |
| `skills` | বান্ডেলড এজেন্ট স্কিল। |
| `themes-example` | কাস্টম থিম। |

## সেটিংস

```json
{
  "extensions": {"disabled": []},
  "experimental": {
    "extensionManagement": true,
    "extensionConfig": true,
    "extensionRegistry": true,
    "extensionReloading": false
  },
  "admin": {"extensions": {}}
}
```

CLI রিস্টার্ট ছাড়া এক্সটেনশন লোড ও আনলোড করতে `extensionReloading` এনাবল করুন। অ্যাডমিন সেটিংস এক্সটেনশন ইনস্টলেশন এবং ব্যবহার সীমাবদ্ধ করতে পারে।

## ডেভেলপমেন্ট টিপস

- এক্সটেনশন শেয়ার করার আগে `m31a extensions validate <path>` চালান।
- ডেভেলপমেন্টের সময় `link` ব্যবহার করুন যাতে পরিবর্তন রি-ইনস্টল ছাড়া পিক আপ হয়।
- ক্রেডেনশিয়াল এক্সটেনশন কনফিগারেশন থেকে বাদ রাখুন; বদলে সেগুলোর জন্য প্রম্পট করুন।
- এক্সটেনশন হুক এবং MCP ডেফিনিশন রিভিউ করুন এক্সিকিউটেবল কোডের মতো।

## পরবর্তী ধাপ

একক এক্সটেনশন পয়েন্টের জন্য [MCP](/bn/guides/mcp), [স্কিল](/bn/guides/skills), এবং [হুক](/bn/guides/hooks) দেখুন।