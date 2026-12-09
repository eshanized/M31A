---
title: স্ল্যাশ কমান্ড
description: বিল্ট-ইন M31A স্ল্যাশ কমান্ড, এলিয়াস, এবং সাবকমান্ডের সম্পূর্ণ ক্যাটালগ।
---

স্ল্যাশ কমান্ড M31A প্রম্পটে একটি অগ্রবর্তী `/` দিয়ে টাইপ করা হয়। সেগুলো
`BuiltinCommandLoader` দ্বারা রেজিস্টার্ড হয় এবং `packages/cli/src/ui/commands/`-এর
অধীনে ডিফাইন করা হয়। কিছু কমান্ড এক্সপেরিমেন্টাল সেটিংস বা ফিচার ফ্ল্যাগের পিছনে
গেটেড থাকে।

## কমান্ড ক্যাটালগ

| কমান্ড | উদ্দেশ্য |
| --- | --- |
| `/about` | ভার্সন, বিল্ড ও রানটাইম তথ্য সহ ব্র্যান্ডেড কার্ড দেখান। |
| `/agents` | সাবএজেন্ট লিস্ট, এনাবল, ডিজেবল, কনফিগার, বা রিলোড করুন। |
| `/auth` | প্রমাণীকরণ এবং API ক্রেডেনশিয়াল কনফিগার করুন। |
| `/bug` | কনফিগার্ড বাগ কমান্ড ব্যবহার করে বাগ রিপোর্ট ফাইল করুন। |
| `/bug-memory` | মেমরি বা কনটেক্স্টের সাথে সমস্যা রিপোর্ট করুন। |
| `/chat` | ব্রাউজ করুন, সেভ করুন, রিজিউম করুন, ডিলিট করুন, শেয়ার করুন, এবং চেকপয়েন্ট ইনস্পেক্ট করুন। |
| `/clear` | একটি নতুন সেশন শুরু করুন (এলিয়াস: `/new`)। |
| `/commands` | উপলব্ধ কমান্ড লিস্ট ও রিলোড করুন। |
| `/compress` | কথোপকথনের ইতিহাস কম্প্যাক্ট করুন (এলিয়াস: `/summarize`, `/compact`)। |
| `/context-window` | কনটেক্স্ট উইন্ডো ব্যবহার দেখান। |
| `/copy` | শেষ রেসপন্স ক্লিপবোর্ডে কপি করুন। |
| `/directory` | ওয়ার্কস্পেস ডিরেক্টরি যোগ বা দেখান (এলিয়াস: `/dir`)। |
| `/docs` | প্রজেক্ট ডকুমেন্টেশন খুলুন। |
| `/editor` | পছন্দের এডিটর ইন্টারঅ্যাক্টিভলি বেছে নিন। |
| `/export-session` | বর্তমান সেশনকে একটি ফাইলে এক্সপোর্ট করুন। |
| `/extensions` | এক্সটেনশন ম্যানেজ করুন এবং রেজিস্ট্রি এক্সপ্লোর করুন। |
| `/help` | ইন-অ্যাপ সাহায্য দেখান। |
| `/hooks` | হুক ম্যানেজ ও ইনস্পেক্ট করুন। |
| `/impact` | নেটিভ কোড-ইন্টেলিজেন্স ও ডিপেন্ডেন্সি ইমপ্যাক্ট বিশ্লেষণ চালান (`status`, `index`, `file`, `symbol`, `diff`, `explain`)। |
| `/init` | প্রজেক্ট কনটেক্স্ট ফাইল ইনিশিয়ালাইজ করুন। |
| `/mcp` | MCP সার্ভার, টুলস, রিসোর্স, এবং প্রম্পট ম্যানেজ করুন। |
| `/memory` | মেমরি দেখান, রিলোড করুন, লিস্ট করুন, বা ইনস্পেক্ট করুন। |
| `/model` | প্রোভাইডার-ভিত্তিক মডেল ব্রাউজার খুলুন (টাইপ-টু-ফিল্টার, `*` / `Ctrl+F` ফেভারিট, `Ctrl+R` রিফ্রেশ, `Tab` পারসিস্ট), বা মডেল/প্রোভাইডার সেট করুন। |
| `/opencode` | আবিষ্কৃত OpenCode সেশন ব্রাউজ করুন এবং M31A-তে চালিয়ে যান (`list`, `refresh`, `status`, `continue`)। `/resume opencode` ও `/chat opencode` হিসেবেও পাওয়া যায়। |
| `/palette` | ফজি কমান্ড প্যালেট খুলুন। |
| `/permissions` | বর্তমান ফোল্ডারে আস্থা রাখুন। |
| `/plan` | প্ল্যান কপি বা ম্যানেজ করুন। |
| `/policies` | সক্রিয় পলিসি রুল লিস্ট করুন। |
| `/privacy` | প্রাইভেসি সেটিংস দেখান। |
| `/profile` | পারফরম্যান্স প্রোফাইল ইনস্পেক্ট করুন (শুধু ডেভেলপমেন্ট বিল্ড)। |
| `/quit` | M31A থেকে বের হন (এলিয়াস: `/exit`)। |
| `/restore` | চেকপয়েন্ট থেকে ফাইল রিস্টোর করুন। |
| `/resume` | সেভড সেশন রিজিউম করুন। |
| `/rewind` | কথোপকথনকে একটি চেকপয়েন্টে রিওয়াইন্ড করুন। |
| `/settings` | সেটিংস ডায়ালগ খুলুন। |
| `/shortcuts` | কীবোর্ড শর্টকাট দেখান। |
| `/sidebar` | স্ট্যাটাস সাইডবার টগল বা কনফিগার করুন (এলিয়াস: `/statusline`)। |
| `/skills` | এজেন্ট স্কিল লিস্ট, লিংক, এনাবল, ডিজেবল, বা রিলোড করুন। |
| `/space` | ৪-ট্যাব বিশিষ্ট Engineering Workspace ডায়ালগ খুলুন বা `.m31a/.space/` পরিচালনা করুন (`view`, `status`, `init`, `consistency`, `stale`)। |
| `/setup-github` | GitHub ইন্টিগ্রেশন কনফিগার করুন। |
| `/stats` | সেশন, মডেল ও টুল পরিসংখ্যান এবং ১৯৬ দিনের ইঞ্জিনিয়ারিং অ্যাক্টিভিটি হিটম্যাপ দেখান (এলিয়াস: `/usage`)। |
| `/stash` | স্ট্যাশড পরিবর্তন লিস্ট, সেভ, পপ, বা ক্লিয়ার করুন। |
| `/terminal-setup` | টার্মিনাল ইন্টিগ্রেশন কনফিগার করুন। |
| `/theme` | UI থিম পরিবর্তন করুন। |
| `/thinking` | রিজনিং এফর্ট সেট করুন। |
| `/tools` | টুলস লিস্ট করুন এবং টুল ডেসক্রিপশন দেখান। |
| `/tasks` | ব্যাকগ্রাউন্ড টাস্ক ম্যানেজ করুন (এলিয়াস: `/bg`, `/background`)। |
| `/vim` | Vim ইনপুট মোড টগল করুন। |
| `/voice` | ভয়েস মোড ম্যানেজ করুন (এক্সপেরিমেন্টাল)। |

