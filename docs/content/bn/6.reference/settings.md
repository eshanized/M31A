---
title: সেটিংস রেফারেন্স
description: কী, ডিফল্ট, এবং আচরণসহ প্রতিটি M31A সেটিংস ক্যাটগরি।
---

এই পৃষ্ঠা জেনারেটেড সেটিংস স্কিমা (`schemas/settings.schema.json`, শিরোনাম **M31A Settings**) সারাংশ করে। आधिकारিক स्कিমা `packages/cli/src/config/settingsSchema.ts` থেকে `npm run schema:settings` দিয়ে জেনারেট হয়।

## এই রেফারেন্স কীভাবে পড়বেন

সেটিংস ২৮টি টপ-লেভেল কীতে গ্রুপ করা হয়েছে। `default` হিসেবে দেখানো মান স্কিমা ডিফল্ট যখন উল্লেখ না থাকে। স্কিমায় "restart" হিসেবে চিহ্নিত কীগুলো শুধু M31A-র রিস্টার্ট করার পরই কার্যকর হয়। স্কোপ কীভাবে মার্জ হয় সেটি জানতে [কনফিগারেশন](/bn/guides/configuration) দেখুন।

## General

| কী | ডিফল্ট | উদ্দেশ্য |
| --- | --- | --- |
| `preferredEditor` | আনসেট | এডিটর আইডেন্টিফায়ার (`vscode`, `cursor`, `zed`, `vim`, এবং অন্যান্য)। |
| `openEditorInNewWindow` | `false` | VS Code-ফ্যামিলি এডিটরকে নতুন উইন্ডোতে খুলুন। |
| `vimMode` | `false` | Vim ইনপুট মোড। |
| `defaultApprovalMode` | `default` | `default`, `auto_edit`, বা `plan`। |
| `devtools` | `false` | DevTools ইনস্পেক্টর লঞ্চ করুন। |
| `enableAutoUpdate` | `true` | অটোমেটিক আপডেট। |
| `enableAutoUpdateNotification` | `true` | আপডেট নোটিফিকেশন প্রম্পট। |
| `enableNotifications` | `false` | প্রম্পট ও পুরোপুরি হওয়ার জন্য টার্মিনাল নোটিফিকেশন। |
| `notificationMethod` | `auto` | নোটিফিকেশন ডেলিভারি মেথড। |
| `checkpointing.enabled` | `false` | সেশন চেকপয়েন্টিং। |
| `plan.enabled` | `true` | প্ল্যান মোড। |
| `plan.directory` | আনসেট | প্ল্যান আর্টিফ্যাক্টের জন্য ডিরেক্টরি। |
| `plan.modelRouting` | `true` | প্ল্যান মোডে মডেল টিয়ারের মাঝপথে রুট। |
| `retryFetchErrors` | `true` | ট্রানজিয়েন্ট ফেচ ব্যর্থতা রিট্রাই করুন। |
| `maxAttempts` | `11` | সর্বোচ্চ মেন-মডেল অ্যাটেমপ্ট (১টি প্রাথমিক চেষ্টা ও সর্বোচ্চ ১০টি রিট্রাই; ১১-এ সীমাবদ্ধ)। |
| `debugKeystrokeLogging` | `false` | ডিবাগিং-এর জন্য কিস্ট্রোক লগ করুন। |
| `sessionRetention.enabled` | `true` | অটোমেটিক সেশন ক্লিনআপ। |
| `sessionRetention.maxAge` | `30d` | বয়স-ভিত্তিক রিটেনশন। |
| `sessionRetention.maxCount` | আনসেট | কাউন্ট-ভিত্তিক রিটেনশন। |
| `sessionRetention.minRetention` | `1d` | ন্যূনতম রিটেনশন ফ্লোর। |
| `topicUpdateNarration` | `true` | টপিক এবং আপডেট প্রগ্রেস ন্যারেশন। |
| `logRagSnippets` | `false` | রিট্রিভড কনটেক্স্ট স্নিপেট লগ করুন। |

## Output

| কী | ডিফল্ট | উদ্দেশ্য |
| --- | --- | --- |
| `format` | `text` | `text` বা `json`। |

## UI

নির্বাচিত কী (পুরো অবজেক্টে ৩৫টি এন্ট্রি আছে):

