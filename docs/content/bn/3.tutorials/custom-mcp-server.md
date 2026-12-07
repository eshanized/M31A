---
title: একটি কাস্টম MCP সার্ভার বানান
description: একটি টুলসহ একটি মিনিমাল stdio MCP সার্ভার তৈরি করুন, এটি M31A-র সাথে সংযোগ করুন, এবং TUI-তে এর স্কিমা ইনস্পেক্ট করুন।
---

একটি MCP সার্ভার M31A-তে টুলস, রিসোর্স, এবং প্রম্পট অবদান রাখতে পারে। এই টিউটোরিয়াল সবচেয়ে ছোট ব্যবহারের উপযোগী সার্ভারটি বানায়: একটি টুল যা একটি মেসেজ ইকো করে। ক্লায়েন্ট লাইফসাইকिल `packages/core/src/tools/mcp-client-manager.ts`-এ থাকে।

## পূর্বশর্ত

- Node.js ২০ বা নতুনতম এবং npm।
- M31A ইনস্টল ও প্রমাণিত।
- সার্ভার কোডের জন্য একটি থ্রোওয়ে ডিরেক্টরি।

## ১. প্রজেক্ট তৈরি করুন

```bash
mkdir -p /tmp/m31a-mcp-demo && cd /tmp/m31a-mcp-demo
npm init -y
npm install @modelcontextprotocol/sdk zod
```

`package.json`-এ `"type": "module"` সেট করুন যাতে সার্ভার টপ-লেভেল `await` ব্যবহার করতে পারে, যেমন `bundle/examples/mcp-server/example.js`-এ বান্ডেলড উদাহরণটি করে।

## ২. সার্ভার লিখুন

`server.js` তৈরি করুন:

```javascript
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const server = new McpServer({
  name: 'echo-server',
  version: '1.0.0',
});

server.registerTool(
  'echo',
  {
    description: 'কলারের কাছে একটি ছোট মেসেজ ফেরত ইকো করুন।',
    inputSchema: {
      message: z.string().describe('ইকো করার টেক্সট'),
    },
  },
  async ({ message }) => ({
    content: [{ type: 'text', text: `Echo: ${message}` }],
  }),
);

const transport = new StdioServerTransport();
await server.connect(transport);
```

গুরুত্বপূর্ণ বিবরণ:

- `inputSchema` বান্ডেলড উদাহরণে দেখানো `shape` স্টাইল ব্যবহার করে: `z.object({...}).shape`, যা উপরে ব্যবহৃত প্লেইন অবজেক্টের সমতুল্য।
- প্রোটোকল ট্রাফিক শুধু stdout-এ লিখুন; লগের জন্য stderr ব্যবহার করুন। stdout-এ একটি বিমূর্ত `console.log` JSON-RPC স্ট্রিমকে করাপ্ট করবে।
- প্রসেস਼ ততক্ষণ জীবিত থাকে যতক্ষণ না M31A ট্রান্সপোর্ট বন্ধ করে।

## ৩. সরাসরি সার্ভারকে স্মোক-টেস্ট করুন

```bash
node server.js
```

প্রসেস চুপচাপ অপেক্ষা করা উচিত। `Ctrl+C` দিয়ে বন্ধ করুন। একটি চুপ stdio সার্ভার অপেক্ষিত; কোনো ইন্টারঅ্যাক্টিভ প্রম্পট নেই।

## ৪. এটি M31A-র সাথে রেজিস্টার করুন

```bash
m31a mcp add echo-demo node /tmp/m31a-mcp-demo/server.js --scope user
m31a mcp list
```

`mcp add` একটি কমান্ড প্লাস আর্গুমেন্ট বা একটি URL অ্যাক্সেপ্ট করে। ব্যবহারিক অপশন থাকতে পারে `--transport stdio|sse|http`, `--env KEY=value`, `--header`, `--timeout`, `--description`, `--trust`, `--include-tools`, এবং `--exclude-tools`। `--scope` ডিফল্ট `project`; রিপোজিটরির মাঝপথে সার্ভার উপলব্ধ করাতে `user` ব্যবহার করুন।

আপনি সরাসরি সেটিংসও এডিট করতে পারেন:

