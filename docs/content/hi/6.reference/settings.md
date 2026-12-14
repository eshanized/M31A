---
title: सेटिंग्स रेफरेंस
description: कुंजियों, डिफॉल्ट्स, और व्यवहार के साथ हर M31A सेटिंग्स श्रेणी।
---

यह पेज जनरेटेड सेटिंग्स स्कीमा (`schemas/settings.schema.json`, शीर्षक **M31A Settings**) का सारांश देता है। आधिकारिक स्कीमा `packages/cli/src/config/settingsSchema.ts` से `npm run schema:settings` के साथ जनरेट होती है।

## यह रेफरेंस कैसे पढ़ें

सेटिंग्स 27 टॉप-लेवल कुंजियों में समूहित हैं। `default` के रूप में दिखाया गया मान स्कीमा डिफॉल्ट है जब इसे छोड़ा जाता है। स्कीमा में "restart" के रूप में चिह्नित कुंजियां केवल M31A को रीस्टार्ट करने के बाद प्रभावी होती हैं। स्कोप कैसे मर्ज होते हैं, इसके लिए [कॉन्फिगरेशन](/hi/guides/configuration) देखें।

## General

| कुंजी | डिफॉल्ट | उद्देश्य |
| --- | --- | --- |
| `preferredEditor` | अनसेट | एडिटर पहचानकर्ता (`vscode`, `cursor`, `zed`, `vim`, और अन्य)। |
| `openEditorInNewWindow` | `false` | VS Code-फैमिली एडिटर्स को नई विंडो में खोलें। |
| `vimMode` | `false` | Vim इनपुट मोड। |
| `defaultApprovalMode` | `default` | `default`, `auto_edit`, या `plan`। |
| `devtools` | `false` | DevTools इंस्पेक्टर लॉन्च करें। |
| `enableAutoUpdate` | `true` | ऑटोमैटिक अपडेट्स। |
| `enableAutoUpdateNotification` | `true` | अपडेट नोटिफिकेशन प्रॉम्प्ट्स। |
| `enableNotifications` | `false` | प्रॉम्प्ट्स और पूर्ण होने के लिए टर्मिनल नोटिफिकेशन्स। |
| `notificationMethod` | `auto` | नोटिफिकेशन डिलीवरी मेथड। |
| `checkpointing.enabled` | `false` | सेशन चेकपॉइंटिंग। |
| `plan.enabled` | `true` | प्लान मोड। |
| `plan.directory` | अनसेट | प्लान आर्टिफैक्ट्स के लिए डायरेक्टरी। |
| `plan.modelRouting` | `true` | प्लान मोड में मॉडल टियर्स के बीच रूट। |
| `retryFetchErrors` | `true` | ट्रांजिएंट फेच विफलताओं को रीट्राई करें। |
| `maxAttempts` | `11` | अधिकतम मेन-मॉडल प्रयास (1 प्रारंभिक प्रयास और अधिकतम 10 retries; 11 तक सीमित)। |
| `debugKeystrokeLogging` | `false` | डीबगिंग के लिए कीस्ट्रोक्स लॉग करें। |
| `sessionRetention.enabled` | `true` | ऑटोमैटिक सेशन क्लीनअप। |
| `sessionRetention.maxAge` | `30d` | एज-आधारित रिटेंशन। |
| `sessionRetention.maxCount` | अनसेट | काउंट-आधारित रिटेंशन। |
| `sessionRetention.minRetention` | `1d` | न्यूनतम रिटेंशन फ्लोर। |
| `topicUpdateNarration` | `true` | टॉपिक और अपडेट प्रोग्रेस नैरेशन। |
| `logRagSnippets` | `false` | रिट्रीव्ड कॉन्टेक्स्ट स्निपेट्स लॉग करें। |

## Output

| कुंजी | डिफॉल्ट | उद्देश्य |
| --- | --- | --- |
| `format` | `text` | `text` या `json`। |

## UI

चुनी गई कुंजियां (पूर्ण ऑब्जेक्ट में 35 एंट्रीज़ हैं):