| কী | ডিফল্ট | উদ্দেশ্য |
| --- | --- | --- |
| `theme` | আনসেট | বিল্ট-ইন বা কাস্টম থিম নাম। |
| `autoThemeSwitching` | `true` | টার্মিনাল ব্যাকগ্রাউন্ড কালার ফলো করুন। |
| `terminalBackgroundPollingInterval` | `60` | সেকেন্ডে পোল ইন্টারভাল। |
| `customThemes` | `{}` | কাস্টম থিম ডেফিনিশন। |
| `hideWindowTitle` | `false` | উইন্ডো টাইটেল লুকান। |
| `inlineThinkingMode` | `full` | ইনলাইন থিংকিং ডিসপ্লে। |
| `dynamicWindowTitle` | `true` | উইন্ডো টাইটেলে স্ট্যাটাস আইকন। |
| `showHomeDirectoryWarning` | `true` | হোম ডিরেক্টরিতে চালালে ওয়ার্ন করুন। |
| `showCompatibilityWarnings` | `true` | টার্মিনাল কম্প্যাটিবিলিটি ওয়ার্নিং। |
| `escapePastedAtSymbols` | `false` | পেস্ট করা `@` সিম্বল এস্কেপ করুন। |
| `showShortcutsHint` | `true` | শর্টকাট হিন্ট দেখান। |
| `compactToolOutput` | `true` | স্ট্রাকচার্ড কম্প্যাক্ট টুল আউটপুট। |
| `hideBanner` | `false` | ব্যানার লুকান। |
| `hideContextSummary` | `false` | ইনপুটের উপরে কনটেক্স্ট সারাংশ লুকান। |
| `sidebar.items` | আনসেট | ক্রমবদ্ধ সাইডবার আইটেম আইডি। |
| `sidebar.showLabels` | `true` | সাইডবার লেবেল দেখান। |
| `sidebar.showProviderBadge` | `true` | সাইডবার হেডারে প্রোভাইডার ব্যাজ দেখান। |
| `sidebar.showApiKeys` | `true` | প্রোভাইডারভিত্তিক API কী তালিকা দেখান। |
| `sidebar.showSessionStatus` | `true` | কনটেক্সট সারাংশ ও টু-ডো ট্রে দেখান। |
| `sidebar.showFooter` | `true` | সাইডবার ফুটার দেখান। |
| `sidebar.hideCWD` | `false` | ওয়ার্কিং ডিরেক্টরি লুকান। |
| `sidebar.hideSandboxStatus` | `false` | স্যান্ডবক্স ইন্ডিকেটর লুকান। |
| `sidebar.hideModelInfo` | `false` | মডেল ইনফো লুকান। |
| `sidebar.hideContextPercentage` | `true` | কনটেক্স্ট পার্সেন্টেজ লুকান। |
| `hideSidebar` | `false` | সাইডবার লুকান। |
| `collapseDrawerDuringApproval` | `true` | আপ্রুবালের সময় ড্রোর কম্প্যাক্ট করুন। |
| `showMemoryUsage` | `false` | মেমরি ব্যবহার দেখান। |
| `showLineNumbers` | `true` | চ্যাটে লাইন নাম্বার। |
| `showCitations` | `false` | সাইটেশন দেখান। |
| `showModelInfoInChat` | `false` | প্রতি টার্নে মডেল নাম দেখান। |
| `showUserIdentity` | `true` | সাইন-ইন আইডেন্টিটি দেখান। |
| `useAlternateBuffer` | `true` | অল্টারনেট স্ক্রিন বাফার। |
| `renderProcess` | `true` | Ink রেন্ডার প্রসেস। |
| `terminalBuffer` | `false` | নতুন টার্মিনাল বাফার আর্কিটেকচার। |
| `useBackgroundColor` | `true` | ব্যাকগ্রাউন্ড কালার। |
| `incrementalRendering` | `true` | ফ্লিকার কমান। |
| `showSpinner` | `true` | ওয়ার্কিং স্পিনার। |
| `loadingPhrases` | `off` | `witty` বা `off`। |
| `errorVerbosity` | `low` | `low` বা `full`। |
| `customWittyPhrases` | `[]` | কাস্টম লোডিং ফ্রেজ। |
| `accessibility.screenReader` | `false` | প্লেইন-টেক্সট রেন্ডারিং। |
| `debugRainbow` | `false` | রেন্ডারিং ডিবাগিং। |

## প্রাইভেসি

| কী | ডিফল্ট | উদ্দেশ্য |
| --- | --- | --- |
| `privacy.usageStatisticsEnabled` | `true` | ব্যবহারের পরিসংখ্যান। |
| `telemetry` | আনসেট | টেলিমেট্রি কনফিগারেশন। |

## Model

| কী | ডিফল্ট | উদ্দেশ্য |
| --- | --- | --- |
| `provider` | আনসেট | সক্রিয় প্রোভাইডার আইডি (`nvidia-nim`, `groq`, `openrouter`, `tokenrouter`, `orcarouter`, `rapidrouter`, `cloudflare-workers-ai`, `freeai`, বা কাস্টম)। |
| `name` | আনসেট | সক্রিয় প্রোভাইডারের মডেল আইডি। |
| `thinkingEffort` | `default` | রিজনিং বাজেট। |
| `contextWindow` | আনসেট | টোকেন লিমিট ওভাররাইড। |
| `requestTimeoutMs` | আনসেট | রিকোয়েস্ট স্টার্ট টাইমআউট। |
| `maxSessionTurns` | `-1` | টার্ন লিমিট; `-1` অুনলিমিটেড। |
| `summarizeToolOutput` | আনসেট | প্রতি-টুল সারামারি বাজেট। |
| `compressionThreshold` | `0.5` | কম্প্রেশন ট্রিগার ফ্র্যাকশন। |
| `disableLoopDetection` | `false` | লুপ ডিটেকশন ডিজেবল করুন। |
| `skipNextSpeakerCheck` | `true` | নেক্স্ট-স্পীকার চেক স্কিপ করুন। |

`modelConfigs` mempunyai `aliases`, `customAliases`, `overrides`, `customOverrides`, `modelDefinitions`, `modelIdResolutions`, `classifierIdResolutions`, এবং `modelChains`। এগুলো মডেল মেটাডেটা, এলিয়াস, এবং উপলব্ধতা ফলব্যাক চেইন ডিফাইন করে।

## Context

| কী | ডিফল্ট | উদ্দেশ্য |
| --- | --- | --- |
| `fileName` | আনসেট | কনটেক্স্ট ফাইল নাম বা নামের অ্যারে। |
| `importFormat` | আনসেট | মেমরি ইম্পোর্ট ফরম্যাট। |
| `includeDirectoryTree` | `true` | প্রাথমিক রিকোয়েস্টে ডিরেক্টরি ট্রি অন্তর্ভুক্ত করুন। |
| `discoveryMaxDirs` | `200` | ডিসকভারি সার্চ লিমিট। |
| `memoryBoundaryMarkers` | `.git` | ডিসকভারি বাউন্ডারি। |
| `includeDirectories` | `[]` | একস্ট্রা ওয়ার্কস্পেস ডিরেক্টরি। |
| `loadMemoryFromIncludeDirectories` | `false` | রিলোডে একস্ট্রা স্ক্যান করুন। |
| `fileFiltering.respectGitIgnore` | `true` | `.gitignore` মেনে চলুন। |
| `fileFiltering.respectM31aIgnore` | `true` | `.m31aignore` মেনে চলুন। |
| `fileFiltering.enableRecursiveFileSearch` | `true` | রিকারসিভ `@` সার্চ। |
| `fileFiltering.enableFuzzySearch` | `true` | ফজি ফাইল সার্চ। |
| `fileFiltering.customIgnoreFilePaths` | `[]` | অতিরিক্ত ইগ্নোর ফাইল। |
| `fileFiltering.customExcludes` | `[]` | ফাইল ডিসকভারি ও Impact ইনডেক্সিং থেকে বাদ দেওয়া ইনলাইন গ্লোব প্যাটার্ন। |

