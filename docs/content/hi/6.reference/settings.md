---
title: सेटिंग्स रेफरेंस
description: कुंजियों, डिफॉल्ट्स, और व्यवहार के साथ हर M31A सेटिंग्स श्रेणी।
---

यह पेज जनरेटेड सेटिंग्स स्कीमा (`schemas/settings.schema.json`, शीर्षक **M31A Settings**) का सारांश देता है। आधिकारिक स्कीमा `packages/cli/src/config/settingsSchema.ts` से `npm run schema:settings` के साथ जनरेट होती है।

## यह रेफरेंस कैसे पढ़ें

सेटिंग्स 28 टॉप-लेवल कुंजियों में समूहित हैं। `default` के रूप में दिखाया गया मान स्कीमा डिफॉल्ट है जब इसे छोड़ा जाता है। स्कीमा में "restart" के रूप में चिह्नित कुंजियां केवल M31A को रीस्टार्ट करने के बाद प्रभावी होती हैं। स्कोप कैसे मर्ज होते हैं, इसके लिए [कॉन्फिगरेशन](/hi/guides/configuration) देखें।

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
| `escapePastedAtSymbols` | `false` | पेस्टेड `@` सिंबल्स एस्केप करें। |
| `showShortcutsHint` | `true` | शॉर्टकट हिंट दिखाएं। |
| `compactToolOutput` | `true` | संरचित कॉम्पैक्ट टूल आउटपुट। |
| `hideBanner` | `false` | बैनर छुपाएं। |
| `hideContextSummary` | `false` | इनपुट के ऊपर कॉन्टेक्स्ट सारांश छुपाएं। |
| `sidebar.items` | अनसेट | क्रमबद्ध साइडबार आइटम IDs। |
| `sidebar.showLabels` | `true` | साइडबार लेबल दिखाएं। |
| `sidebar.showProviderBadge` | `true` | साइडबार हेडर में प्रोवाइडर बैज दिखाएं। |
| `sidebar.showApiKeys` | `true` | प्रति-प्रोवाइडर API कुंजी सूची दिखाएं। |
| `sidebar.showSessionStatus` | `true` | संदर्भ सारांश और टू-डू ट्रे दिखाएं। |
| `sidebar.showFooter` | `true` | साइडबार फुटर दिखाएं। |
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
| `loadingPhrases` | `off` | `witty` या `off`। |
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
| `provider` | अनसेट | सक्रिय प्रोवाइडर ID (`nvidia-nim`, `groq`, `openrouter`, `tokenrouter`, `orcarouter`, `rapidrouter`, `cloudflare-workers-ai`, `freeai`, या कस्टम)। |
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
| `useOSC52Paste` / `useOSC52Copy` | `false` | OSC 52 क्लिपबोर्ड। |
| `taskTracker` | `false` | टास्क ट्रैकर टूल्स। |
| `modelSteering` | `false` | मॉडल स्टीयरिंग हिंट्स। |
| `directWebFetch` | `false` | LLM वेब समराइज़ेशन बायपास करें। |
| `dynamicModelConfiguration` | `false` | डायनामिक मॉडल डेफिनिशन। |
| `stressTestProfile` | `false` | अर्ली कम्पैक्शन बाध्य करें। |
| `autoMemory` | `false` | ऑटो-एक्सट्रैक्ट मेमोरी और स्किल्स। |
| `generalistProfile` / `powerUserProfile` | `false` | कॉन्टेक्स्ट प्रोफाइल्स। |
| `contextManagement` | `false` | कॉन्टेक्स्ट मैनेजमेंट लॉजिक। |

## स्किल्स, हुक्स, और एडमिन

| कुंजी | डिफॉल्ट | उद्देश्य |
| --- | --- | --- |
| `skills.enabled` | `true` | एजेंट स्किल्स। |
| `skills.disabled` | `[]` | अक्षम स्किल्स। |
| `hooksConfig.enabled` | `true` | हुक्स सिस्टम। |
| `hooksConfig.disabled` | `[]` | अक्षम हुक नाम। |
| `hooksConfig.notifications` | अनसेट | हुक एक्जीक्यूशन इंडिकेटर्स। |
| `hooks.BeforeTool` और अन्य इवेंट्स | `[]` | प्रति-इवेंट हुक परिभाषाएं। |
| `admin.secureModeEnabled` | `false` | YOLO और ऑलवेज-अलाउ ब्लॉक करें। |
| `admin.mcp` / `admin.skills` | अनसेट | एडमिन प्रतिबंध। |

