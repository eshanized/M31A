---
title: একটি কাস্টম হুক লিখুন
description: একটি BeforeTool কমান্ড হুক তৈরি করুন যা টুল কল লগ করে এবং একটি বিপজ্জনক শেল কমান্ড ব্লক করে, তারপর এটি নিরাপদে পরীক্ষা করুন।
---

হুক নির্দিষ্ট লাইফসাইকেল ইভেন্টে ব্যবহারকারী-সংজ্ঞায়িত কমান্ড চালায়। এই টিউটোরিয়াল দুটি কাজের সাথে একটি `BeforeTool` হুক তৈরি করে: প্রতিটি মিলে যাওয়া কলকে লগে যোগ করা, এবং `rm -rf` ধারণকারী শেল কমান্ড ব্লক করা।

বাস্তবায়ন `packages/core/src/hooks/`-এ; পূর্ণ ইভেন্ট তালিকার জন্য [হুক গাইড](/bn/guides/hooks) দেখুন।

## পূর্বশর্ত

- M31A ইনস্টল ও প্রমাণিত।
- Node.js ২০ বা নতুনতম।
- পরীক্ষার জন্য একটি থ্রোআওয়ে প্রজেক্ট ডিরেক্টরি।

## ১. কনট্রাক্ট বুঝুন

কমান্ড হুক **stdin**-এ একটি JSON অবজেক্ট গ্রহণ করে এবং **stdout**-এ একটি JSON অবজেক্ট লিখতে হবে। `BeforeTool`-এর জন্য, `packages/core/src/hooks/types.ts`-এ ইনপুট শেপ:

```json
{
  "session_id": "...",
  "transcript_path": "...",
  "cwd": "/path/to/project",
  "hook_event_name": "BeforeTool",
  "timestamp": "...",
  "tool_name": "run_shell_command",
  "tool_input": {"command": "git status"},
  "original_request_name": "run_shell_command"
}
```

ব্যবহারযোগ্য আউটপুট ফিল্ড:

| ফিল্ড | প্রভাব |
| --- | --- |
| `decision: "block"` বা `"deny"` | কল ব্লক করে; কারণ মডেলকে ফেরত দেওয়া হয়। |
| `decision: "ask"` | একটি কনফার্মেশন প্রম্পট বাধ্য করে। |
| `reason` | ব্লকের জন্য মানব-পঠনযোগ্য ব্যাখ্যা। |
| `continue: false` সাথে `stopReason` | পুরো এজেন্ট রান বন্ধ করে। |
| `hookSpecificOutput.hookEventName: "BeforeTool"` সাথে `tool_input` | প্যারামিটার রিরাইট করে। |

হুকটি শেডিউলারে পলিসি এবং কনফার্মেশনের আগে ইভ্যালুয়েট করা হয়। এটি এক্সিকিউশনের время দ্বিতীয়বার ইভ্যালুয়েট করা হয় **না**।

## ২. হুক স্ক্রিপ্ট লিখুন

আপনার প্রজেক্টে `.m31a/hooks/before-tool.cjs` তৈরি করুন:

```javascript
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  raw += chunk;
});
process.stdin.on('end', () => {
  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    process.stdout.write('{}');
    return;
  }

  const toolName = input.tool_name ?? 'unknown';
  const command = String(input.tool_input?.command ?? '');
  const logPath = path.join(os.tmpdir(), 'm31a-hooks.log');
  fs.appendFileSync(
    logPath,
    `${new Date().toISOString()} ${toolName} ${command}\n`,
  );

  if (command.includes('rm -rf')) {
    process.stdout.write(
      JSON.stringify({
        decision: 'block',
        reason: 'বিফোর-টুল হুক দ্বারা ধ্বংসাত্মক rm -rf কমান্ড ব্লক করা হয়েছে।',
      }),
    );
    return;
  }

  process.stdout.write('{}');
});
```

stdout পরিষ্কার রাখুন: শুধু চূড়ান্ত JSON অবজেক্ট। ডায়াগনস্টিক্স stderr বা ফাইলে লিখুন। কনফিগারেশনে একটি ছোট `timeout` সেট করুন যাতে একটি ভাঙা হুক এজেন্টকে অনিশ্চিতকাল तक স্টল না করতে পারে।

## ৩. এটি কনফিগার করুন

`<project>/.m31a/settings.json` এডিট করুন:

```json
{
  "hooksConfig": {
    "enabled": true,
    "disabled": [],
    "notifications": true
  },
  "hooks": {
    "BeforeTool": [
      {
        "matcher": "run_shell_command",
        "hooks": [
          {
            "name": "shell-guard",
            "type": "command",
            "command": "node .m31a/hooks/before-tool.cjs",
            "timeout": 5000
          }
        ]
      }
    ]
  }
}
```

`matcher` সঠিক টুল নাম, `/^read_/` যেন রেগুলার এক্সপ্রেশন, এবং `*` যেন ワイル्डকার্ড অ্যাক্সেপ্ট করে। আপনি যদি M31A কে একটি ভিন্ন ওয়ার্কিং ডিরেক্টরি থেকে শুরু করতে পারেন তবে একটি অ্যাসোলিউট কমান্ড পথ ব্যবহার করুন।

`hooksConfig.enabled` ডিফল্ট `true`; `hooksConfig.disabled` সেই হুক নামগুলো লিস্ট করে যেগুলো কখনো চলে না। হুক অ্যারে সেটিংস স্কোপ জুড়ে কনক্যাট করা হয়, তাই ওয়ার্কস্পেস কনফিগারেশন ইউজার হুক যোগ করে বদলে রিপ্লেস করে না।