## Tools

| কী | ডিফল্ট | উদ্দেশ্য |
| --- | --- | --- |
| `sandbox` | আনসেট | লিগ্যাসি প্রসেস স্যান্ডবক্স। |
| `sandboxAllowedPaths` | `[]` | একস্ট্রা স্যান্ডবক্স পথ। |
| `sandboxNetworkAccess` | `false` | স্যান্ডবক্স নেটওয়ার্ক অ্যাক্সেস। |
| `shell.enableInteractiveShell` | `true` | node-pty শেল। |
| `shell.backgroundCompletionBehavior` | `silent` | ব্যাকগ্রাউন্ড শেল কম্পলেশন নোটিস। |
| `shell.pager` | `cat` | শেল আউটপুট পেজার। |
| `shell.showColor` | `true` | শেল আউটপুটে কালার। |
| `shell.inactivityTimeout` | `300` | আউটপুট ছাড়া সেকেন্ডে টাইমআউটের আগে। |
| `shell.enableShellOutputEfficiency` | `true` | শেল আউটপুট অপ্টিমাইজেশন। |
| `core` | আনসেট | বিল্ট-ইন টুল অ্যালোওলিস্ট। |
| `allowed` | আনসেট | যেসব টুল কনফার্মেশন ছাড়ে। |
| `confirmationRequired` | আনসেট | যেসব টুল সবসময় প্রম্পট করে। |
| `exclude` | আনসেট | ডিসকভারি থেকে লুকানো টুল। |
| `discoveryCommand` | আনসেট | কাস্টম টুল ডিসকভারি কমান্ড। |
| `callCommand` | আনসেট | কাস্টম টুল ইনভোকেশন কমান্ড। |
| `useRipgrep` | `true` | সার্চের জন্য ripgrep ব্যবহার করুন। |
| `truncateToolOutputThreshold` | `40000` | আউটপুট ট্রানকেশন থ্রেশহোল্ড। |
| `disableLLMCorrection` | `true` | LLM এডিট করেকশন ডিজেবল করুন। |

## MCP

| কী | ডিফল্ট | উদ্দেশ্য |
| --- | --- | --- |
| `serverCommand` | আনসেট | ডিফল্ট সার্ভার লঞ্চ কমান্ড। |
| `allowed` | আনসেট | অনুমোদিত সার্ভার নাম। |
| `excluded` | আনসেট | বাদ দিয়া সার্ভার নাম। |

`mcpServers` নামকৃত সার্ভার ডেফিনিশন ধারণ করে (কমান্ড, আর্গস, URL, টাইমআউট)।

## Security

| কী | ডিফল্ট | উদ্দেশ্য |
| --- | --- | --- |
| `toolSandboxing` | `false` | প্রতি-টুল স্যান্ডবক্সিং। |
| `disableYoloMode` | `false` | YOLO মোড ব্লক করুন। |
| `disableAlwaysAllow` | `false` | "সর্বদা অনুমতি দাও" অপশন লুকান। |
| `enablePermanentToolApproval` | `false` | स्थায়ী অনুমতি দিন। |
| `autoAddToPolicyByDefault` | `false` | ডিফল্টליה পলিসি রুল যোগ করুন। |
| `folderTrust.enabled` | `true` | ওয়ার্কস্পেস ট্রাস্ট। |
| `environmentVariableRedaction.enabled` | `false` | সিক্রেট-যেন এনভায়রনমেন্ট ভেরিয়েবল রিড্যাক্ট করুন। |
| `environmentVariableRedaction.allowed` | `[]` | এই কখনো রিড্যাক্ট করবেন না। |
| `environmentVariableRedaction.blocked` | `[]` | এই সবসময় রিড্যাক্ট করুন। |
| `auth` | আনসেট | প্রমাণীকরণ টাইপ সেটিংস। |
| `enableConseca` | `false` | এক্সপেরিমেন্টাল সিকিউরিটি চেকার। |

## Web

| কী | ডিফল্ট | উদ্দেশ্য |
| --- | --- | --- |
| `renderer` | `auto` | WebFetch-এর জন্য HTML রেন্ডারিং ব্যাকএন্ড (`auto`, `http`, বা `lightpanda`)। |
| `lightpanda.executable` | `lightpanda` | `PATH`-এ থাকা এক্সিকিউটেবল নাম বা Lightpanda বাইনারির পূর্ণ পাথ। |
| `lightpanda.timeoutMs` | `20000` | ms-এ ওয়াল-ক্লক প্রসেস টাইমআউট (`1000`–`120000`)। |
| `lightpanda.maxOutputBytes` | `250000` | সর্বোচ্চ এক্সট্র্যাক্ট করা মার্কডাউন আউটপুট বাইট (`1024`–`10485760`)। |

## LSP

| কী | ডিফল্ট | উদ্দেশ্য |
| --- | --- | --- |
| `enabled` | `true` | নেটিভ Language Server Protocol (LSP) ইন্টিগ্রেশন চালু করুন। |
| `requestTimeoutMs` | `15000` | প্রতিটি LSP রিকোয়েস্টের টাইমআউট ms-এ (`1000`–`120000`)। |
| `startupTimeoutMs` | `30000` | সার্ভার স্টার্টআপ ও ইনিশিয়ালাইজেশনের টাইমআউট ms-এ (`1000`–`180000`)। |
| `maxConcurrentServers` | `4` | প্রতি সেশনে সর্বোচ্চ সক্রিয় ল্যাঙ্গুয়েজ সার্ভার প্রসেস (`1`–`16`)। |
| `usePresets` | `true` | বিল্ট-ইন লঞ্চ প্রিসেট অন্তর্ভুক্ত করুন (TypeScript, Rust, Python, Go, C/C++)। |
| `servers` | `{}` | সার্ভার আইডি অনুযায়ী কনফিগ (`command`, `args`, `extensions`, `rootMarkers`, `languageIds`, `env`, `cwd`, `initializationOptions`, `settings`, `enabled`)। |

