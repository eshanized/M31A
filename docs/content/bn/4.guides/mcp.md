---
title: মডেল কনটেক্স্ট প্রোটোকল (MCP)
description: MCP সার্ভার ব্যবহার করে এক্সটার্নাল টুলস, রিসোর্স, এবং প্রম্পট M31A-র সাথে সংযোগ করুন।
---

M31A [মডেল কনটেক্স্ট প্রোটোকল](https://modelcontextprotocol.io/) ইমপ্লিমেন্ট করে যাতে এক্সটার্নাল সার্ভার एজেন্টকে টুলস, রিসোর্স, এবং প্রম্পট অবদান রাখতে পারে। ক্লায়েন্ট লাইফসাইকেল ম্যানেজমেন্ট `packages/core/src/tools/mcp-client-manager.ts`-এ থাকে।

## CLI-থেকে সার্ভার যোগ করুন

```bash
m31a mcp add myserver npx -y @example/mcp-server
m31a mcp add myserver https://example.com/mcp
m31a mcp list
m31a mcp enable myserver
m31a mcp disable myserver
m31a mcp remove myserver
```

`mcp add` একটি কমান্ড আর্গুমেন্টসহ বা একটি URL অ্যাক্সেপ্ট করে। কানেকশন stdio বা HTTP ট্রান্সপোর্ট ব্যবহার করতে পারে; কম্পলাইয়েন্স ট্রান্সপোর্ট লেয়ার বাস্তবায়নে আচরণ নরমালাইজ করে।

## সেটিংসে সার্ভার কনফিগার করুন

```json
{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"],
      "timeout": 30000
    }
  },
  "mcp": {
    "allowed": ["filesystem"],
    "excluded": []
  }
}
```

সার্ভার ডেফিনিশন এক্সটেনশন থেকেও আসতে পারে। `mcp.serverCommand` একটি ডিফল্ট লঞ্চ কমান্ড সেট করে, যখন `mcp.allowed` এবং `mcp.excluded` ফিল্টার করে যে কোন সার্ভার সক্রিয়।

## ইন-অ্যাপ ম্যানেজমেন্ট

সাবকমান্ডসহ `/mcp` ব্যবহার করুন:

- `/mcp auth` — সার্ভার প্রমাণীকরণ করুন (OAuth ফ্লো সাপোর্টেড),
- `/mcp list` (এলিয়াস `ls`, `nodesc`) — সার্ভার এবং স্ট্যাটাস দেখান,
- `/mcp desc` (`description`) — সার্ভার ডেসক্রিপশন দেখান,
- `/mcp schema` — টুল স্কিমা ইনস্পেক্ট করুন,
- `/mcp reload` — পুনরায় কানেক্ট করুন,
- `/mcp enable` / `/mcp disable` — সার্ভার টগল করুন।

MCP সার্ভার থেকে টুলস সার্ভার-নেম প্রিফিক্সসহ দেখায়। রিসোর্স `list_mcp_resources` এবং `read_mcp_resource` দিয়ে এক্সপোজ করা হয়। সার্ভার থেকে প্রম্পট `McpPromptLoader` দ্বারা স্ল্যাশ কমান্ড হিসেবে লোড হয়।

## প্রমাণীকরণ

OAuth এবং টোকেন হ্যান্ডলিং `packages/core/src/mcp/`-এ বাস্তবায়ন করা হয়েছে: `auth-provider.ts`, `oauth-provider.ts`, `oauth-token-storage.ts`, এবং `stored-token-provider.ts`। টোকেন লোকালি স্টোর হয়, ওয়ার্কস্পেস ফাইলে না।

## সিকিউরিটি কন্ট্রোল

- `--allowed-mcp-server-names` একটি একক ইনভোকেশনের জন্য সার্ভার সীমাবদ্ধ করে।
- `mcp.allowed` এবং `mcp.excluded` পারসিস্টেন্ট ফিল্টারিং দেয়।
- `admin.mcp`-এর অধীনে অ্যাডমিন সেটিংস সংগঠন পলিসি প্রয়োগ করতে পারে।
- শুধু যেসব MCP সার্ভার আপনি কন্ট্রোল করেন সেগুলোর ওপর আস্থা রাখুন; সার্ভার কোড এক্সিকিউট করতে পারে এবং মডেলকে টুল ডেফিনিশন অবদান রাখতে পারে।

## সমস্যা সমাধান

| লক্ষণ | সমাধান |
| --- | --- |
| সার্ভার লিস্টেড নেই | `mcp list`, এনাবলমেন্ট স্টেট, এবং অ্যালোওলিস্ট চেক করুন। |
| কানেকশন ফেইল | যাচাই করুন কমান্ড `PATH`-এ আছে এবং URL রিচেয়েবল। |
| টুল নাম অস্পষ্ট | `/mcp schema` বা `/tools desc` ব্যবহার করুন। |
| OAuth লুপ | `/mcp auth` পুনরায় চালান এবং পুরনো স্টোরড টোকেন ক্লিয়ার করুন। |

## পরবর্তী ধাপ

অন্যান্য এক্সটেনশন পয়েন্টের জন্য [স্কিলস](/bn/guides/skills) এবং [হুকস](/bn/guides/hooks) দেখুন।