## कॉन्टेक्स्ट मैनेजमेंट

| कुंजी | डिफॉल्ट | उद्देश्य |
| --- | --- | --- |
| `historyWindow.maxTokens` | `150000` | कम्प्रेशन थ्रेशोल्ड। |
| `historyWindow.retainedTokens` | `40000` | हमेशा रिटेन किए जाने वाले टोकन। |
| `messageLimits.normalMaxTokens` | `2500` | प्रति-टर्न टोकन बजट। |
| `messageLimits.retainedMaxTokens` | `12000` | प्रति-मैसेज कैप। |
| `messageLimits.normalizationHeadRatio` | `0.25` | ट्रंकेशन पर हेड अनुपात। |
| `tools.distillation` / `tools.outputMasking` | `{}` | टूल कॉन्टेक्स्ट कंट्रोल्स। |

## Git

| कुंजी | डिफॉल्ट | उद्देश्य |
| --- | --- | --- |
| `attribution.enabled` | `true` | योग्य कमिट्स पर M31A एट्रिब्यूशन फुटर और को-ऑथर ट्रेलर जोड़ता है। |
| `attribution.name` | `"M31A"` | जनरेटेड-बाय फुटर और `Co-Authored-By` ट्रेलर में उपयोग किया जाने वाला डिस्प्ले नाम। |
| `attribution.email` | `"373349270+m31a-code[bot]@users.noreply.github.com"` | `Co-Authored-By` ट्रेलर में उपयोग किया जाने वाला को-ऑथर ईमेल। |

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

- **यह क्या करता है:** M31A द्वारा बनाए गए Git कमिट्स में `🤖 Generated with <name>` फुटर और वैध ईमेल कॉन्फ़िगर होने पर `Co-Authored-By: <name> <email>` ट्रेलर जोड़कर पारदर्शी रूप से M31A की पहचान AI योगदानकर्ता के रूप में करता है।
- **एट्रिब्यूशन कब जोड़ा जाता है:** केवल तब जब M31A ने कमिट किए जाने वाले बदलाव लिखे हों या उन्हें महत्वपूर्ण रूप से संशोधित किया हो और उपयोगकर्ता ने स्पष्ट रूप से कमिट का अनुरोध किया हो। केवल रिव्यू, व्याख्या, जांच, असंबद्ध उपयोगकर्ता बदलाव, या उपयोगकर्ता/रिपॉज़िटरी स्तर के ऑप्ट-आउट पर एट्रिब्यूशन नहीं जोड़ा जाता। डुप्लीकेट M31A ट्रेलर नहीं जोड़े जाते।
- **इसे कैसे बंद करें:** यूज़र या ट्रस्टेड वर्कस्पेस सेटिंग्स में `git.attribution.enabled` को `false` सेट करें।
- **आइडेंटिटी कैसे कस्टमाइज़ करें:** `git.attribution.name` और `git.attribution.email` को ओवरराइड करें। अनसेट होने पर डिफ़ॉल्ट `373349270+m31a-code[bot]@users.noreply.github.com` उपयोग होता है; खाली या अमान्य मान देने पर जनरेटेड-बाय फुटर रहता है और `Co-Authored-By` छोड़ दिया जाता है।
- **GitHub प्रोफाइल एट्रिब्यूशन:** GitHub केवल तभी `Co-Authored-By` ट्रेलर को किसी GitHub प्रोफाइल से जोड़ता है जब कॉन्फ़िगर किया गया ईमेल उस GitHub खाते से सत्यापित और संबद्ध हो। M31A कभी कोई ईमेल गढ़ता नहीं है और न ही अपने आंतरिक शैडो चेकपॉइंट रिपॉज़िटरी ईमेल का सार्वजनिक पहचान के रूप में पुनः उपयोग करता है।
- **आपकी Git पहचान अपरिवर्तित रहती है:** एट्रिब्यूशन केवल कमिट मैसेज को अपडेट करता है। यह कभी आपकी Git `user.name`, `user.email`, author/committer पहचान, साइनिंग कॉन्फ़िगरेशन, हुक्स, या आंतरिक शैडो Git चेकपॉइंट्स को नहीं बदलता।