## Advanced

| কী | ডিফল্ট | উদ্দেশ্য |
| --- | --- | --- |
| `autoConfigureMemory` | `true` | Node মেমরি লিমিট কনফিগার করুন। |
| `dnsResolutionOrder` | আনসেট | DNS অর্ডার। |
| `excludedEnvVars` | `DEBUG`, `DEBUG_MODE` | কনটেক্স্ট থেকে বাদ দেওয়া ভেরিয়েবল। |
| `ignoreLocalEnv` | `false` | প্রজেক্ট `.env` ফাইল উপেক্ষা করুন। |
| `bugCommand` | আনসেট | বাগ রিপোর্ট কমান্ড সেটিংস। |

## Experimental

নির্বাচিত কী:

| কী | ডিফল্ট | উদ্দেশ্য |
| --- | --- | --- |
| `worktrees` | `false` | Git ওয়ার্কট্রি সাপোর্ট। |
| `enableAgents` | `true` | সাবএজেন্টস। |
| `voiceMode` | `false` | ভয়েস ডিক্টেশন। |
| `useOSC52Paste` / `useOSC52Copy` | `false` | OSC 52 ক্লিপবোর্ড। |
| `taskTracker` | `false` | টাস্ক ট্র্যাকার টুলস। |
| `modelSteering` | `false` | মডেল স্টিয়ারিং হিন্টস। |
| `directWebFetch` | `false` | LLM ওয়েব সারমারাইজেশন বাইপাস করুন। |
| `dynamicModelConfiguration` | `false` | ডাইনামিক মডেল ডেফিনিশন। |
| `stressTestProfile` | `false` | আর্লি কম্প্যাকশন বাধ্য করুন। |
| `autoMemory` | `false` | অটো-এক্সট্র্যাক্ট মেমরি এবং স্কিলস। |
| `generalistProfile` / `powerUserProfile` | `false` | কনটেক্স্ট প্রোফাইল। |
| `contextManagement` | `false` | কনটেক্স্ট ম্যানেজমেন্ট লজিক। |

## স্কিলস, হুকস, এবং অ্যাডমিন

| কী | ডিফল্ট | উদ্দেশ্য |
| --- | --- | --- |
| `skills.enabled` | `true` | এজেন্ট স্কিলস। |
| `skills.disabled` | `[]` | ডিজেবল্ড স্কিলস। |
| `hooksConfig.enabled` | `true` | হুকস সিস্টেম। |
| `hooksConfig.disabled` | `[]` | ডিজেবল্ড হুক নাম। |
| `hooksConfig.notifications` | আনসেট | হুক এক্সিকিউশন ইন্ডিকেটর। |
| `hooks.BeforeTool` এবং অন্যান্য ইভেন্ট | `[]` | প্রতি-ইভেন্ট হুক ডেফিনিশন। |
| `admin.secureModeEnabled` | `false` | YOLO এবং অলওয়েজ-অ্যালো ব্লক করুন। |
| `admin.mcp` / `admin.skills` | আনসেট | অ্যাডমিন সীমাবদ্ধতা। |

## কনটেক্স্ট ম্যানেজমেন্ট

| কী | ডিফল্ট | উদ্দেশ্য |
| --- | --- | --- |
| `historyWindow.maxTokens` | `150000` | কম্প্রেশন থ্রেশহোল্ড। |
| `historyWindow.retainedTokens` | `40000` | সবসময় রিটেইন করা টোকেন। |
| `messageLimits.normalMaxTokens` | `2500` | প্রতি-টার্ন টোকেন বাজেট। |
| `messageLimits.retainedMaxTokens` | `12000` | প্রতি-মেসেজ ক্যাপ। |
| `messageLimits.normalizationHeadRatio` | `0.25` | ট্রানকেশন-এ হেড রেশিও। |
| `tools.distillation` / `tools.outputMasking` | `{}` | টুল কনটেক্স্ট কন্ট্রোল। |

## Git

| কী | ডিফল্ট | উদ্দেশ্য |
| --- | --- | --- |
| `attribution.enabled` | `true` | যোগ্য কমিটে M31A অ্যাট্রিবিউশন ফুটার এবং কো-অথর ট্রেইলার যুক্ত করে। |
| `attribution.name` | `"M31A"` | জেনারেটেড-বাই ফুটার এবং `Co-Authored-By` ট্রেইলারে ব্যবহৃত ডিসপ্লে নাম। |
| `attribution.email` | `"373349270+m31a-code[bot]@users.noreply.github.com"` | `Co-Authored-By` ট্রেইলারে ব্যবহৃত কো-অথর ইমেইল। |

```json
{
  "git": {
    "attribution": {
      "enabled": true,
      "name": "M31A",
      "email": "373349270+m31a-code[bot]@users.noreply.github.com"
    }
  }
}
```

