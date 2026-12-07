---
title: একটি কাস্টম এক্সটেনশন প্যাকেজ করুন
description: একটি স্ল্যাশ কমান্ড, স্কিল, MCP সার্ভার, হুক, এবং পলিসি একটি এক্সটেনশনে বান্ডল করুন, তারপর এটি ভ্যালিডেট এবং লিঙ্ক করুন।
---

একটি এক্সটেনশন হলো `m31a-extension.json` এবং অপশনাল অ্যাসেটসহ একটি ডিরেক্টরি। এই টিউটোরিয়াল পिछলো টিউটোরিয়ালের টুকরোগুলোকে একটি ইনস্টলযোগ্য ইউনিটে অ্যাসেম্বল করে।

## পূর্বশর্ত

- [কাস্টম স্কিল](/bn/tutorials/custom-skill), [কাস্টম হুক](/bn/tutorials/custom-hook), এবং [কাস্টম MCP সার্ভার](/bn/tutorials/custom-mcp-server) এর মাধ্যমে কাজ করুন, অথবা `bundle/examples/` থেকে উদাহরণ অ্যাসেট কপি করুন।
- [এক্সটেনশন](/bn/guides/extensions) এবং [এক্সটেনশন মডেল](/bn/concepts/extension-model) পড়ুন।

## ১. ডিরেক্টরি স্ক্যাফোল্ড করুন

```bash
mkdir -p /tmp/m31a-team-ext/{commands,skills/echo-guide,hooks,policies,scripts}
cd /tmp/m31a-team-ext
```

`m31a-extension.json` তৈরি করুন:

```json
{
  "name": "m31a-team-ext",
  "version": "1.0.0",
  "mcpServers": {
    "echo-demo": {
      "command": "node",
      "args": ["${extensionPath}${/}scripts/echo-server.js"],
      "cwd": "${extensionPath}",
      "timeout": 30000
    }
  },
  "excludeTools": []
}
```

`${extensionPath}`, `${workspacePath}`, এবং `${/}` লোড টাইমে হাইড্রেটেড হয়। এক্সটেনশনে `mcp add` প্রয়োজন নেই; সার্ভার ডেফিনিশন ম্যানিফেস্টের অংশ।

## ২. একটি স্ল্যাশ কমান্ড যোগ করুন

`commands/team/summary.toml` তৈরি করুন:

```toml
prompt = """
Summarize the current repository for `{{args}}`.
List the main packages, build commands, and test commands.
"""
```

কমান্ডের নাম `commands/` এর সাপেক্ষে পথ থেকে প্রাপ্ত হয়, তাই এটি `team` গ্রুপের অধীনে `/summary`। কমান্ড ফাইলগুলো ইউজার, প্রজেক্ট, এবং এক্সটেনশন ডিরেক্টরি থেকে সেরিয়ালি লোড হয়; конфликтуআল এক্সটেনশন কমান্ড ইউজার কমান্ড স্যালেন্টলি রিপ্লেস করার বদলে রিনেম করা হয়।

## ৩. একটি স্কিল যোগ করুন

`skills/echo-guide/SKILL.md` তৈরি করুন:

```markdown
---
name: echo-guide
description: Explain how to call the echo-demo MCP server and interpret its response.
---

# Echo guide

১. `/mcp list` দিয়ে সার্ভারটি লিস্টেড কিনা কনফার্ম করুন।
২. `/mcp schema` দিয়ে এর স্কিমা ইনস্পেক্ট করুন।
৩. একটি ছোট `message` আর্গুমেন্ট দিয়ে `echo` টুল কল করুন।
৪. রিটার্ন হওয়া সঠিক টেক্সট রিপোর্ট করুন; প্যারাফ্রেজ করবেন না।
```

স্কিলটি এক্সটেনশন স্কোপে আবিষ্কৃত হবে, ইউজার এবং ওয়ার্কস্পেস স্কিলের আগে। ফ্রন্ট ম্যাটার কনস্ট্রেইন্টের জন্য [কাস্টম স্কিল](/bn/tutorials/custom-skill) দেখুন।

## ৪. একটি MCP সার্ভার যোগ করুন

[কাস্টম MCP সার্ভার](/bn/tutorials/custom-mcp-server) থেকে মিনিমাল সার্ভারটি `scripts/echo-server.js`-এ কপি করুন। এটি stdout-ক্লিন রাখুন: প্রোটোকল ট্রাফিক শুধু একমাত্র stdout আউটপুট হতে হবে।

## ৫. একটি হুক যোগ করুন

`hooks/hooks.json` তৈরি করুন:

```json
{
  "hooks": {
    "SessionStart": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node ${extensionPath}${/}scripts/on-start.cjs"
          }
        ]
      }
    ]
  }
}
```

এবং `scripts/on-start.cjs`:

```javascript
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
fs.appendFileSync(
  path.join(os.tmpdir(), 'm31a-extension-hooks.log'),
  `${new Date().toISOString()} session started\n`,
);
process.stdout.write('{}');
```

এটি বান্ডেলড `hooks` উদাহরণকে মিরর করে। হুকগুলো শুধু তখন পড়া হয় যখন `hooksConfig.enabled` true থাকে, এবং এক্সটেনশন হুক যেকোনো কনফিগার্ড এক্সটেনশন সেটিংসের সাথে হাইড্রেটেড হয়।

::warning
হুক কমান্ড আপনার প্রিভিলেজের সাথে চলে। এক্সটেনশন হুক রিভিউ করুন ঠিক এক্সিকিউটেবল কোডের মতো, এবং লগ টার্গেট ডিসপোজেবল রাখুন।
::