## About প্যানেল

`/about` M31A ওয়ার্ডমার্ক ও ভার্সন সহ একটি ব্র্যান্ডেড কার্ড খোলে, তারপর তিনটি গ্রুপ দেখায়: **Build** (CLI ভার্সন ও git commit), **Runtime** (মডেল, sandbox ও OS), এবং **Connection** (প্রোভাইডার ও endpoint)। `ui.showUserIdentity` বন্ধ থাকলে Connection গ্রুপ লুকানো থাকে, তাই কার্ডটি বাগ রিপোর্টে নিরাপদে পেস্ট করা যায়। ACP ক্লায়েন্ট একই তথ্য প্লেইন টেক্সটে পায়। সঙ্কুচিত টার্মিনালে ওয়ার্ডমার্কের বদলে ছোট M31A মাসকট দেখা যায়।

## সাবকমান্ড

অনেক কমান্ড একটি দ্বিতীয় কীওয়ার্ড অ্যাক্সেপ্ট করে:

| কমান্ড | সাবকমান্ড |
| --- | --- |
| `/agents` | `list`, `enable`, `disable`, `config`, `reload` |
| `/chat` | `list`, `save`, `resume` (`load`), `delete`, `share`, `debug`, `checkpoints` |
| `/commands` | `list`, `reload` |
| `/directory` | `add`, `show` |
| `/extensions` | `list`, `update`, `disable`, `enable`, `install`, `link`, `uninstall`, `explore`, `reload`, `config` |
| `/hooks` | `panel` (`list`, `show`), `enable`, `disable`, `enable-all`, `disable-all` |
| `/impact` | `status`, `index [--rebuild]`, `file <path>`, `symbol <name> [file]`, `diff [--staged]`, `explain <source> <target>` (`--compact`, `--max-results <n>`, `--json` সমর্থিত) |
| `/mcp` | `auth`, `list` (`ls`), `desc` (`description`), `schema`, `reload`, `enable`, `disable` |
| `/memory` | `show`, `reload`, `list`, `inbox` |
| `/model` | `set <model> [--provider <id>] [--persist]`, `manage` |
| `/opencode` | `list`, `refresh` (`reload`), `status`, `continue <number\|session-id> [projectDirectory]` |
| `/permissions` | `trust` |
| `/plan` | `copy` |
| `/policies` | `list` |
| `/stash` | `list`, `save`, `pop`, `clear` |
| `/stats` | `session`, `model`, `tools`, `heatmap` |
| `/tools` | `list`, `desc` |
| `/skills` | `list`, `link`, `disable`, `enable`, `reload` |
| `/space` | `view`, `status`, `init [lightweight|standard|comprehensive]`, `consistency`, `stale` |
| `/thinking` | `default`, `off`, `minimal`, `low`, `medium`, `high` |
| `/voice` | `model` |

