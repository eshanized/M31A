---
title: আর্কিটেকচার
description: M31A ওয়ার্কস্পেস প্যাকেজ, রানটাইম ফ্লো, বিল্ড পাইপলাইন, এবং অন-ডিস্ক লেয়াউট।
---

M31A npm ওয়ার্কস্পেস ব্যবহার করে একটি TypeScript মনোরিপো। এটি JavaScript-এ বিল্ড হয়, একটি সিঙ্গল CLI এন্ট্রি পয়েন্টে বান্ডল হয়, এবং একটি সিঙ্গল-এক্সিকিউটেবল অ্যাপ্লিকেশন (SEA) হিসেবেও প্যাকেজ করা যায়।

## ওয়ার্কস্পেস প্যাকেজ

| প্যাকেজ | ডিরেক্টরি | দায়িত্ব |
| --- | --- | --- |
| `@m31a/cli` | `packages/cli` | Ink/React টার্মিনাল UI, yargs CLI, স্ল্যাশ কমান্ড, ACP, হাব, শিডিউল, কানেক্টর। |
| `@m31a/core` | `packages/core` | এজেন্ট লুপ, NIM ক্লায়েন্ট, প্রম্পট কনস্ট্রাকশন, টুলস, পলিসি, হুক, স্কিল, সার্ভিস, স্যান্ডবক্স হেল্পার। |
| `@m31a/genai` | `packages/genai` | NVIDIA NIM-এ ব্রিজ করা স্ট্রাকচারাল রিকোয়েস্ট এবং রেসপন্স টাইপ। |
| `@m31a/devtools` | `packages/devtools` | ইন্টিগ্রেটেড ডেভেলপার টুলস ইনস্পেক্টর। |
| `@m31a/test-utils` | `packages/test-utils` | শেয়ারড টেস্ট ইউটিলিটি এবং হারনেস। |

ESLint ওয়ার্কস্পেসের মাঝপথে প্যাকেজ ইম্পোর্টের বদলে রিলেটিভ পাথ ব্যবহারকে এনফোর্স করে।

## রানটাইম ফ্লো

১. **এন্ট্রি পয়েন্ট** — `packages/cli/src/m31a.tsx` (`dist/index.js`-এ বিল্ড; `bundle/m31a.js` হিসেবে পাবলিশ)।
২. **আর্গুমেন্ট পার্সিং** — `config/config.ts`-এ `parseArguments()` সাবকমান্ড রেজিস্টার করে এবং ফ্ল্যাগ কম্বিনেশন ভ্যালিডেট করে।
৩. **কনফিগারেশন** — সেটিংস ইউজার, ওয়ার্কস্পেস, সিস্টেম, এবং অ্যাডমিন স্কোপ থেকে লোড হয়; ট্রাস্ট এবং পলিসি স্টেট রেজলভ হয়।
৪. **রানটাইম কনস্ট্রাকশন** — `@m31a/core`-এ `Config` মডেল, টুল, হুক, MCP ক্লায়েন্ট, স্কিল, এবং সার্ভিসকে জোড়া দেয়।
৫. **এজেন্ট লুপ** — ওয়ার্কস্পেস কনটেক্স্ট (`M31A.md`, ইনক্লুড ডিরেক্টরি)সহ প্রম্পট কনস্ট্রাক্ট হয়, OpenAI-সামঞ্জস্যপূর্ণ NVIDIA NIM এন্ডপয়েন্টে পাঠানো হয়, এবং Ink UI বা হেডলেস আউটপুটে স্ট্রিমড ফেরত আসে।
৬. **টুল এক্সিকিউশন** — টুল কল এক্সিকিউশনের আগে পলিসি এবং আপ্রুবাল চেক, হুক, এবং অপশনাল স্যান্ডবক্সিং থেকে গুজরে।
৭. **পারসিস্টেন্স** — সেশন রেকর্ড, চেকপয়েন্ট, এবং একটি SQLite সেশন সার্চ ইনডেক্স লোকালি লেখা হয়।

## মূল সাবসিস্টেম