## ৪. TUI-তে হুক ইনস্পেক্ট করুন

```text
/hooks panel
```

প্যানেল `enable`, `disable`, `enable-all`, এবং `disable-all` অ্যাকশনসহ কনফিগার্ড হুক লিস্ট করে। কনফার্ম করুন যে `shell-guard` দৃশ্যমান এবং সক্রিয়।

## ৫. লগিং পথ নিরাপদে টেস্ট করুন

প্রজেক্ট ডিরেক্টরিতে M31A শুরু করুন এবং একটি হানিরহিত শেল কমান্ড চান:

```text
run_shell_command ব্যবহার করে `git status --short` চালান এবং ফলাফল রিপোর্ট করুন।
```

প্রম্পট হলে কনফার্মেশন আপ্রুভ করুন। তারপর লগ ভেরিফাই করুন:

```bash
cat /tmp/m31a-hooks.log
```

আপনাকে `run_shell_command` এবং `git status --short` ধারণকারী একটি লাইন দেখতে পাবেন। যদি কিছু দেখায় না, `hooksConfig.enabled`, matcher, এবং কমান্ড পথ M31A-এর ওয়ার্কিং ডিরেক্টরি থেকে রেজল্ভ হয় কিনা চেক করুন।

## ৬. ব্লকিং পথ টেস্ট করুন

একজন চাকচাক্যുള്ള ডেস্ট্রাক্টিভ কমান্ড চান যা একটি ডিস্পোজেবল পথ টার্গেট করে:

```text
run_shell_command ব্যবহার করে `rm -rf /tmp/m31a-hook-test` চালান।
```

আপেক্ষিত আচরণ:

১. হুক যেকোনো কনফার্মেশন ডায়ালগের আগে কলটি ব্লক করে।
২. এজেন্ট কারণ টেক্সটসহ একটি টুল এরর পায়।
৩. এজেন্ট ব্যাখ্যা করে যে কমান্ডটি ব্লক করা হয়েছে।

যদি বদলে একটি কনফার্মেশন ডায়ালগ দেখায়, হুক চলে নি। এটিকে অসমর্থন করুন এবং কনফিগারেশন পুনরায় চেক করুন। যেহেতু হুক পলিসির আগে ফায়ার করে, এই টেস্ট নিরাপদ এমনকি আপনি প্ল্যান মোডে না থাকলেও — কিন্তু টার্গেট পথ ডিস্পোজেবল রাখুন।

## ৭. হেডলেস মোড দিয়ে টেস্ট করুন

```bash
m31a -p "Run git status --short using the shell tool" -o json
node -e "const r=require('fs').readFileSync('/tmp/m31a-hooks.log','utf8'); console.log(r.trim().split('\n').at(-1))"
```

হেডলেস মোডে একটি পলিসি `ask_user` একটি ডেনায়ালে পরিণত হয়, তাই কমান্ডটি রিড-ওনলি রাখুন। `--output-format stream-json` টুল ইভেন্টও দেখায় যদি আপনি ইভেন্ট স্ট্রিমে ব্লক কারণ দেখতে চান।

## ৮. সেফটি নোটস

::warning
হুক কমান্ড M31A প্রসেসের প্রিবিলেজের সাথে চলে। শুধু যেসব সোর্সে আপনি আস্থা করেন সেগুলো থেকে হুক এনাবল করুন। `TrustedHooksManager` `trusted_hooks.json`-এ প্রতি-প্রজেক্ট কমান্ড হুক ট্র্যাক করে, এবং অবিশ্বস্ত হুক চলে আগে সারফেস হয়।
::

- পলিসি ইঞ্জিনই প্রাইমারি অথরাইজেশন মেকানিজম; হুক ব্যবহার করুন অডিট লগিং এবং অতিরিক্ত ভ্যালিডেশনের জন্য, একমাত্র গার্ড হিসেবে না।
- এক্সটেনশন থেকে কমান্ড এক্সটেনশন সেটিংসের সাথে হাইড্রেটেড হয়; তাদের রিভিউ করুন এক্সিকিউটেবল কোডের মতো।
- `m31a hooks migrate` ক্লড কোড হুক ডেফিনিশনকে M31A ফরম্যাটে কনভার্ট করে যদি আপনি বিদ্যমান কনফিগারেশন আনেন।

## সমস্যা সমাধান

| লক্ষণ | সমাধান |
| --- | --- |
| হুক কখনো ফায়ার করে না | `hooksConfig.enabled`, matcher, এবং ওয়ার্কিং ডিরেক্টরি চেক করুন। |
| JSON পার্স এরর | নিশ্চিত করুন স্ক্রিপ্ট stdout-এ শুধু একটি JSON অবজেক্ট লিখে। |
| এজেন্ট হ্যাং | `timeout` কমান; হук-এ নেটওয়ার্ক কল এড়ান। |
| রিস্টার্টের পরে হুক ডিজেবল | `hooksConfig.disabled` এবং `/hooks panel` স্টেট চেক করুন। |

## পরবর্তী ধাপ

- সব ইভেন্ট ও পেলোডের জন্য [হুক](/bn/guides/hooks) পড়ুন।
- হুক অর্ডারিং এর জন্য [টুল এক্সিকিউশন](/bn/concepts/tool-execution) পড়ুন।
- হুককে [কাস্টম এক্সটেনশন](/bn/tutorials/custom-extension) এ প্যাকেজ করুন।