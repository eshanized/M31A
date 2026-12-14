---
title: সেটিংস রেফারেন্স
description: কী, ডিফল্ট, এবং আচরণসহ প্রতিটি M31A সেটিংস ক্যাটগরি।
---

এই পৃষ্ঠা জেনারেটেড সেটিংস স্কিমা (`schemas/settings.schema.json`, শিরোনাম **M31A Settings**) সারাংশ করে। आधिकारিক स्कিমা `packages/cli/src/config/settingsSchema.ts` থেকে `npm run schema:settings` দিয়ে জেনারেট হয়।

## এই রেফারেন্স কীভাবে পড়বেন

সেটিংস ২৭টি টপ-লেভেল কীতে গ্রুপ করা হয়েছে। `default` হিসেবে দেখানো মান স্কিমা ডিফল্ট যখন উল্লেখ না থাকে। স্কিমায় "restart" হিসেবে চিহ্নিত কীগুলো শুধু M31A-র রিস্টার্ট করার পরই কার্যকর হয়। স্কোপ কীভাবে মার্জ হয় সেটি জানতে [কনফিগারেশন](/bn/guides/configuration) দেখুন।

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
| `hideTips` | `false` | টিপস লুকান। |
| `escapePastedAtSymbols` | `false` | পেস্ট করা `@` সিম্বল এস্কেপ করুন। |
| `showShortcutsHint` | `true` | শর্টকাট হিন্ট দেখান। |
| `compactToolOutput` | `true` | স্ট্রাকচার্ড কম্প্যাক্ট টুল আউটপুট। |
| `hideBanner` | `false` | ব্যানার লুকান। |
| `hideContextSummary` | `false` | ইনপুটের উপরে কনটেক্স্ট সারাংশ লুকান। |
| `sidebar.items` | আনসেট | ক্রমবদ্ধ সাইডবার আইটেম আইডি। |
| `sidebar.showLabels` | `true` | সাইডবার লেবেল দেখান। |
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
| `loadingPhrases` | `off` | `tips`, `witty`, `all`, বা `off`। |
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
| `provider` | আনসেট | সক্রিয় প্রোভাইডার আইডি (`nvidia-nim`, `groq`, `openrouter`, `tokenrouter`, `orcarouter`, `cloudflare-workers-ai`, বা কাস্টম)। |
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
| `blockGitExtensions` | `false` | Git-ভিত্তিক এক্সটেনশন ব্লক করুন। |
| `allowedExtensions` | `[]` | এক্সটেনশন সোর্স রেগেক্স অ্যালোওলিস্ট। |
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
| `extensionManagement` | `true` | এক্সটেনশন ম্যানেজমেন্ট। |
| `extensionConfig` | `true` | এক্সটেনশন সেটিংস রিকোয়েস্ট। |
| `extensionRegistry` | `true` | রেজিস্ট্রি এক্সপ্লোর UI। |
| `extensionRegistryURI` | `""` | কাস্টম রেজিস্ট্রি URI (ডিফল্টভাবে অফিসিয়াল M31A রেজিস্ট্রি)। |
| `extensionReloading` | `false` | হট রিলোড এক্সটেনশন। |
| `useOSC52Paste` / `useOSC52Copy` | `false` | OSC 52 ক্লিপবোর্ড। |
| `taskTracker` | `false` | টাস্ক ট্র্যাকার টুলস। |
| `modelSteering` | `false` | মডেল স্টিয়ারিং হিন্টস। |
| `directWebFetch` | `false` | LLM ওয়েব সারমারাইজেশন বাইপাস করুন। |
| `dynamicModelConfiguration` | `false` | ডাইনামিক মডেল ডেফিনিশন। |
| `stressTestProfile` | `false` | আর্লি কম্প্যাকশন বাধ্য করুন। |
| `autoMemory` | `false` | অটো-এক্সট্র্যাক্ট মেমরি এবং স্কিলস। |
| `generalistProfile` / `powerUserProfile` | `false` | কনটেক্স্ট প্রোফাইল। |
| `contextManagement` | `false` | কনটেক্স্ট ম্যানেজমেন্ট লজিক। |

## এক্সটেনশন, স্কিলস, হুকস, এবং অ্যাডমিন

| কী | ডিফল্ট | উদ্দেশ্য |
| --- | --- | --- |
| `extensions.disabled` | `[]` | ডিজেবল্ড এক্সটেনশন। |
| `skills.enabled` | `true` | এজেন্ট স্কিলস। |
| `skills.disabled` | `[]` | ডিজেবল্ড স্কিলস। |
| `hooksConfig.enabled` | `true` | হুকস সিস্টেম। |
| `hooksConfig.disabled` | `[]` | ডিজেবল্ড হুক নাম। |
| `hooksConfig.notifications` | আনসেট | হুক এক্সিকিউশন ইন্ডিকেটর। |
| `hooks.BeforeTool` এবং অন্যান্য ইভেন্ট | `[]` | প্রতি-ইভেন্ট হুক ডেফিনিশন। |
| `admin.secureModeEnabled` | `false` | YOLO এবং অলওয়েজ-অ্যালো ব্লক করুন। |
| `admin.extensions` / `admin.mcp` / `admin.skills` | আনসেট | অ্যাডমিন সীমাবদ্ধতা। |

## কনটেক্স্ট ম্যানেজমেন্ট

| কী | ডিফল্ট | উদ্দেশ্য |
| --- | --- | --- |
| `historyWindow.maxTokens` | `150000` | কম্প্রেশন থ্রেশহোল্ড। |
| `historyWindow.retainedTokens` | `40000` | সবসময় রিটেইন করা টোকেন। |
| `messageLimits.normalMaxTokens` | `2500` | প্রতি-টার্ন টোকেন বাজেট। |
| `messageLimits.retainedMaxTokens` | `12000` | প্রতি-মেসেজ ক্যাপ। |
| `messageLimits.normalizationHeadRatio` | `0.25` | ট্রানকেশন-এ হেড রেশিও। |
| `tools.distillation` / `tools.outputMasking` | `{}` | টুল কনটেক্স্ট কন্ট্রোল। |

## অন্যান্য টপ-লেভেল কী

- `mcpServers` — নামকৃত MCP সার্ভার ডেফিনিশন।
- `policyPaths` / `adminPolicyPaths` — অতিরিক্ত পলিসি সোর্স।
- `agents` — সাবএজেন্টসের জন্য `overrides` এবং `browser` সেটিংস।
- `useWriteTodos` — `write_todos` টুল এনাবল করুন।
- `$schema` — এডিটর স্কিমা URL।

## সব সেটিংস কী-এর সূচি

এই জেনারেটেড সূচিতে প্রতিটি documented leaf setting, schema type, default value এবং restart requirement দেওয়া হয়েছে। Settings schema-ই মূল source of truth।

<!-- SETTINGS-AUTOGEN:START -->
<!-- SETTINGS-AUTOGEN:END -->

## পরবর্তী ধাপ

ফাইল লোকেশন এবং মার্জ আচরণের জন্য [কনফিগারেশন](/bn/guides/configuration) দেখুন।