| कुंजी | डिफॉल्ट | उद्देश्य |
| --- | --- | --- |
| `theme` | अनसेट | बिल्ट-इन या कस्टम थीम नाम। |
| `autoThemeSwitching` | `true` | टर्मिनल बैकग्राउंड कलर फॉलो करें। |
| `terminalBackgroundPollingInterval` | `60` | सेकंड्स में पोल अंतराल। |
| `customThemes` | `{}` | कस्टम थीम परिभाषाएं। |
| `hideWindowTitle` | `false` | विंडो टाइटल छुपाएं। |
| `inlineThinkingMode` | `full` | इंलाइन थिंकिंग डिस्प्ले। |
| `dynamicWindowTitle` | `true` | विंडो टाइटल में स्टेटस आइकन्स। |
| `showHomeDirectoryWarning` | `true` | होम डायरेक्टरी में चलने पर चेतावनी दें। |
| `showCompatibilityWarnings` | `true` | टर्मिनल कम्पैटिबिलिटी चेतावनी। |
| `hideTips` | `false` | टिप्स छुपाएं। |
| `escapePastedAtSymbols` | `false` | पेस्टेड `@` सिंबल्स एस्केप करें। |
| `showShortcutsHint` | `true` | शॉर्टकट हिंट दिखाएं। |
| `compactToolOutput` | `true` | संरचित कॉम्पैक्ट टूल आउटपुट। |
| `hideBanner` | `false` | बैनर छुपाएं। |
| `hideContextSummary` | `false` | इनपुट के ऊपर कॉन्टेक्स्ट सारांश छुपाएं। |
| `sidebar.items` | अनसेट | क्रमबद्ध साइडबार आइटम IDs। |
| `sidebar.showLabels` | `true` | साइडबार लेबल दिखाएं। |
| `sidebar.hideCWD` | `false` | वर्किंग डायरेक्टरी छुपाएं। |
| `sidebar.hideSandboxStatus` | `false` | सैंडबॉक्स इंडिकेटर छुपाएं। |
| `sidebar.hideModelInfo` | `false` | मॉडल इन्फो छुपाएं। |
| `sidebar.hideContextPercentage` | `true` | कॉन्टेक्स्ट प्रतिशत छुपाएं। |
| `hideSidebar` | `false` | साइडबार छुपाएं। |
| `collapseDrawerDuringApproval` | `true` | अप्रूवल के दौरान ड्रॉअर कॉलेप्स करें। |
| `showMemoryUsage` | `false` | मेमोरी उपयोग दिखाएं। |
| `showLineNumbers` | `true` | चैट में लाइन नंबर्स। |
| `showCitations` | `false` | साइटेशन्स दिखाएं। |
| `showModelInfoInChat` | `false` | प्रति टर्न मॉडल नाम दिखाएं। |
| `showUserIdentity` | `true` | साइन-इन पहचान दिखाएं। |
| `useAlternateBuffer` | `true` | अल्टरनेट स्क्रीन बफर। |
| `renderProcess` | `true` | Ink रेंडर प्रोसेस। |
| `terminalBuffer` | `false` | नया टर्मिनल बफर आर्किटेक्चर। |
| `useBackgroundColor` | `true` | बैकग्राउंड कलर्स। |
| `incrementalRendering` | `true` | फ्लिकर कम करें। |
| `showSpinner` | `true` | वर्किंग स्पिनर। |
| `loadingPhrases` | `off` | `tips`, `witty`, `all`, या `off`। |
| `errorVerbosity` | `low` | `low` या `full`। |
| `customWittyPhrases` | `[]` | कस्टम लोडिंग फ्रेज़। |
| `accessibility.screenReader` | `false` | प्लेन-टेक्स्ट रेंडरिंग। |
| `debugRainbow` | `false` | रेंडरिंग डिबगिंग। |

## प्राइवेसी

| कुंजी | डिफॉल्ट | उद्देश्य |
| --- | --- | --- |
| `privacy.usageStatisticsEnabled` | `true` | उपयोग आंकड़े। |
| `telemetry` | अनसेट | टेलीमेट्री कॉन्फिगरेशन। |

## Model

| कुंजी | डिफॉल्ट | उद्देश्य |
| --- | --- | --- |
| `provider` | अनसेट | सक्रिय प्रोवाइडर ID (`nvidia-nim`, `groq`, `openrouter`, `tokenrouter`, `orcarouter`, `cloudflare-workers-ai`, या कस्टम)। |
| `name` | अनसेट | सक्रिय प्रोवाइडर का मॉडल ID। |
| `thinkingEffort` | `default` | रीजनिंग बजट। |
| `contextWindow` | अनसेट | टोकन लिमिट ओवरराइड। |
| `requestTimeoutMs` | अनसेट | रिक्वेस्ट स्टार्ट टाइमआउट। |
| `maxSessionTurns` | `-1` | टर्न लिमिट; `-1` अनलिमिटेड है। |
| `summarizeToolOutput` | अनसेट | प्रति-टूल समराइज़ेशन बजट्स। |
| `compressionThreshold` | `0.5` | कम्प्रेशन ट्रिगर फ्रैक्शन। |
| `disableLoopDetection` | `false` | लूप डिटेक्शन अक्षम करें। |
| `skipNextSpeakerCheck` | `true` | नेक्स्ट-स्पीकर चेक छोड़ें। |