- **প্রোভাইডার রেজিস্ট্রি ও মডেল ক্যাটালগ** — `packages/core/src/providers/registry.ts` এবং `packages/core/src/providers/catalogue/` বিল্ট-ইন (`nvidia-nim`, `groq`, `openrouter`, `tokenrouter`, `orcarouter`, `rapidrouter`, `cloudflare-workers-ai`, `freeai`) ও কাস্টম প্রোভাইডার (`openai-chat`, `openai-responses`, এবং `anthropic` ওয়্যার প্রোটোকলসহ), স্ট্যান্ডার্ডাইজড মেটাডেটা/কম্প্যাটিবিলিটি হেল্পার ও ক্যাটালগ ক্যাশিং পরিচালনা করে।
- **টুল সিস্টেম** — `packages/core/src/tools/`; [বিল্ট-ইন টুলস](/bn/guides/tools) দেখুন।
- **পলিসি ইঞ্জিন** — `packages/core/src/policy/`; [আপ্রুবাল মোড](/bn/guides/approval-modes) দেখুন।
- **কনটেক্স্ট কম্প্রেশন** — `packages/core/src/context/`; [সেশন এবং কনটেক্সট](/bn/guides/sessions-and-context) দেখুন।
- **MCP** — `packages/core/src/tools/mcp-client-manager.ts` এবং `packages/core/src/mcp/`।
- **হুক** — `packages/core/src/hooks/`।
- **স্কিল** — `packages/core/src/skills/`।
- **ACP** — `packages/cli/src/acp/`।
- **টাস্ক এক্সিকিউশন লাইফসাইকেল ও শেল পলিসি** — `packages/core/src/services/taskExecutionController.ts`, `packages/core/src/services/taskShellPolicy.ts`, এবং `packages/core/src/prompts/user-request.ts` প্রামাণিক ইউজার রিকোয়েস্ট প্রোভেন্যান্স, ভ্যালিডেটেড টাস্ক ফেজ, `authorizedWriteScope`, ক্যাপাবিলিটি-ভিত্তিক শেল/ভেরিফিকেশন পলিসি এবং সিম্যান্টিক স্টল ডিটেকশন প্রয়োগ করে।
- **ফাইলসিস্টেম সার্ভিস ক্যাপাবিলিটি** — `packages/core/src/services/fileSystemService.ts` ব্যাকএন্ড ক্যাপাবিলিটি ফ্ল্যাগ, স্ট্যান্ডার্ডাইজড `ENOTSUP` এরর এবং স্ট্রিমিং BOM-অ্যাওয়ার রেঞ্জ রিড প্রদান করে।
- **প্রজেক্ট প্রোফাইল** — `packages/core/src/project-profile/` সীমিত, রিড-ওনলি স্ট্যাক ডিটেকশন এবং স্কিল ম্যাচিং করে।
- **ইমপ্যাক্ট অ্যানালাইসিস** — `packages/core/src/impact/`; [Impact Analysis](/bn/guides/impact-analysis) দেখুন।
- **নেটিভ LSP** — `packages/core/src/lsp/`; [Native LSP](/bn/guides/lsp) দেখুন।
- **ওয়েব রেন্ডারিং** — `packages/core/src/web/rendering/` এবং `packages/core/src/web/lightpanda/` (ঐচ্ছিক Lightpanda JS রেন্ডারিং)।
- **সেফটি চেকার** — `packages/core/src/safety/` (`allowed-path`, `plan-mode-command-guard`, এবং এক্সপেরিমেন্টাল `conseca`)।
- **রাউটিং, অ্যাভেইলেবিলিটি ও ফলব্যাক** — `packages/core/src/routing/`, `packages/core/src/availability/`, এবং `packages/core/src/fallback/`।
- **এক্সটার্নাল সেশন কনটিনিউয়েশন** — `packages/core/src/external/`; [External session continuation](/bn/guides/external-session-continuation) দেখুন।
- **ভয়েস ট্রান্সক্রিপশন** — `packages/core/src/voice/`; [Voice mode](/bn/guides/voice-mode) দেখুন।
- **রিমোট গেটওয়ে, হাব, শিডিউল ও কানেক্টর** — `packages/cli/src/remote/`, `packages/cli/src/hub/`, `packages/cli/src/schedules/`, এবং `packages/cli/src/connectors/`।
- **স্যান্ডবক্স** — `packages/cli/src/utils/sandbox.ts` এবং macOS প্রোফাইল ফাইল।

## বিল্ড এবং বান্ডেল পাইপলাইন