## अन्य टॉप-लेवल कुंजियां

- `mcpServers` — नामित MCP सर्वर परिभाषाएं।
- `policyPaths` / `adminPolicyPaths` — अतिरिक्त पॉलिसी स्रोत।
- `agents` — सबएजेंट्स के लिए `overrides` और `browser` सेटिंग्स।
- `useWriteTodos` — `write_todos` टूल सक्षम करें।
- `$schema` — एडिटर स्कीमा URL।

## सभी setting keys की पूरी सूची

यह generated सूची हर documented leaf setting, उसका schema type, default value और restart requirement दिखाती है। Settings schema ही source of truth।

<!-- SETTINGS-AUTOGEN:START -->
| Setting path | प्रकार | डिफ़ॉल्ट | रिस्टार्ट आवश्यक |
| --- | --- | --- | --- |
| `provider` | `string` | `unset` | नहीं |
| `providers` | `object` | `{}` | नहीं |
| `policyPaths` | `array` | `[]` | नहीं |
| `adminPolicyPaths` | `array` | `[]` | नहीं |
| `general.preferredEditor` | `enum` | `unset` | नहीं |
| `general.openEditorInNewWindow` | `boolean` | `false` | नहीं |
| `general.vimMode` | `boolean` | `false` | नहीं |
| `general.defaultApprovalMode` | `enum` | `"default"` | नहीं |
| `general.devtools` | `boolean` | `false` | नहीं |
| `general.enableAutoUpdate` | `boolean` | `true` | नहीं |
| `general.enableAutoUpdateNotification` | `boolean` | `true` | नहीं |
| `general.enableNotifications` | `boolean` | `false` | नहीं |
| `general.notificationMethod` | `enum` | `"auto"` | नहीं |
| `general.checkpointing.enabled` | `boolean` | `false` | नहीं |
| `general.plan.enabled` | `boolean` | `true` | नहीं |
| `general.plan.directory` | `string` | `unset` | नहीं |
| `general.plan.modelRouting` | `boolean` | `true` | नहीं |
| `general.retryFetchErrors` | `boolean` | `true` | नहीं |
| `general.maxAttempts` | `number` | `11` | नहीं |
| `general.debugKeystrokeLogging` | `boolean` | `false` | नहीं |
| `general.sessionRetention.enabled` | `boolean` | `true` | नहीं |
| `general.sessionRetention.maxAge` | `string` | `"30d"` | नहीं |
| `general.sessionRetention.maxCount` | `number` | `unset` | नहीं |
| `general.sessionRetention.minRetention` | `string` | `"1d"` | नहीं |
| `general.topicUpdateNarration` | `boolean` | `true` | नहीं |
| `general.logRagSnippets` | `boolean` | `false` | नहीं |
| `general.externalSessions.opencode.enabled` | `boolean` | `true` | नहीं |
| `general.externalSessions.opencode.executablePath` | `string` | `unset` | नहीं |
| `general.externalSessions.opencode.serverUrl` | `string` | `unset` | नहीं |
| `output.format` | `enum` | `"text"` | नहीं |
| `ui.debugRainbow` | `boolean` | `false` | नहीं |
| `ui.theme` | `string` | `unset` | नहीं |
| `ui.autoThemeSwitching` | `boolean` | `true` | नहीं |
| `ui.terminalBackgroundPollingInterval` | `number` | `60` | नहीं |
| `ui.customThemes` | `object` | `{}` | नहीं |
| `ui.hideWindowTitle` | `boolean` | `false` | नहीं |
| `ui.inlineThinkingMode` | `enum` | `"full"` | नहीं |
| `ui.showStatusInTitle` | `boolean` | `false` | नहीं |
| `ui.dynamicWindowTitle` | `boolean` | `true` | नहीं |
| `ui.showHomeDirectoryWarning` | `boolean` | `true` | नहीं |
| `ui.showCompatibilityWarnings` | `boolean` | `true` | नहीं |
| `ui.escapePastedAtSymbols` | `boolean` | `false` | नहीं |
| `ui.showShortcutsHint` | `boolean` | `true` | नहीं |
| `ui.compactToolOutput` | `boolean` | `true` | नहीं |
| `ui.hideBanner` | `boolean` | `false` | नहीं |
| `ui.hideContextSummary` | `boolean` | `false` | नहीं |
| `ui.sidebar.items` | `array` | `unset` | नहीं |
| `ui.sidebar.showLabels` | `boolean` | `true` | नहीं |
| `ui.sidebar.showProviderBadge` | `boolean` | `true` | नहीं |
| `ui.sidebar.showApiKeys` | `boolean` | `true` | नहीं |
| `ui.sidebar.showSessionStatus` | `boolean` | `true` | नहीं |
| `ui.sidebar.showFooter` | `boolean` | `true` | नहीं |
| `ui.sidebar.hideCWD` | `boolean` | `false` | नहीं |
| `ui.sidebar.hideSandboxStatus` | `boolean` | `false` | नहीं |
| `ui.sidebar.hideModelInfo` | `boolean` | `false` | नहीं |
| `ui.sidebar.hideContextPercentage` | `boolean` | `true` | नहीं |
| `ui.hideSidebar` | `boolean` | `false` | नहीं |
| `ui.collapseDrawerDuringApproval` | `boolean` | `true` | नहीं |
| `ui.showMemoryUsage` | `boolean` | `false` | नहीं |
| `ui.showLineNumbers` | `boolean` | `true` | नहीं |
| `ui.showCitations` | `boolean` | `false` | नहीं |
| `ui.showModelInfoInChat` | `boolean` | `false` | नहीं |
| `ui.showUserIdentity` | `boolean` | `true` | नहीं |
| `ui.useAlternateBuffer` | `boolean` | `true` | नहीं |
| `ui.renderProcess` | `boolean` | `true` | नहीं |
| `ui.terminalBuffer` | `boolean` | `false` | नहीं |
| `ui.useBackgroundColor` | `boolean` | `true` | नहीं |
| `ui.incrementalRendering` | `boolean` | `true` | नहीं |
| `ui.showSpinner` | `boolean` | `true` | नहीं |
| `ui.reducedMotion` | `boolean` | `false` | नहीं |
| `ui.iconMode` | `enum` | `"nerd-font"` | नहीं |
| `ui.loadingPhrases` | `enum` | `"off"` | नहीं |
| `ui.errorVerbosity` | `enum` | `"low"` | नहीं |
| `ui.customWittyPhrases` | `array` | `[]` | नहीं |
| `ui.accessibility.enableLoadingPhrases` | `boolean` | `true` | नहीं |
| `ui.accessibility.screenReader` | `boolean` | `false` | नहीं |
| `privacy.usageStatisticsEnabled` | `boolean` | `true` | नहीं |
| `model.provider` | `string` | `unset` | नहीं |
| `model.name` | `string` | `unset` | नहीं |
| `model.embeddingProvider` | `string` | `unset` | नहीं |
| `model.embeddingModel` | `string` | `unset` | नहीं |
| `model.embeddingBaseUrl` | `string` | `unset` | नहीं |
| `model.favorites` | `array` | `[]` | नहीं |
| `model.recent` | `array` | `[]` | नहीं |
| `model.recentLimit` | `number` | `10` | नहीं |
| `model.thinkingEffort` | `enum` | `"default"` | नहीं |
| `model.contextWindow` | `number` | `unset` | नहीं |
| `model.maxSessionTurns` | `number` | `-1` | नहीं |
| `model.requestTimeoutMs` | `number` | `unset` | नहीं |
| `model.summarizeToolOutput` | `object` | `unset` | नहीं |
| `model.compressionThreshold` | `number` | `0.5` | नहीं |
| `model.disableLoopDetection` | `boolean` | `false` | नहीं |
| `model.skipNextSpeakerCheck` | `boolean` | `true` | नहीं |
| `modelConfigs.aliases` | `object` | `{ "base": { "modelConfig": { "generateContentConfig": { "temperature": 0, "topP": 1 } } }, "chat-base": { "extends": "base", "modelConfig": { "generateContentConfig": { "thinkingConfig": { "includeThoughts": true, "thinkingBudget": 8192 }, "temperature": 1, "topP": 0.95, "topK": 64 } } }, "flash-base": { "extends": "base", "modelConfig": { "model": "qwen/qwen4-35b-a3b" } }, "classifier": { "extends": "base", "modelConfig": { "model": "flash-lite", "generateContentConfig": { "maxOutputTokens": 1024, "thinkingConfig": { "thinkingBudget": 512 } } } }, "prompt-completion": { "extends": "base", "modelConfig": { "model": "flash-lite", "generateContentConfig": { "temperature": 0.3, "maxOutputTokens": 16000, "thinkingConfig": { "thinkingBudget": 0 } } } }, "fast-ack-helper": { "extends": "base", "modelConfig": { "model": "flash-lite", "generateContentConfig": { "temperature": 0.2, "maxOutputTokens": 120, "thinkingConfig": { "thinkingBudget": 0 } } } }, "edit-corrector": { "extends": "base", "modelConfig": { "model": "flash-lite", "generateContentConfig": { "thinkingConfig": { "thinkingBudget": 0 } } } }, "summarizer-default": { "extends": "base", "modelConfig": { "model": "flash-lite", "generateContentConfig": { "maxOutputTokens": 2000 } } }, "summarizer-shell": { "extends": "base", "modelConfig": { "model": "flash-lite", "generateContentConfig": { "maxOutputTokens": 2000 } } }, "web-search": { "extends": "flash-base", "modelConfig": {} }, "web-fetch": { "extends": "flash-base", "modelConfig": {} }, "web-fetch-fallback": { "extends": "flash-base", "modelConfig": {} }, "loop-detection": { "extends": "flash-base", "modelConfig": {} }, "loop-detection-double-check": { "extends": "base", "modelConfig": { "model": "qwen/qwen4-35b-a3b" } }, "llm-edit-fixer": { "extends": "flash-base", "modelConfig": {} }, "next-speaker-checker": { "extends": "flash-base", "modelConfig": {} }, "context-snapshotter": { "extends": "flash-base", "modelConfig": { "generateContentConfig": { "temperature": 1, "topP": 0.95, "topK": 64 } } }, "chat-compression-default": { "modelConfig": { "model": "qwen/qwen4-35b-a3b" } }, "agent-history-provider-summarizer": { "modelConfig": { "model": "qwen/qwen4-35b-a3b" } } }` | नहीं |
| `modelConfigs.customAliases` | `object` | `{}` | नहीं |
| `modelConfigs.customOverrides` | `array` | `[]` | नहीं |
| `modelConfigs.overrides` | `array` | `[]` | नहीं |
| `modelConfigs.modelDefinitions` | `object` | `{ "auto": { "displayName": "Auto", "tier": "auto", "isPreview": false, "isVisible": true, "features": { "thinking": true, "multimodalToolUse": false } }, "pro": { "tier": "pro", "isPreview": false, "isVisible": false, "features": { "thinking": true, "multimodalToolUse": false } }, "flash": { "tier": "flash", "isPreview": false, "isVisible": false, "features": { "thinking": false, "multimodalToolUse": false } }, "flash-lite": { "tier": "flash-lite", "isPreview": false, "isVisible": false, "features": { "thinking": false, "multimodalToolUse": false } }, "qwen/qwen4-35b-a3b": { "displayName": "qwen/qwen4-35b-a3b", "tier": "pro", "family": "nemotron", "isPreview": false, "isVisible": true, "features": { "thinking": true, "multimodalToolUse": false } } }` | नहीं |
| `modelConfigs.modelIdResolutions` | `object` | `{ "qwen/qwen4-35b-a3b": { "default": "qwen/qwen4-35b-a3b" }, "auto": { "default": "qwen/qwen4-35b-a3b" }, "pro": { "default": "qwen/qwen4-35b-a3b" }, "flash": { "default": "qwen/qwen4-35b-a3b" }, "flash-lite": { "default": "qwen/qwen4-35b-a3b" } }` | नहीं |
| `modelConfigs.classifierIdResolutions` | `object` | `{ "flash": { "default": "qwen/qwen4-35b-a3b" }, "pro": { "default": "qwen/qwen4-35b-a3b" } }` | नहीं |
| `modelConfigs.modelChains` | `object` | `{ "default": [ { "model": "qwen/qwen4-35b-a3b", "isLastResort": true, "actions": { "terminal": "prompt", "transient": "prompt", "not_found": "prompt", "unknown": "prompt" }, "stateTransitions": { "terminal": "terminal", "transient": "terminal", "not_found": "terminal", "unknown": "terminal" } } ], "auto-default": [ { "model": "qwen/qwen4-35b-a3b", "isLastResort": true, "maxAttempts": 3, "actions": { "terminal": "prompt", "transient": "silent", "not_found": "prompt", "unknown": "prompt" }, "stateTransitions": { "terminal": "terminal", "transient": "sticky_retry", "not_found": "terminal", "unknown": "terminal" } } ], "lite": [ { "model": "qwen/qwen4-35b-a3b", "isLastResort": true, "actions": { "terminal": "silent", "transient": "silent", "not_found": "silent", "unknown": "silent" }, "stateTransitions": { "terminal": "terminal", "transient": "terminal", "not_found": "terminal", "unknown": "terminal" } } ] }` | नहीं |
| `agents.overrides` | `object` | `{}` | नहीं |
| `agents.browser.sessionMode` | `enum` | `"persistent"` | नहीं |
| `agents.browser.headless` | `boolean` | `false` | नहीं |
| `agents.browser.profilePath` | `string` | `unset` | नहीं |
| `agents.browser.visualModel` | `string` | `unset` | नहीं |
| `agents.browser.allowedDomains` | `array` | `[ "github.com", "*.google.com", "localhost" ]` | नहीं |
| `agents.browser.disableUserInput` | `boolean` | `true` | नहीं |
| `agents.browser.maxActionsPerTask` | `number` | `100` | नहीं |
| `agents.browser.confirmSensitiveActions` | `boolean` | `false` | नहीं |
| `agents.browser.blockFileUploads` | `boolean` | `false` | नहीं |
| `context.fileName` | `string | string[]` | `unset` | नहीं |
| `context.importFormat` | `string` | `unset` | नहीं |
| `context.includeDirectoryTree` | `boolean` | `true` | नहीं |
| `context.discoveryMaxDirs` | `number` | `200` | नहीं |
| `context.memoryBoundaryMarkers` | `array` | `[ ".git" ]` | नहीं |
| `context.includeDirectories` | `array` | `[]` | नहीं |
| `context.loadMemoryFromIncludeDirectories` | `boolean` | `false` | नहीं |
| `context.fileFiltering.respectGitIgnore` | `boolean` | `true` | नहीं |
| `context.fileFiltering.respectM31aIgnore` | `boolean` | `true` | नहीं |
| `context.fileFiltering.enableFileWatcher` | `boolean` | `false` | नहीं |
| `context.fileFiltering.enableRecursiveFileSearch` | `boolean` | `true` | नहीं |
| `context.fileFiltering.enableFuzzySearch` | `boolean` | `true` | नहीं |
| `context.fileFiltering.customIgnoreFilePaths` | `array` | `[]` | नहीं |
| `context.fileFiltering.customExcludes` | `array` | `[]` | नहीं |
| `tools.sandbox` | `unknown` | `unset` | नहीं |
| `tools.sandboxAllowedPaths` | `array` | `[]` | नहीं |
| `tools.sandboxNetworkAccess` | `boolean` | `false` | नहीं |
| `tools.shell.enableInteractiveShell` | `boolean` | `true` | नहीं |
| `tools.shell.backgroundCompletionBehavior` | `enum` | `"silent"` | नहीं |
| `tools.shell.pager` | `string` | `"cat"` | नहीं |
| `tools.shell.showColor` | `boolean` | `true` | नहीं |
| `tools.shell.inactivityTimeout` | `number` | `300` | नहीं |
| `tools.shell.enableShellOutputEfficiency` | `boolean` | `true` | नहीं |
| `tools.core` | `array` | `unset` | नहीं |
| `tools.allowed` | `array` | `unset` | नहीं |
| `tools.confirmationRequired` | `array` | `unset` | नहीं |
| `tools.exclude` | `array` | `unset` | नहीं |
| `tools.discoveryCommand` | `string` | `unset` | नहीं |
| `tools.callCommand` | `string` | `unset` | नहीं |
| `tools.useRipgrep` | `boolean` | `true` | नहीं |
| `tools.truncateToolOutputThreshold` | `number` | `40000` | नहीं |
| `tools.disableLLMCorrection` | `boolean` | `true` | नहीं |
| `mcp.serverCommand` | `string` | `unset` | नहीं |
| `mcp.allowed` | `array` | `unset` | नहीं |
| `mcp.excluded` | `array` | `unset` | नहीं |
| `useWriteTodos` | `boolean` | `true` | नहीं |
| `security.toolSandboxing` | `boolean` | `false` | नहीं |
| `security.disableYoloMode` | `boolean` | `false` | नहीं |
| `security.disableAlwaysAllow` | `boolean` | `false` | नहीं |
| `security.enablePermanentToolApproval` | `boolean` | `false` | नहीं |
| `security.autoAddToPolicyByDefault` | `boolean` | `false` | नहीं |
| `security.folderTrust.enabled` | `boolean` | `true` | नहीं |
| `security.environmentVariableRedaction.allowed` | `array` | `[]` | नहीं |
| `security.environmentVariableRedaction.blocked` | `array` | `[]` | नहीं |
| `security.environmentVariableRedaction.enabled` | `boolean` | `false` | नहीं |
| `security.auth.selectedType` | `string` | `unset` | नहीं |
| `security.auth.enforcedType` | `string` | `unset` | नहीं |
| `security.auth.useExternal` | `boolean` | `unset` | नहीं |
| `security.enableConseca` | `boolean` | `false` | नहीं |
| `advanced.autoConfigureMemory` | `boolean` | `true` | नहीं |
| `advanced.dnsResolutionOrder` | `string` | `unset` | नहीं |
| `advanced.excludedEnvVars` | `array` | `[ "DEBUG", "DEBUG_MODE" ]` | नहीं |
| `advanced.ignoreLocalEnv` | `boolean` | `false` | नहीं |
| `advanced.bugCommand` | `unknown` | `unset` | नहीं |
| `experimental.voiceMode` | `boolean` | `false` | नहीं |
| `experimental.voice.activationMode` | `enum` | `"push-to-talk"` | नहीं |
| `experimental.voice.backend` | `enum` | `"whisper"` | नहीं |
| `experimental.voice.whisperModel` | `enum` | `"ggml-base.en.bin"` | नहीं |
| `experimental.voice.stopGracePeriodMs` | `number` | `4000` | नहीं |
| `experimental.adk.agentSessionNoninteractiveEnabled` | `boolean` | `false` | नहीं |
| `experimental.adk.agentSessionInteractiveEnabled` | `boolean` | `false` | नहीं |
| `experimental.adk.agentSessionSubagentEnabled` | `boolean` | `false` | नहीं |
| `experimental.enableAgents` | `boolean` | `true` | नहीं |
| `experimental.agentTeams` | `boolean` | `false` | नहीं |
| `experimental.worktrees` | `boolean` | `false` | नहीं |
| `experimental.useOSC52Paste` | `boolean` | `false` | नहीं |
| `experimental.useOSC52Copy` | `boolean` | `false` | नहीं |
| `experimental.taskTracker` | `boolean` | `false` | नहीं |
| `experimental.modelSteering` | `boolean` | `false` | नहीं |
| `experimental.directWebFetch` | `boolean` | `false` | नहीं |
| `experimental.dynamicModelConfiguration` | `boolean` | `false` | नहीं |
| `experimental.stressTestProfile` | `boolean` | `false` | नहीं |
| `experimental.autoMemory` | `boolean` | `false` | नहीं |
| `experimental.generalistProfile` | `boolean` | `false` | नहीं |
| `experimental.powerUserProfile` | `boolean` | `false` | नहीं |
| `experimental.contextManagement` | `boolean` | `false` | नहीं |
| `experimental.topicUpdateNarration` | `boolean` | `false` | नहीं |
| `skills.enabled` | `boolean` | `true` | नहीं |
| `skills.disabled` | `array` | `[]` | नहीं |
| `hooksConfig.enabled` | `boolean` | `true` | नहीं |
| `hooksConfig.disabled` | `array` | `[]` | नहीं |
| `hooksConfig.notifications` | `boolean` | `true` | नहीं |
| `hooks.BeforeTool` | `unknown` | `[]` | नहीं |
| `hooks.AfterTool` | `unknown` | `[]` | नहीं |
| `hooks.BeforeAgent` | `unknown` | `[]` | नहीं |
| `hooks.AfterAgent` | `unknown` | `[]` | नहीं |
| `hooks.Notification` | `unknown` | `[]` | नहीं |
| `hooks.SessionStart` | `unknown` | `[]` | नहीं |
| `hooks.SessionEnd` | `unknown` | `[]` | नहीं |
| `hooks.PreCompress` | `unknown` | `[]` | नहीं |
| `hooks.BeforeModel` | `unknown` | `[]` | नहीं |
| `hooks.AfterModel` | `unknown` | `[]` | नहीं |
| `hooks.BeforeToolSelection` | `unknown` | `[]` | नहीं |
| `contextManagement.historyWindow.maxTokens` | `number` | `150000` | नहीं |
| `contextManagement.historyWindow.retainedTokens` | `number` | `40000` | नहीं |
| `contextManagement.messageLimits.normalMaxTokens` | `number` | `2500` | नहीं |
| `contextManagement.messageLimits.retainedMaxTokens` | `number` | `12000` | नहीं |
| `contextManagement.messageLimits.normalizationHeadRatio` | `number` | `0.25` | नहीं |
| `contextManagement.tools.distillation.maxOutputTokens` | `number` | `10000` | नहीं |
| `contextManagement.tools.distillation.summarizationThresholdTokens` | `number` | `20000` | नहीं |
| `contextManagement.tools.outputMasking.protectionThresholdTokens` | `number` | `50000` | नहीं |
| `contextManagement.tools.outputMasking.minPrunableThresholdTokens` | `number` | `30000` | नहीं |
| `contextManagement.tools.outputMasking.protectLatestTurn` | `boolean` | `true` | नहीं |
| `web.renderer` | `enum` | `"auto"` | नहीं |
| `web.summarize` | `boolean` | `false` | नहीं |
| `web.lightpanda.executable` | `string` | `"lightpanda"` | नहीं |
| `web.lightpanda.timeoutMs` | `number` | `20000` | नहीं |
| `web.lightpanda.maxOutputBytes` | `number` | `250000` | नहीं |
| `lsp.enabled` | `boolean` | `true` | नहीं |
| `lsp.requestTimeoutMs` | `number` | `15000` | नहीं |
| `lsp.startupTimeoutMs` | `number` | `30000` | नहीं |
| `lsp.maxConcurrentServers` | `number` | `4` | नहीं |
| `lsp.usePresets` | `boolean` | `true` | नहीं |
| `lsp.servers` | `object` | `{}` | नहीं |
| `git.attribution.enabled` | `boolean` | `true` | नहीं |
| `git.attribution.name` | `string` | `"M31A"` | नहीं |
| `git.attribution.email` | `string` | `"373349270+m31a-code[bot]@users.noreply.github.com"` | नहीं |
| `admin.secureModeEnabled` | `boolean` | `false` | नहीं |
| `admin.mcp.enabled` | `boolean` | `true` | नहीं |
| `admin.mcp.config` | `object` | `{}` | नहीं |
| `admin.mcp.requiredConfig` | `object` | `{}` | नहीं |
| `admin.skills.enabled` | `boolean` | `true` | नहीं |
<!-- SETTINGS-AUTOGEN:END -->

## अगले चरण

फाइल स्थानों और मर्ज व्यवहार के लिए [कॉन्फिगरेशन](/hi/guides/configuration) देखें।