`modelConfigs` में `aliases`, `customAliases`, `overrides`, `customOverrides`, `modelDefinitions`, `modelIdResolutions`, `classifierIdResolutions`, और `modelChains` होते हैं। ये मॉडल मेटाडेटा, एलायस, और उपलब्धता फॉलबैक चेन्स को परिभाषित करते हैं।

## Context

| कुंजी | डिफॉल्ट | उद्देश्य |
| --- | --- | --- |
| `fileName` | अनसेट | कॉन्टेक्स्ट फाइल नाम या नामों की सरणी। |
| `importFormat` | अनसेट | मेमोरी इम्पोर्ट फॉर्मेट। |
| `includeDirectoryTree` | `true` | प्रारंभिक रिक्वेस्ट में डायरेक्टरी ट्री शामिल करें। |
| `discoveryMaxDirs` | `200` | डिस्कवरी सर्च लिमिट। |
| `memoryBoundaryMarkers` | `.git` | डिस्कवरी बाउंड्रीज़। |
| `includeDirectories` | `[]` | एक्स्ट्रा वर्कस्पेस डायरेक्टरीज़। |
| `loadMemoryFromIncludeDirectories` | `false` | रीलोड पर एक्स्ट्रा स्कैन करें। |
| `fileFiltering.respectGitIgnore` | `true` | `.gitignore` का सम्मान करें। |
| `fileFiltering.respectM31aIgnore` | `true` | `.m31aignore` का सम्मान करें। |
| `fileFiltering.enableRecursiveFileSearch` | `true` | रिकर्सिव `@` सर्च। |
| `fileFiltering.enableFuzzySearch` | `true` | फजी फाइल सर्च। |
| `fileFiltering.customIgnoreFilePaths` | `[]` | अतिरिक्त इग्नोर फाइलें। |
| `fileFiltering.customExcludes` | `[]` | फाइल डिस्कवरी और Impact इंडेक्सिंग से बाहर किए जाने वाले इनलाइन ग्लोब पैटर्न। |

## Tools

| कुंजी | डिफॉल्ट | उद्देश्य |
| --- | --- | --- |
| `sandbox` | अनसेट | लेगेसी प्रोसेस सैंडबॉक्स। |
| `sandboxAllowedPaths` | `[]` | एक्स्ट्रा सैंडबॉक्स पथ। |
| `sandboxNetworkAccess` | `false` | सैंडबॉक्स नेटवर्क एक्सेस। |
| `shell.enableInteractiveShell` | `true` | node-pty शेल। |
| `shell.backgroundCompletionBehavior` | `silent` | बैकग्राउंड शेल कम्पलीशन नोटिस। |
| `shell.pager` | `cat` | शेल आउटपुट पेजर। |
| `shell.showColor` | `true` | शेल आउटपुट में कलर। |
| `shell.inactivityTimeout` | `300` | आउटपुट के बिना सेकंड्स टाइमआउट से पहले। |
| `shell.enableShellOutputEfficiency` | `true` | शेल आउटपुट ऑप्टिमाइज़ेशन। |
| `core` | अनसेट | बिल्ट-इन टूल अलाउलिस्ट। |
| `allowed` | अनसेट | वे टूल्स जो कन्फर्मेशन छोड़ते हैं। |
| `confirmationRequired` | अनसेट | वे टूल्स जो हमेशा प्रॉम्प्ट करते हैं। |
| `exclude` | अनसेट | डिस्कवरी से छुपे टूल्स। |
| `discoveryCommand` | अनसेट | कस्टम टूल डिस्कवरी कमांड। |
| `callCommand` | अनसेट | कस्टम टूल इनवोकेशन कमांड। |
| `useRipgrep` | `true` | सर्च के लिए ripgrep उपयोग करें। |
| `truncateToolOutputThreshold` | `40000` | आउटपुट ट्रंकेशन थ्रेशोल्ड। |
| `disableLLMCorrection` | `true` | LLM एडिट करेक्शन अक्षम करें। |

## MCP

| कुंजी | डिफॉल्ट | उद्देश्य |
| --- | --- | --- |
| `serverCommand` | अनसेट | डिफॉल्ट सर्वर लॉन्च कमांड। |
| `allowed` | अनसेट | अनुमत सर्वर नाम। |
| `excluded` | अनसेट | बाहर किए गए सर्वर नाम। |