- **এটি কী করে:** M31A-র তৈরি Git কমিটে `🤖 Generated with <name>` ফুটার এবং বৈধ ইমেইল কনফিগার করা থাকলে `Co-Authored-By: <name> <email>` ট্রেইলারের মাধ্যমে স্বচ্ছভাবে M31A-কে AI অবদানকারী হিসেবে চিহ্নিত করে।
- **কখন অ্যাট্রিবিউশন যুক্ত হয়:** শুধু যখন M31A কমিট করা পরিবর্তনগুলো লিখেছে বা গুরুত্বপূর্ণভাবে পরিবর্তন করেছে এবং ব্যবহারকারী স্পষ্টভাবে কমিট করতে বলেছেন। শুধু রিভিউ, ব্যাখ্যা, তদন্ত, অসম্পর্কিত ব্যবহারকারীর পরিবর্তন, বা ব্যবহারকারী/রিপোজিটরি পর্যায়ের অপ্ট-আউটের ক্ষেত্রে অ্যাট্রিবিউশন যুক্ত হয় না। ডুপ্লিকেট M31A ট্রেইলার যোগ করা হয় না।
- **কীভাবে বন্ধ করবেন:** ইউজার বা ট্রাস্টেড ওয়ার্কস্পেস সেটিংসে `git.attribution.enabled` এর মান `false` সেট করুন।
- **কীভাবে আইডেন্টিটি কাস্টমাইজ করবেন:** `git.attribution.name` এবং `git.attribution.email` ওভাররাইড করুন। আনসেট থাকলে ডিফল্ট ইমেইল `373349270+m31a-code[bot]@users.noreply.github.com` ব্যবহৃত হয়; ফাঁকা বা অবৈধ ইমেইল দিলে জেনারেটেড-বাই ফুটার থাকে কিন্তু `Co-Authored-By` বাদ দেওয়া হয়।
- **GitHub প্রোফাইল অ্যাট্রিবিউশন:** GitHub শুধু তখনই `Co-Authored-By` ট্রেইলারকে কোনো GitHub প্রোফাইলের সাথে যুক্ত করে যখন কনফিগার করা ইমেইলটি সেই GitHub অ্যাকাউন্টের সাথে যাচাইকৃত ও সংযুক্ত থাকে। M31A কখনো ইমেইল তৈরি করে না বা অভ্যন্তরীণ শ্যাডো চেকপয়েন্ট রিপোজিটরির ইমেইল পাবলিক পরিচয় হিসেবে পুনর্ব্যবহার করে না।
- **আপনার Git পরিচয় অপরিবর্তিত থাকে:** অ্যাট্রিবিউশন শুধু কমিট মেসেজ পরিবর্তন করে। এটি কখনো আপনার Git `user.name`, `user.email`, author/committer পরিচয়, সাইনিং কনফিগারেশন, হুক, বা শ্যাডো Git চেকপয়েন্ট পরিবর্তন করে না।

## অন্যান্য টপ-লেভেল কী

- `mcpServers` — নামকৃত MCP সার্ভার ডেফিনিশন।
- `policyPaths` / `adminPolicyPaths` — অতিরিক্ত পলিসি সোর্স।
- `agents` — সাবএজেন্টসের জন্য `overrides` এবং `browser` সেটিংস।
- `useWriteTodos` — `write_todos` টুল এনাবল করুন।
- `$schema` — এডিটর স্কিমা URL।

## সব সেটিংস কী-এর পূর্ণ সূচি

এই জেনারেটেড সূচিতে প্রতিটি documented leaf setting, schema type, default value এবং restart requirement দেওয়া হয়েছে। Settings schema-ই মূল source of truth।