## ৬. একটি পলিসি যোগ করুন (ঐচ্ছিক)

`policies/policies.toml` তৈরি করুন:

```toml
[[rule]]
toolName = "grep_search"
argsPattern = "(\\.env|id_rsa)"
decision = "deny"
priority = 200
denyMessage = "Sensitive file search is blocked by m31a-team-ext."
```

এক্সটেনশন পলিসি টিয়ার ২-এ থাকে। `ALLOW` ডিসিশন এবং YOLO-মোড রুল লোড হলে ডিসকার্ড করা হয়, তাই একটি এক্সটেনশন শুধু পারমিশন টাইট করতে পারে। [পলিসি ইভ্যালুয়েশন](/bn/concepts/policy-evaluation) দেখুন।

## ৭. ভ্যালিডেট করুন

```bash
m31a extensions validate /tmp/m31a-team-ext
```

ভ্যালিডেশন ম্যানিফেস্ট, ভার্সন, কনটেক্স্ট ফাইল পথ, এবং MCP সার্ভার ট্রান্সপোর্ট ডেফিনিশন চেক করে। এটি আপনার হুক বা MCP সার্ভার এক্সিকিউট করে না; `node scripts/echo-server.js` এবং `node scripts/on-start.cjs` দিয়ে আলাদাভাবে স্মোক-টেস্ট করুন।

## ৮. লিঙ্ক এবং ভেরিফাই করুন

```bash
m31a extensions link /tmp/m31a-team-ext
m31a extensions list
```

লিঙ্কিং সোর্স ডিরেক্টরিকে জায়গায় রাখে, তাই এডিটস রি-ইনস্টল ছাড়া পিক আপ হয়। এককালীন রানের জন্য আপনি এক্সটেনশন স্পষ্টভাবে সিলেক্টও করতে পারেন:

```bash
m31a -e m31a-team-ext --list-extensions
```

TUI শুরু করুন এবং প্রতিটি অ্যাসেট চেক করুন:

```text
/extensions list
/skills list
/mcp list
/mcp schema
/policies list
/hooks panel
/summary "this repository"
```

অপেক্ষিত পর্যবেক্ষণ:

- এক্সটেনশন সক্রিয় এবং লিস্টেড;
- `echo-guide` স্কিল লিস্টে দেখায়;
- `echo-demo` এর `echo` টুল স্কিমাসহ দেখায়;
- এক্সটেনশন পলিসি `/policies list`-এ দেখায়;
- `SessionStart` `/hooks panel`-এ দেখায়;
- `/summary` বান্ডেলড কমান্ড চালায়।

স্টার্টআপের পর হুক লগ চেক করুন:

```bash
cat /tmp/m31a-extension-hooks.log
```

## ৯. এক্সপ্লোয়েশন এবং ডিস্ট্রিবিউশন

এক্সপ্লোয়েশন `extension-enablement.json`-এ প্রতি এক্সটেনশন ট্র্যাক করা হয়, পথ ওভাররাইড এবং ইউজার/ওয়ার্কস্পেস স্কোপসহ:

```bash
m31a extensions disable m31a-team-ext
m31a extensions enable m31a-team-ext
```

`-e none` একটি ইনভোকেশনের জন্য সব এক্সটেনশন ডিজেবল করে। `extensions.disabled`, `security.blockGitExtensions`, এবং `security.allowedExtensions` स्थायी कंट्रोल प्रदान करता है। TUI-র ভিতরে হট `enable`, `disable`, এবং `reload` এর জন্য `experimental.extensionReloading` প্রয়োজন।

এক্সটেনশন বিতরণ করতে, ডিরেক্টরিকে একটি Git রিপোজিটরিতে কমিট করুন এবং `m31a extensions install <source>` ব্যবহার করুন। ম্যানিফেস্ট থেকে ক্রেডেনশিয়াল বাদ রাখুন; বদলে `settings` ডেফিনিশন এবং এনভায়রনমেন্ট ভেরিয়েবল ব্যবহার করুন।

## সমস্যা সমাধান

| লক্ষণ | সমাধান |
| --- | --- |
| `validate` ভার্সনে ফেইল | সেমভার যেন `1.0.0` ব্যবহার করুন। |
| MCP সার্ভার লিস্টেড নেই | হাইড্রেটেড `${extensionPath}` পথ এবং `mcp.excluded` চেক করুন। |
| স্কিল দৃশ্যমান নেই | `skills/<name>/SKILL.md` এবং `skills.disabled` কনফার্ম করুন। |
| হুক ফায়ার হচ্ছে না | `hooksConfig.enabled` এবং `hooks/hooks.json` নেস্টিং চেক করুন। |
| পলিসি রুল উপেক্ষা | এক্সটেনশন থেকে `ALLOW` রুল উদ্দেশ্য করে ডিসকার্ড করা হয়। |

## পরবর্তী ধাপ

- ইনস্টলেশন সোর্সের জন্য [এক্সটেনশন](/bn/guides/extensions) পড়ুন।
- থার্ড-পার্টি এক্সটেনশন ইনস্টল করার আগে [স্যান্ডবক্স হার্ডেনিং](/bn/tutorials/sandbox-hardening) পড়ুন।
- একটি এক্সটেনশন-চালিত রান কী রেকর্ড করে সেটি জানতে [সেশন স্টোরেজ](/bn/concepts/session-storage) পড়ুন।