`mcpServers` नामित सर्वर परिभाषाएं रखता है (कमांड, आर्ग्स, URL, टाइमआउट)।

## Security

| कुंजी | डिफॉल्ट | उद्देश्य |
| --- | --- | --- |
| `toolSandboxing` | `false` | प्रति-टूल सैंडबॉक्सिंग। |
| `disableYoloMode` | `false` | YOLO मोड ब्लॉक करें। |
| `disableAlwaysAllow` | `false` | "हमेशा अनुमति दें" विकल्प छुपाएं। |
| `enablePermanentToolApproval` | `false` | स्थायी अप्रूवल्स अनुमति दें। |
| `autoAddToPolicyByDefault` | `false` | डिफॉल्ट रूप से पॉलिसी नियम जोड़ें। |
| `blockGitExtensions` | `false` | Git-आधारित एक्सटेंशन ब्लॉक करें। |
| `allowedExtensions` | `[]` | एक्सटेंशन सोर्स रेगेक्स अलाउलिस्ट। |
| `folderTrust.enabled` | `true` | वर्कस्पेस ट्रस्ट। |
| `environmentVariableRedaction.enabled` | `false` | सीक्रेट-जैसे एनवायरनमेंट वेरिएबल्स रिडैक्ट करें। |
| `environmentVariableRedaction.allowed` | `[]` | इन्हें कभी रिडैक्ट न करें। |
| `environmentVariableRedaction.blocked` | `[]` | इन्हें हमेशा रिडैक्ट करें। |
| `auth` | अनसेट | प्रमाणीकरण प्रकार सेटिंग्स। |
| `enableConseca` | `false` | एक्सपेरिमेंटल सिक्योरिटी चेकर। |

## Web

| कुंजी | डिफॉल्ट | उद्देश्य |
| --- | --- | --- |
| `renderer` | `auto` | WebFetch के लिए HTML रेंडरिंग बैकएंड (`auto`, `http`, या `lightpanda`)। |
| `lightpanda.executable` | `lightpanda` | `PATH` पर एक्ज़ीक्यूटेबल नाम या Lightpanda बाइनरी का पूर्ण पथ। |
| `lightpanda.timeoutMs` | `20000` | ms में वॉल-क्लॉक प्रोसेस टाइमआउट (`1000`–`120000`)। |
| `lightpanda.maxOutputBytes` | `250000` | अधिकतम निकाले गए मार्कडाउन आउटपुट बाइट्स (`1024`–`10485760`)। |

## LSP

| कुंजी | डिफॉल्ट | उद्देश्य |
| --- | --- | --- |
| `enabled` | `true` | नेटिव Language Server Protocol (LSP) इंटीग्रेशन सक्षम करें। |
| `requestTimeoutMs` | `15000` | व्यक्तिगत LSP अनुरोधों के लिए टाइमआउट ms में (`1000`–`120000`)। |
| `startupTimeoutMs` | `30000` | सर्वर स्टार्टअप और इनिशियलाइज़ेशन टाइमआउट ms में (`1000`–`180000`)। |
| `maxConcurrentServers` | `4` | प्रति सेशन अधिकतम सक्रिय लैंग्वेज सर्वर प्रोसेस (`1`–`16`)। |
| `usePresets` | `true` | बिल्ट-इन लॉन्च प्रीसेट शामिल करें (TypeScript, Rust, Python, Go, C/C++)। |
| `servers` | `{}` | सर्वर ID द्वारा कुंजीबद्ध कॉन्फ़िग (`command`, `args`, `extensions`, `rootMarkers`, `languageIds`, `env`, `cwd`, `initializationOptions`, `settings`, `enabled`)। |

## Advanced

| कुंजी | डिफॉल्ट | उद्देश्य |
| --- | --- | --- |
| `autoConfigureMemory` | `true` | Node मेमोरी लिमिट्स कॉन्फिगर करें। |
| `dnsResolutionOrder` | अनसेट | DNS क्रम। |
| `excludedEnvVars` | `DEBUG`, `DEBUG_MODE` | कॉन्टेक्स्ट से बाहर किए गए वेरिएबल्स। |
| `ignoreLocalEnv` | `false` | प्रोजेक्ट `.env` फाइलें नज़रअंदाज करें। |
| `bugCommand` | अनसेट | बग रिपोर्ट कमांड सेटिंग्स। |

## Experimental

चुनी गई कुंजियां:

| कुंजी | डिफॉल्ट | उद्देश्य |
| --- | --- | --- |
| `worktrees` | `false` | Git वर्कट्री सपोर्ट। |
| `enableAgents` | `true` | सबएजेंट्स। |
| `voiceMode` | `false` | वॉइस डिक्टेशन। |
| `extensionManagement` | `true` | एक्सटेंशन मैनेजमेंट। |
| `extensionConfig` | `true` | एक्सटेंशन सेटिंग्स रिक्वेस्ट्स। |
| `extensionRegistry` | `true` | रजिस्ट्री एक्सप्लोर UI। |
| `extensionRegistryURI` | `""` | कस्टम रजिस्ट्री URI (डिफ़ॉल्ट रूप से आधिकारिक M31A रजिस्ट्री)। |
| `extensionReloading` | `false` | हॉट रीलोड एक्सटेंशन। |
| `useOSC52Paste` / `useOSC52Copy` | `false` | OSC 52 क्लिपबोर्ड। |
| `taskTracker` | `false` | टास्क ट्रैकर टूल्स। |
| `modelSteering` | `false` | मॉडल स्टीयरिंग हिंट्स। |
| `directWebFetch` | `false` | LLM वेब समराइज़ेशन बायपास करें। |
| `dynamicModelConfiguration` | `false` | डायनामिक मॉडल डेफिनिशन। |
| `stressTestProfile` | `false` | अर्ली कम्पैक्शन बाध्य करें। |
| `autoMemory` | `false` | ऑटो-एक्सट्रैक्ट मेमोरी और स्किल्स। |
| `generalistProfile` / `powerUserProfile` | `false` | कॉन्टेक्स्ट प्रोफाइल्स। |
| `contextManagement` | `false` | कॉन्टेक्स्ट मैनेजमेंट लॉजिक। |

## एक्सटेंशन, स्किल्स, हुक्स, और एडमिन

| कुंजी | डिफॉल्ट | उद्देश्य |
| --- | --- | --- |
| `extensions.disabled` | `[]` | अक्षम एक्सटेंशन। |
| `skills.enabled` | `true` | एजेंट स्किल्स। |
| `skills.disabled` | `[]` | अक्षम स्किल्स। |
| `hooksConfig.enabled` | `true` | हुक्स सिस्टम। |
| `hooksConfig.disabled` | `[]` | अक्षम हुक नाम। |
| `hooksConfig.notifications` | अनसेट | हुक एक्जीक्यूशन इंडिकेटर्स। |
| `hooks.BeforeTool` और अन्य इवेंट्स | `[]` | प्रति-इवेंट हुक परिभाषाएं। |
| `admin.secureModeEnabled` | `false` | YOLO और ऑलवेज-अलाउ ब्लॉक करें। |
| `admin.extensions` / `admin.mcp` / `admin.skills` | अनसेट | एडमिन प्रतिबंध। |

## कॉन्टेक्स्ट मैनेजमेंट

| कुंजी | डिफॉल्ट | उद्देश्य |
| --- | --- | --- |
| `historyWindow.maxTokens` | `150000` | कम्प्रेशन थ्रेशोल्ड। |
| `historyWindow.retainedTokens` | `40000` | हमेशा रिटेन किए जाने वाले टोकन। |
| `messageLimits.normalMaxTokens` | `2500` | प्रति-टर्न टोकन बजट। |
| `messageLimits.retainedMaxTokens` | `12000` | प्रति-मैसेज कैप। |
| `messageLimits.normalizationHeadRatio` | `0.25` | ट्रंकेशन पर हेड अनुपात। |
| `tools.distillation` / `tools.outputMasking` | `{}` | टूल कॉन्टेक्स्ट कंट्रोल्स। |

## अन्य टॉप-लेवल कुंजियां

- `mcpServers` — नामित MCP सर्वर परिभाषाएं।
- `policyPaths` / `adminPolicyPaths` — अतिरिक्त पॉलिसी स्रोत।
- `agents` — सबएजेंट्स के लिए `overrides` और `browser` सेटिंग्स।
- `useWriteTodos` — `write_todos` टूल सक्षम करें।
- `$schema` — एडिटर स्कीमा URL।

## सभी setting keys की सूची

यह generated सूची हर documented leaf setting, उसका schema type, default value और restart requirement दिखाती है। Settings schema ही source of truth है।

<!-- SETTINGS-AUTOGEN:START -->
<!-- SETTINGS-AUTOGEN:END -->

## अगले चरण

फाइल स्थानों और मर्ज व्यवहार के लिए [कॉन्फिगरेशन](/hi/guides/configuration) देखें।