| কমান্ড | প্রভাব |
| --- | --- |
| `npm run build` | `scripts/build.js` দিয়ে সব ওয়ার্কস্পেস কম্পাইল করুন। |
| `npm run bundle` | বিল্ড ইনফো জেনারেট করুন, esbuild দিয়ে বান্ডল করুন, অ্যাসেট কপি করুন। |
| `npm run build:all` | প্যাকেজ এবং স্যান্ডবক্স ইমেজ বিল্ড করুন। |
| `npm run build:binary` | `scripts/build_binary.js` দিয়ে SEA বাইনারি বিল্ড করুন। |
| `npm run generate` | Git কমিট ইনফো জেনারেট করুন। |
| `npm run clean` | জেনারেটেড আর্টিফ্যাক্ট সরান। |
| `npm run preflight` | ক্লিন, ইনস্টল, ফরম্যাট, বিল্ড, লিন্ট, টাইপচেক, টেস্ট। |

`esbuild.config.js` `bundle/m31a.js` প্রোডিউস করে। `scripts/copy_bundle_assets.js` বান্ডেলড অ্যাসেট কপি করে; রুট `docs/` ডিরেক্টরি থাকলে তা `bundle/docs/` এবং `packages/core/dist/docs/`-এ কপি হয়।

## অন-ডিস্ক লেয়াউট

| পথ | উদ্দেশ্য |
| --- | --- |
| `~/.m31a/settings.json` | ইউজার সেটিংস। |
| `~/.m31a/keybindings.json` | ইউজার কীবাইন্ডিং ওভাররাইড। |
| `<project>/.m31a/` | ওয়ার্কস্পেস সেটিংস, কমান্ড, স্কিলস, কাস্টম স্যান্ডবক্স ফাইল। |
| `M31A.md` | ওয়ার্কস্পেস কনটেক্সট ইনস্ট্রাকশন। |
| `bundle/` | বান্ডেলড CLI এবং উদাহরণ অ্যাসেট। |
| `schemas/settings.schema.json` | জেনারেটেড সেটিংস JSON স্কিমা। |

## ডিজাইন প্রিন্সিপল

- **টার্মিনাল ফার্স্ট।** UI Ink দিয়ে রেন্ডার করা React; প্রতিটি ক্যাপাবিলিটি মাউস ছাড়াও অ্যাক্সেসযোগ্য।
- **ওন কোর, সেভেরাল ফ্রন্ট এন্ড।** ইন্টারঅ্যাক্টিভ TUI, হেডলেস মোড, এবং ACP সব `@m31a/core` রানটাইম চালায়।
- **স্পষ্ট অথরাইজেশন।** মডেল আউটপুট কখনো সরাসরি এক্সিকিউট হয় না; এটি টুল কল প্রপোজ করে যা কনফার্মেশন, পলিসি, হুক, এবং স্যান্ডবক্স বাউন্ডরি পাস করে।
- **স্কোপড এক্সটেনসিবিলিটি।** MCP, স্কিল, হুক, এবং কমান্ড এজেন্ট লুপ ফোর্ক করার বদলে সংকীर्ण ইন্টারফেসের মাধ্যমে আটैচ হয়।
- **লোকাল-ফার্স্ট স্টেট।** সেটিংস, সেশন রেকর্ড, এবং ক্রেডেনশিয়াল ডিফল্টলি ইউজারের কনফিগারেশন ডিরেক্টরির অধীনে থাকে।

## এক্সটেনসিবিলিটি সিম

| সিম | কনট্রাক্ট | গাইড |
| --- | --- | --- |
| টুলস | `@m31a/core`-এ টাইপড ডিক্লেরেশন | [টুল রেফারেন্স](/bn/reference/tools) |
| MCP | টুলস, রিসোর্স, প্রম্পট এক্সপোজকারী এক্সটার্নাল সার্ভার | [MCP](/bn/guides/mcp) |
| স্কিলস | ফ্রন্ট ম্যাটারসহ `SKILL.md` | [স্কিল](/bn/guides/skills) |
| হুক | লাইফসাইকেল ইভেন্টে JSON-ইন/JSON-আউট কমান্ড | [হুক](/bn/guides/hooks) |
| ACP | stdio-তে JSON-RPC | [ACP](/bn/guides/acp) |

## রিলিজ আর্টিফ্যাক্ট

রিলিজ ওয়ার্কফ্লো npm প্যাকেজ, সোর্স এবং বান্ডেল টারবল, ক্রস-প্ল্যাটফর্ম SEA বাইনারি, এবং একটি স্যান্ডবক্স কনটেইনার ইমেজ পাবলিশ করে। [ইনস্টলেশন](/bn/getting-started/installation) এবং [রিলিজ](/bn/reference/releases) দেখুন।

## পরবর্তী ধাপ

ডেভেলপমেন্ট ওয়ার্কফ্লোর জন্য [অবদান](/bn/contributing/development) দেখুন।