## কাস্টম কমান্ড

বিল্ট-ইনের বাইরেও, M31A তিনটি সোর্স থেকে কমান্ড লোড করে:

- **ফাইল কমান্ড** — ইউজার এবং ওয়ার্কস্পেস কমান্ড ডিরেক্টরি থেকে আবিষ্কৃত মার্কডাউন কমান্ড ডেফিনিশন (`FileCommandLoader`)।
- **স্কিল কমান্ড** — কমান্ড হিসেবে এক্সপোজ করা স্কিল (`SkillCommandLoader`)।
- **MCP প্রম্পট** — কানেক্টেড MCP সার্ভার দ্বারা বিজ্ঞাপিত প্রম্পট (`McpPromptLoader`)।

`/commands reload` দিয়ে সেগুলো রিলোড করুন।

## কমান্ড প্রসেসিং

ইনপুট `slashCommandProcessor.ts` দ্বারা পার্স করা হয়। বিল্ট-ইন কমান্ড ডেফিনিশন `altNames` (এলিয়াস), সাবকমান্ড, এবং গেটিং প্রেডিকেট ডিক্লেয়ার করে। গেটেড কমান্ড শুধু তখন দেখায় যখন তাদের ভিত্তি ফিচার সক্রিয় থাকে — উদাহরণস্বরূপ `/skills` স্কিল সাপোর্ট চায় এবং `/agents` `experimental.enableAgents` চায়।

## পরবর্তী ধাপ

- এক্সিলেরেটর কী-র জন্য [কীবাইন্ডিং](/bn/guides/keybindings) দেখুন।
- কমান্ড-স্পেসিফিক গাইডের জন্য [MCP](/bn/guides/mcp), [স্কিল](/bn/guides/skills), [হুক](/bn/guides/hooks), [Impact Analysis](/bn/guides/impact-analysis), এবং [Engineering Workspace](/bn/guides/engineering-workspace) দেখুন।