```json
{
  "mcpServers": {
    "echo-demo": {
      "command": "node",
      "args": ["/tmp/m31a-mcp-demo/server.js"],
      "cwd": "/tmp/m31a-mcp-demo",
      "timeout": 30000
    }
  },
  "mcp": {"allowed": ["echo-demo"], "excluded": []}
}
```

## ৫. স্কিমা ভেরিফাই করুন

TUI শুরু করুন এবং টুলটি দৃশ্যমান কিনা চেক করুন:

```text
/mcp list
/mcp schema
```

`/mcp schema` প্রতিটি সার্ভারের টুলসকে বিবরণ ও প্যারামিটার স্কিমাসহ প্রিন্ট করে। আপনাকে একটি প্রয়োজনীয় `message` স্ট্রিং ফিল্ডসহ একটি `echo` টুল দেখতে পাবেন। তারপর এটি ট্রাই করুন:

```text
echo-demo echo টুলটি "hello from M31A" মেসেজ দিয়ে ব্যবহার করুন।
```

MCP টুলস সার্ভার প্রিফিক্সসহ নামকরণ করা হয়, তাই টুলটি আন্তরিকভাবে `mcp_echo-demo_echo` হিসেবে দেখাবে। প্রিফিক্সটি হলো পলিসি রুল কীভাবে একটি নির্দিষ্ট সার্ভার টার্গেট করে।

## ৬. কনফার্মেশন হ্যান্ডেল করুন

ডিফল্টভাবে, একটি MCP টুল কল কনফার্মেশনের প্রয়োজন হতে পারে। আপনার তিনটি অপশন আছে:

- ইন্টারঅ্যাক্টিভলি আপ্রুভ করুন, এবং অপশনালি অলওয়েজ-অ্যালো বেছে নিন।
- সার্ভারকে `--trust` দিয়ে রেজিস্টার করুন (অথবা `mcpServers.echo-demo.trust` সেট করুন)।
- সার্ভারকে `mcp.allowed` দিয়ে স্থায়ীভাবে অনুমতি দিন।

সেই সার্ভারর উপর আস্থা করবেন না যা আপনি লিখেনি বা অডিট করেননি: এটি যেকোনো টুল ডেফিনিশন অবদান রাখতে পারে এবং আপনার প্রিভিলেজের সাথে কোড এক্সিকিউট করতে পারে। [MCP সিকিউরিটি কন্ট্রোল](/bn/guides/mcp) দেখুন।

## ৭. হেডলেস ভেরিফিকেশন

```bash
m31a -p "Call the echo tool with message CI-check and report the exact text" \
  --allowed-mcp-server-names echo-demo -o json
```

`--allowed-mcp-server-names` সীমাবদ্ধ করে যে কোনো সার্ভার একটি ইনভোকেশনের জন্য লোড হবে। হেডলেস মোডে, একটি টুল কল যেটি কনফার্মেশনের প্রয়োজন হতো, প্রম্পট করার বদলে ডিনি হয়ে যায়, তাই স্ক্রিপ্টেড ব্যবহারের জন্য সার্ভারকে অ্যালোওলিস্টেড বা ট্রাস্টেড রাখুন।

## ৮. সমস্যা সমাধান

| লক্ষণ | সমাধান |
| --- | --- |
| সার্ভার লিস্টেড নেই | `m31a mcp list` চালান; `mcp.excluded` এবং এনাবলমেন্ট চেক করুন। |
| কানেকশন ফেইল | নিশ্চিত করুন `node` `PATH`-এ আছে এবং `args`-এ পথটি সঠিক। |
| টুল নাম অস্পষ্ট | `/mcp schema` বা `/tools desc` ব্যবহার করুন। |
| প্রোটোকল পার্স এরর | সার্ভার থেকে stdout লগিং সরান। |
| হেডলেস ডেনায়াল | সার্ভারকে ট্রাস্ট করুন বা `mcp.allowed`-এ যোগ করুন। |

## পরবর্তী ধাপ

- রিসোর্স, প্রম্পট, OAuth, এবং অ্যাডমিন কন্ট্রোলের জন্য [MCP](/bn/guides/mcp) পড়ুন।
- [এক্সটেনশন মডেল](/bn/concepts/extension-model) পড়ুন সার্ভারগুলো এক্সটেনশনের ভিতর কীভাবে শিপ হয় তা দেখতে।
- [কাস্টম এক্সটেনশন](/bn/tutorials/custom-extension) এর সাথে pokrač করুন।