<!-- SETTINGS-AUTOGEN:START -->
| সেটিংস পাথ | ধরন | ডিফল্ট | রিস্টার্ট প্রয়োজন |
| --- | --- | --- | --- |
| `provider` | `string` | `unset` | না |
| `providers` | `object` | `{}` | না |
| `policyPaths` | `array` | `[]` | না |
| `adminPolicyPaths` | `array` | `[]` | না |
| `general.preferredEditor` | `enum` | `unset` | না |
| `general.openEditorInNewWindow` | `boolean` | `false` | না |
| `general.vimMode` | `boolean` | `false` | না |
| `general.defaultApprovalMode` | `enum` | `"default"` | না |
| `general.devtools` | `boolean` | `false` | না |
| `general.enableAutoUpdate` | `boolean` | `true` | না |
| `general.enableAutoUpdateNotification` | `boolean` | `true` | না |
| `general.enableNotifications` | `boolean` | `false` | না |
| `general.notificationMethod` | `enum` | `"auto"` | না |
| `general.checkpointing.enabled` | `boolean` | `false` | না |
| `general.plan.enabled` | `boolean` | `true` | না |
| `general.plan.directory` | `string` | `unset` | না |
| `general.plan.modelRouting` | `boolean` | `true` | না |
| `general.retryFetchErrors` | `boolean` | `true` | না |
| `general.maxAttempts` | `number` | `11` | না |
| `general.debugKeystrokeLogging` | `boolean` | `false` | না |
| `general.sessionRetention.enabled` | `boolean` | `true` | না |
| `general.sessionRetention.maxAge` | `string` | `"30d"` | না |
| `general.sessionRetention.maxCount` | `number` | `unset` | না |
| `general.sessionRetention.minRetention` | `string` | `"1d"` | না |
| `general.topicUpdateNarration` | `boolean` | `true` | না |
| `general.logRagSnippets` | `boolean` | `false` | না |
| `general.externalSessions.opencode.enabled` | `boolean` | `true` | না |
| `general.externalSessions.opencode.executablePath` | `string` | `unset` | না |
| `general.externalSessions.opencode.serverUrl` | `string` | `unset` | না |
| `output.format` | `enum` | `"text"` | না |
| `ui.debugRainbow` | `boolean` | `false` | না |
| `ui.theme` | `string` | `unset` | না |
| `ui.autoThemeSwitching` | `boolean` | `true` | না |
| `ui.terminalBackgroundPollingInterval` | `number` | `60` | না |
| `ui.customThemes` | `object` | `{}` | না |
| `ui.hideWindowTitle` | `boolean` | `false` | না |
| `ui.inlineThinkingMode` | `enum` | `"full"` | না |
| `ui.showStatusInTitle` | `boolean` | `false` | না |
| `ui.dynamicWindowTitle` | `boolean` | `true` | না |
| `ui.showHomeDirectoryWarning` | `boolean` | `true` | না |
| `ui.showCompatibilityWarnings` | `boolean` | `true` | না |
| `ui.escapePastedAtSymbols` | `boolean` | `false` | না |
| `ui.showShortcutsHint` | `boolean` | `true` | না |
| `ui.compactToolOutput` | `boolean` | `true` | না |
| `ui.hideBanner` | `boolean` | `false` | না |
| `ui.hideContextSummary` | `boolean` | `false` | না |
| `ui.sidebar.items` | `array` | `unset` | না |
| `ui.sidebar.showLabels` | `boolean` | `true` | না |
| `ui.sidebar.showProviderBadge` | `boolean` | `true` | না |
| `ui.sidebar.showApiKeys` | `boolean` | `true` | না |
| `ui.sidebar.showSessionStatus` | `boolean` | `true` | না |
| `ui.sidebar.showFooter` | `boolean` | `true` | না |
| `ui.sidebar.hideCWD` | `boolean` | `false` | না |
| `ui.sidebar.hideSandboxStatus` | `boolean` | `false` | না |
| `ui.sidebar.hideModelInfo` | `boolean` | `false` | না |
| `ui.sidebar.hideContextPercentage` | `boolean` | `true` | না |
| `ui.hideSidebar` | `boolean` | `false` | না |
| `ui.collapseDrawerDuringApproval` | `boolean` | `true` | না |
| `ui.showMemoryUsage` | `boolean` | `false` | না |
| `ui.showLineNumbers` | `boolean` | `true` | না |
| `ui.showCitations` | `boolean` | `false` | না |
| `ui.showModelInfoInChat` | `boolean` | `false` | না |
| `ui.showUserIdentity` | `boolean` | `true` | না |
| `ui.useAlternateBuffer` | `boolean` | `true` | না |
| `ui.renderProcess` | `boolean` | `true` | না |
| `ui.terminalBuffer` | `boolean` | `false` | না |
| `ui.useBackgroundColor` | `boolean` | `true` | না |
| `ui.incrementalRendering` | `boolean` | `true` | না |
| `ui.showSpinner` | `boolean` | `true` | না |
| `ui.reducedMotion` | `boolean` | `false` | না |
| `ui.iconMode` | `enum` | `"nerd-font"` | না |
| `ui.loadingPhrases` | `enum` | `"off"` | না |
| `ui.errorVerbosity` | `enum` | `"low"` | না |
| `ui.customWittyPhrases` | `array` | `[]` | না |
| `ui.accessibility.enableLoadingPhrases` | `boolean` | `true` | না |
| `ui.accessibility.screenReader` | `boolean` | `false` | না |
| `privacy.usageStatisticsEnabled` | `boolean` | `true` | না |
| `model.provider` | `string` | `unset` | না |
| `model.name` | `string` | `unset` | না |
| `model.embeddingProvider` | `string` | `unset` | না |
| `model.embeddingModel` | `string` | `unset` | না |
| `model.embeddingBaseUrl` | `string` | `unset` | না |
| `model.favorites` | `array` | `[]` | না |
| `model.recent` | `array` | `[]` | না |
| `model.recentLimit` | `number` | `10` | না |
| `model.thinkingEffort` | `enum` | `"default"` | না |
| `model.contextWindow` | `number` | `unset` | না |
| `model.maxSessionTurns` | `number` | `-1` | না |
| `model.requestTimeoutMs` | `number` | `unset` | না |
| `model.summarizeToolOutput` | `object` | `unset` | না |
| `model.compressionThreshold` | `number` | `0.5` | না |
| `model.disableLoopDetection` | `boolean` | `false` | না |
| `model.skipNextSpeakerCheck` | `boolean` | `true` | না |
| `modelConfigs.aliases` | `object` | `{ "base": { "modelConfig": { "generateContentConfig": { "temperature": 0, "topP": 1 } } }, "chat-base": { "extends": "base", "modelConfig": { "generateContentConfig": { "thinkingConfig": { "includeThoughts": true, "thinkingBudget": 8192 }, "temperature": 1, "topP": 0.95, "topK": 64 } } }, "flash-base": { "extends": "base", "modelConfig": { "model": "qwen/qwen4-35b-a3b" } }, "classifier": { "extends": "base", "modelConfig": { "model": "flash-lite", "generateContentConfig": { "maxOutputTokens": 1024, "thinkingConfig": { "thinkingBudget": 512 } } } }, "prompt-completion": { "extends": "base", "modelConfig": { "model": "flash-lite", "generateContentConfig": { "temperature": 0.3, "maxOutputTokens": 16000, "thinkingConfig": { "thinkingBudget": 0 } } } }, "fast-ack-helper": { "extends": "base", "modelConfig": { "model": "flash-lite", "generateContentConfig": { "temperature": 0.2, "maxOutputTokens": 120, "thinkingConfig": { "thinkingBudget": 0 } } } }, "edit-corrector": { "extends": "base", "modelConfig": { "model": "flash-lite", "generateContentConfig": { "thinkingConfig": { "thinkingBudget": 0 } } } }, "summarizer-default": { "extends": "base", "modelConfig": { "model": "flash-lite", "generateContentConfig": { "maxOutputTokens": 2000 } } }, "summarizer-shell": { "extends": "base", "modelConfig": { "model": "flash-lite", "generateContentConfig": { "maxOutputTokens": 2000 } } }, "web-search": { "extends": "flash-base", "modelConfig": {} }, "web-fetch": { "extends": "flash-base", "modelConfig": {} }, "web-fetch-fallback": { "extends": "flash-base", "modelConfig": {} }, "loop-detection": { "extends": "flash-base", "modelConfig": {} }, "loop-detection-double-check": { "extends": "base", "modelConfig": { "model": "qwen/qwen4-35b-a3b" } }, "llm-edit-fixer": { "extends": "flash-base", "modelConfig": {} }, "next-speaker-checker": { "extends": "flash-base", "modelConfig": {} }, "context-snapshotter": { "extends": "flash-base", "modelConfig": { "generateContentConfig": { "temperature": 1, "topP": 0.95, "topK": 64 } } }, "chat-compression-default": { "modelConfig": { "model": "qwen/qwen4-35b-a3b" } }, "agent-history-provider-summarizer": { "modelConfig": { "model": "qwen/qwen4-35b-a3b" } } }` | না |
| `modelConfigs.customAliases` | `object` | `{}` | না |
| `modelConfigs.customOverrides` | `array` | `[]` | না |
| `modelConfigs.overrides` | `array` | `[]` | না |
| `modelConfigs.modelDefinitions` | `object` | `{ "auto": { "displayName": "Auto", "tier": "auto", "isPreview": false, "isVisible": true, "features": { "thinking": true, "multimodalToolUse": false } }, "pro": { "tier": "pro", "isPreview": false, "isVisible": false, "features": { "thinking": true, "multimodalToolUse": false } }, "flash": { "tier": "flash", "isPreview": false, "isVisible": false, "features": { "thinking": false, "multimodalToolUse": false } }, "flash-lite": { "tier": "flash-lite", "isPreview": false, "isVisible": false, "features": { "thinking": false, "multimodalToolUse": false } }, "qwen/qwen4-35b-a3b": { "displayName": "qwen/qwen4-35b-a3b", "tier": "pro", "family": "nemotron", "isPreview": false, "isVisible": true, "features": { "thinking": true, "multimodalToolUse": false } } }` | না |
| `modelConfigs.modelIdResolutions` | `object` | `{ "qwen/qwen4-35b-a3b": { "default": "qwen/qwen4-35b-a3b" }, "auto": { "default": "qwen/qwen4-35b-a3b" }, "pro": { "default": "qwen/qwen4-35b-a3b" }, "flash": { "default": "qwen/qwen4-35b-a3b" }, "flash-lite": { "default": "qwen/qwen4-35b-a3b" } }` | না |
| `modelConfigs.classifierIdResolutions` | `object` | `{ "flash": { "default": "qwen/qwen4-35b-a3b" }, "pro": { "default": "qwen/qwen4-35b-a3b" } }` | না |
| `modelConfigs.modelChains` | `object` | `{ "default": [ { "model": "qwen/qwen4-35b-a3b", "isLastResort": true, "actions": { "terminal": "prompt", "transient": "prompt", "not_found": "prompt", "unknown": "prompt" }, "stateTransitions": { "terminal": "terminal", "transient": "terminal", "not_found": "terminal", "unknown": "terminal" } } ], "auto-default": [ { "model": "qwen/qwen4-35b-a3b", "isLastResort": true, "maxAttempts": 3, "actions": { "terminal": "prompt", "transient": "silent", "not_found": "prompt", "unknown": "prompt" }, "stateTransitions": { "terminal": "terminal", "transient": "sticky_retry", "not_found": "terminal", "unknown": "terminal" } } ], "lite": [ { "model": "qwen/qwen4-35b-a3b", "isLastResort": true, "actions": { "terminal": "silent", "transient": "silent", "not_found": "silent", "unknown": "silent" }, "stateTransitions": { "terminal": "terminal", "transient": "terminal", "not_found": "terminal", "unknown": "terminal" } } ] }` | না |
| `agents.overrides` | `object` | `{}` | না |
| `agents.browser.sessionMode` | `enum` | `"persistent"` | না |
| `agents.browser.headless` | `boolean` | `false` | না |
| `agents.browser.profilePath` | `string` | `unset` | না |
| `agents.browser.visualModel` | `string` | `unset` | না |
| `agents.browser.allowedDomains` | `array` | `[ "github.com", "*.google.com", "localhost" ]` | না |
| `agents.browser.disableUserInput` | `boolean` | `true` | না |
| `agents.browser.maxActionsPerTask` | `number` | `100` | না |
| `agents.browser.confirmSensitiveActions` | `boolean` | `false` | না |
| `agents.browser.blockFileUploads` | `boolean` | `false` | না |
| `context.fileName` | `string | string[]` | `unset` | না |
| `context.importFormat` | `string` | `unset` | না |
| `context.includeDirectoryTree` | `boolean` | `true` | না |
| `context.discoveryMaxDirs` | `number` | `200` | না |
| `context.memoryBoundaryMarkers` | `array` | `[ ".git" ]` | না |
| `context.includeDirectories` | `array` | `[]` | না |
| `context.loadMemoryFromIncludeDirectories` | `boolean` | `false` | না |
| `context.fileFiltering.respectGitIgnore` | `boolean` | `true` | না |
| `context.fileFiltering.respectM31aIgnore` | `boolean` | `true` | না |
| `context.fileFiltering.enableFileWatcher` | `boolean` | `false` | না |
| `context.fileFiltering.enableRecursiveFileSearch` | `boolean` | `true` | না |
| `context.fileFiltering.enableFuzzySearch` | `boolean` | `true` | না |
| `context.fileFiltering.customIgnoreFilePaths` | `array` | `[]` | না |
| `context.fileFiltering.customExcludes` | `array` | `[]` | না |
| `tools.sandbox` | `unknown` | `unset` | না |
| `tools.sandboxAllowedPaths` | `array` | `[]` | না |
| `tools.sandboxNetworkAccess` | `boolean` | `false` | না |
| `tools.shell.enableInteractiveShell` | `boolean` | `true` | না |
| `tools.shell.backgroundCompletionBehavior` | `enum` | `"silent"` | না |
| `tools.shell.pager` | `string` | `"cat"` | না |
| `tools.shell.showColor` | `boolean` | `true` | না |
| `tools.shell.inactivityTimeout` | `number` | `300` | না |
| `tools.shell.enableShellOutputEfficiency` | `boolean` | `true` | না |
| `tools.core` | `array` | `unset` | না |
| `tools.allowed` | `array` | `unset` | না |
| `tools.confirmationRequired` | `array` | `unset` | না |
| `tools.exclude` | `array` | `unset` | না |
| `tools.discoveryCommand` | `string` | `unset` | না |
| `tools.callCommand` | `string` | `unset` | না |
| `tools.useRipgrep` | `boolean` | `true` | না |
| `tools.truncateToolOutputThreshold` | `number` | `40000` | না |
| `tools.disableLLMCorrection` | `boolean` | `true` | না |
| `mcp.serverCommand` | `string` | `unset` | না |
| `mcp.allowed` | `array` | `unset` | না |
| `mcp.excluded` | `array` | `unset` | না |
| `useWriteTodos` | `boolean` | `true` | না |
| `security.toolSandboxing` | `boolean` | `false` | না |
| `security.disableYoloMode` | `boolean` | `false` | না |
| `security.disableAlwaysAllow` | `boolean` | `false` | না |
| `security.enablePermanentToolApproval` | `boolean` | `false` | না |
| `security.autoAddToPolicyByDefault` | `boolean` | `false` | না |
| `security.folderTrust.enabled` | `boolean` | `true` | না |
| `security.environmentVariableRedaction.allowed` | `array` | `[]` | না |
| `security.environmentVariableRedaction.blocked` | `array` | `[]` | না |
| `security.environmentVariableRedaction.enabled` | `boolean` | `false` | না |
| `security.auth.selectedType` | `string` | `unset` | না |
| `security.auth.enforcedType` | `string` | `unset` | না |
| `security.auth.useExternal` | `boolean` | `unset` | না |
| `security.enableConseca` | `boolean` | `false` | না |
| `advanced.autoConfigureMemory` | `boolean` | `true` | না |
| `advanced.dnsResolutionOrder` | `string` | `unset` | না |
| `advanced.excludedEnvVars` | `array` | `[ "DEBUG", "DEBUG_MODE" ]` | না |
| `advanced.ignoreLocalEnv` | `boolean` | `false` | না |
| `advanced.bugCommand` | `unknown` | `unset` | না |
| `experimental.voiceMode` | `boolean` | `false` | না |
| `experimental.voice.activationMode` | `enum` | `"push-to-talk"` | না |
| `experimental.voice.backend` | `enum` | `"whisper"` | না |
| `experimental.voice.whisperModel` | `enum` | `"ggml-base.en.bin"` | না |
| `experimental.voice.stopGracePeriodMs` | `number` | `4000` | না |
| `experimental.adk.agentSessionNoninteractiveEnabled` | `boolean` | `false` | না |
| `experimental.adk.agentSessionInteractiveEnabled` | `boolean` | `false` | না |
| `experimental.adk.agentSessionSubagentEnabled` | `boolean` | `false` | না |
| `experimental.enableAgents` | `boolean` | `true` | না |
| `experimental.agentTeams` | `boolean` | `false` | না |
| `experimental.worktrees` | `boolean` | `false` | না |
| `experimental.useOSC52Paste` | `boolean` | `false` | না |
| `experimental.useOSC52Copy` | `boolean` | `false` | না |
| `experimental.taskTracker` | `boolean` | `false` | না |
| `experimental.modelSteering` | `boolean` | `false` | না |
| `experimental.directWebFetch` | `boolean` | `false` | না |
| `experimental.dynamicModelConfiguration` | `boolean` | `false` | না |
| `experimental.stressTestProfile` | `boolean` | `false` | না |
| `experimental.autoMemory` | `boolean` | `false` | না |
| `experimental.generalistProfile` | `boolean` | `false` | না |
| `experimental.powerUserProfile` | `boolean` | `false` | না |
| `experimental.contextManagement` | `boolean` | `false` | না |
| `experimental.topicUpdateNarration` | `boolean` | `false` | না |
| `skills.enabled` | `boolean` | `true` | না |
| `skills.disabled` | `array` | `[]` | না |
| `hooksConfig.enabled` | `boolean` | `true` | না |
| `hooksConfig.disabled` | `array` | `[]` | না |
| `hooksConfig.notifications` | `boolean` | `true` | না |
| `hooks.BeforeTool` | `unknown` | `[]` | না |
| `hooks.AfterTool` | `unknown` | `[]` | না |
| `hooks.BeforeAgent` | `unknown` | `[]` | না |
| `hooks.AfterAgent` | `unknown` | `[]` | না |
| `hooks.Notification` | `unknown` | `[]` | না |
| `hooks.SessionStart` | `unknown` | `[]` | না |
| `hooks.SessionEnd` | `unknown` | `[]` | না |
| `hooks.PreCompress` | `unknown` | `[]` | না |
| `hooks.BeforeModel` | `unknown` | `[]` | না |
| `hooks.AfterModel` | `unknown` | `[]` | না |
| `hooks.BeforeToolSelection` | `unknown` | `[]` | না |
| `contextManagement.historyWindow.maxTokens` | `number` | `150000` | না |
| `contextManagement.historyWindow.retainedTokens` | `number` | `40000` | না |
| `contextManagement.messageLimits.normalMaxTokens` | `number` | `2500` | না |
| `contextManagement.messageLimits.retainedMaxTokens` | `number` | `12000` | না |
| `contextManagement.messageLimits.normalizationHeadRatio` | `number` | `0.25` | না |
| `contextManagement.tools.distillation.maxOutputTokens` | `number` | `10000` | না |
| `contextManagement.tools.distillation.summarizationThresholdTokens` | `number` | `20000` | না |
| `contextManagement.tools.outputMasking.protectionThresholdTokens` | `number` | `50000` | না |
| `contextManagement.tools.outputMasking.minPrunableThresholdTokens` | `number` | `30000` | না |
| `contextManagement.tools.outputMasking.protectLatestTurn` | `boolean` | `true` | না |
| `web.renderer` | `enum` | `"auto"` | না |
| `web.summarize` | `boolean` | `false` | না |
| `web.lightpanda.executable` | `string` | `"lightpanda"` | না |
| `web.lightpanda.timeoutMs` | `number` | `20000` | না |
| `web.lightpanda.maxOutputBytes` | `number` | `250000` | না |
| `lsp.enabled` | `boolean` | `true` | না |
| `lsp.requestTimeoutMs` | `number` | `15000` | না |
| `lsp.startupTimeoutMs` | `number` | `30000` | না |
| `lsp.maxConcurrentServers` | `number` | `4` | না |
| `lsp.usePresets` | `boolean` | `true` | না |
| `lsp.servers` | `object` | `{}` | না |
| `git.attribution.enabled` | `boolean` | `true` | না |
| `git.attribution.name` | `string` | `"M31A"` | না |
| `git.attribution.email` | `string` | `"373349270+m31a-code[bot]@users.noreply.github.com"` | না |
| `admin.secureModeEnabled` | `boolean` | `false` | না |
| `admin.mcp.enabled` | `boolean` | `true` | না |
| `admin.mcp.config` | `object` | `{}` | না |
| `admin.mcp.requiredConfig` | `object` | `{}` | না |
| `admin.skills.enabled` | `boolean` | `true` | না |
<!-- SETTINGS-AUTOGEN:END -->

## পরবর্তী ধাপ

ফাইল লোকেশন এবং মার্জ আচরণের জন্য [কনফিগারেশন](/bn/guides/configuration) দেখুন।