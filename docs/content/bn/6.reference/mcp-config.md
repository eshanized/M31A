---
title: MCP সার্ভার কনফিগারেশন
description: সঠিক MCP সার্ভার ফিল্ড, ট্রান্সপোর্ট, টাইমআউট, OAuth, এবং কনফিগারেশন প্রেসিডেন্স।
---

MCP সার্ভার ডেফিনিশন সেটিংসে `mcpServers` অবজেক্টে এবং এক্সটেনশন ম্যানিফেস্টে থাকে। রানটাইম টাইপ `packages/core/src/config/config.ts`-এ; ক্লায়েন্ট লজিক `mcp-client.ts`-এ।

## সার্ভার ফিল্ড

| ফিল্ড | উদ্দেশ্য |
| --- | --- |
| `command` | stdio ট্রান্সপোর্টের জন্য এক্সিকিউটেবল। |
| `args` | stdio-এর জন্য আর্গুমেন্ট অ্যারে। |
| `env` | সার্ভারের জন্য এনভায়রনমেন্ট ভেরিয়েবল। |
| `cwd` | stdio-এর জন্য ওয়ার্কিং ডিরেক্টরি। |
| `url` | HTTP/SSE এন্ডপয়েন্ট। |
| `httpUrl` | ডিপ্রিকেটেড HTTP/SSE এন্ডপয়েন্ট। |
| `type` | কোরে `sse` বা `http` ট্রান্সপোর্ট হিন্ট; সেটিংস স্কিমা `stdio`-ও ডকুমেন্ট করে। |
| `headers` | রিমোট সার্ভারের জন্য HTTP হেডার। |
| `tcp` | WebSocket টার্গেট। |
| `timeout` | মিলিসেকেন্ডে অপারেশন টাইমআউট। |
| `trust` | সার্ভার বিশ্বস্ত কিনা। |
| `description` | মানব-পঠনযোগ্য বিবরণ। |
| `includeTools` / `excludeTools` | টুল ফিল্টার। |
| `oauth` | OAuth কনফিগারেশন অবজেক্ট। |
| `authProviderType`, `targetAudience`, `targetServiceAccount` | অ্যাডভান্সড অথ ফিল্ড। |

## উদাহরণ

```json
{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"],
      "timeout": 30000
    },
    "remote": {
      "url": "https://example.com/mcp",
      "type": "http",
      "headers": {"X-Example": "value"}
    }
  }
}
```

## ট্রান্সপোর্ট এবং ডিফল্ট

- `httpUrl` উপস্থিত থাকলে প্রাধান্য পায় (ডিপ্রিকেটেড; যদি `httpUrl` এবং `url` উভয়ই সেট থাকে তবে ওয়ার্নিং ইমিট করা হয়)।
- `type: http` বা `type: sse` সহ `url` সেটি ট্রান্সপোর্ট সিলেক্ট করে; টাইপ ছাড়া `url` স্ট্রিমেবল HTTP ব্যবহার করে এবং HTTP 404-এ SSE-তে ফলব্যাক করে।
- stdio-এর জন্য একটি ট্রাস্টেড ফোল্ডার প্রয়োজন। এনভায়রনমেন্ট মান স্যানিটাইজড হয় এবং `${...}` রেফারেন্স স্যানিটাইজড এনভায়রনমেন্ট থেকে এক্সপ্যান্ড হয়।
- কানেক্ট, কল, এবং লিস্ট অপারেশনের জন্য ডিফল্ট টাইমআউট **১০ মিনিট**।
- OAuth স্পষ্ট `authorizationUrl` এবং `tokenUrl`, বা `WWW-Authenticate` এবং OAuth মেটাডেটার মাধ্যমে ডিসকভারি সাপোর্ট করে।

## মার্জ এবং প্রেসিডেন্স

- সেটিংস `mcpServers` স্কোপ জুড়ে একটি শ্যালো-মার্জড অবজেক্ট।
- অ্যাডমিন অ্যালোওলিস্ট সার্ভার ফিল্টার করে এবং `serverCommand` ক্লিয়ার করে; অ্যাডমিন-অবশ্যক সার্ভার পরে ইনজেক্ট হয়।
- যখন একটি এক্সটেনশন এবং ইউজার কনফিগারেশন একই সার্ভার ডিফাইন করে, ইউজার কনফিগারেশন ওভাররাইড করে।
- `includeTools` ডেফিনিশনে ইন্টারসেক্টেড হয়; `excludeTools` ইউনিয়ন হয়; `env` অবজেক্ট মার্জ হয়।
- একই সার্ভার নাম ডিফাইনকারী দুটি এক্সটেনশন অস্পষ্টতা এড়াতে স্কিপ করা হয়।
- সেশন এনাবলমেন্ট ফাইল এবং `mcp.allowed` / `mcp.excluded` সার্ভারকে ডিজেবল করতে পারে। `--allowed-mcp-server-names` একটি ইনভোকেশনের জন্য সার্ভার সীমাবদ্ধ করে।

## ম্যানেজমেন্ট

```bash
m31a mcp add <name> <commandOrUrl> [args...]
m31a mcp list
m31a mcp enable <name>
m31a mcp disable <name>
m31a mcp remove <name>
```

TUI-তে: `/mcp auth`, `list`, `desc`, `schema`, `reload`, `enable`, `disable`।

## পরবর্তী ধাপ

[MCP](/bn/guides/mcp), [MCP টিউটোরিয়াল](/bn/tutorials/custom-mcp-server), এবং [পলিসি ফরম্যাট](/bn/reference/policy-format) দেখুন।