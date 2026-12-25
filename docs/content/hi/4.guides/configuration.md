---
title: कॉन्फिगरेशन
description: M31A सेटिंग्स कहां रहती हैं, स्कोप कैसे मर्ज होते हैं, और उन्हें सुरक्षित रूप से कैसे एडिट करें।
---

M31A सेटिंग्स JSON फाइलें हैं जो एक जनरेटेड JSON स्कीमा के विरुद्ध मान्य होती हैं। स्कीमा रिपॉजिटरी में `schemas/settings.schema.json` पर प्रकाशित है।

## सेटिंग्स फाइलें

| स्कोप | स्थान | उद्देश्य |
| --- | --- | --- |
| यूजर | `~/.m31a/settings.json` | सभी प्रोजेक्ट्स में पर्सनल डिफॉल्ट्स। |
| वर्कस्पेस | `<project>/.m31a/settings.json` | प्रोजेक्ट-विशिष्ट ओवरराइड्स, जब कोई सीक्रेट मौजूद न हो तो कमिट करने के लिए सुरक्षित। |
| सिस्टम | सिस्टम सेटिंग्स पथ के माध्यम से कॉन्फिगर्ड | मशीन-व्यापी डिफॉल्ट्स, अक्सर एडमिनिस्ट्रेटर्स द्वारा मैनेज्ड। |
| एडमिन | रिमोट/एडमिन पॉलिसी पथ | लागू प्रतिबंध जिन्हें यूजर ओवरराइड नहीं कर सकते। |

एनवायरनमेंट वेरिएबल्स फाइल सेटिंग्स को ओवरराइड कर सकते हैं; [एनवायरनमेंट वेरिएबल्स](/hi/reference/environment-variables) देखें।

## मर्ज व्यवहार

सेटिंग्स को प्रति-कुंजी रणनीति का उपयोग करके स्कोप द्वारा मर्ज किया जाता है:

- `REPLACE` — सबसे विशिष्ट स्कोप जीतता है।
- `CONCAT` — सरणी मान कंकैट होते हैं।
- `UNION` — डुप्लिकेट मान हटा दिए जाते हैं।
- `SHALLOW_MERGE` — ऑब्जेक्ट कुंजियों का एक लेवल मर्ज होता है।

स्कीमा में प्रत्येक कुंजी अपनी श्रेणी, डिफॉल्ट मान, और क्या रीस्टार्ट आवश्यक है रिकॉर्ड करती है।

## सेटिंग्स एडिट करना

`/settings` डायलॉग का उपयोग करके वैलिडेशन के साथ सेटिंग्स ब्राउज़ और एडिट करें, या JSON फाइल को सीधे एडिट करें। एक न्यूनतम यूजर सेटिंग्स फाइल:

```json
{
  "general": {
    "defaultApprovalMode": "auto_edit",
    "vimMode": false,
    "checkpointing": {"enabled": true}
  },
  "model": {
    "name": "qwen/qwen4-35b-a3b",
    "thinkingEffort": "medium",
    "compressionThreshold": 0.5
  },
  "ui": {
    "theme": "M31A",
    "hideBanner": true
  },
  "tools": {
    "allowed": ["read_file", "glob", "grep_search"]
  }
}
```

`/settings` खोलकर हाथ से एडिट की गई फाइल को वैलिडेट करें — अमान्य मान स्कीमा के विरुद्ध फ्लैग किए जाते हैं।

## कॉन्टेक्स्ट फाइलें (`M31A.md`)

`M31A.md` एक प्लेन मार्कडाउन फाइल है जिसे एजेंट के कॉन्टेक्स्ट में लोड किया जाता है। डिफॉल्ट रूप से M31A डायरेक्टरी ट्री में ऊपर `M31A.md` फाइलें खोजता है, `.git` जैसे बाउंड्री पर रुकता है। डिस्कवरी को कंट्रोल करें:

- `context.fileName` — एक स्ट्रिंग या फाइलनाम की सरणी,
- `context.includeDirectories` — स्कैन करने के लिए अतिरिक्त डायरेक्टरीज़,
- `context.discoveryMaxDirs` — सर्च लिमिट (डिफॉल्ट `200`),
- `context.memoryBoundaryMarkers` — बाउंड्री नाम (डिफॉल्ट `.git`),
- `context.loadMemoryFromIncludeDirectories` — `/memory reload` पर अतिरिक्त डायरेक्टरीज़ शामिल करें,
- `context.fileFiltering` — गिट-अवेयर इग्नोर व्यवहार।

प्रोजेक्ट मेमोरी इंस्पेक्ट और मेंटेन करने के लिए `/memory show`, `/memory reload`, और `/init` उपयोग करें।

## इग्नोर फाइलें

- सर्च करते समय `.gitignore` का सम्मान किया जाता है (`context.fileFiltering.respectGitIgnore`)।
- `.m31aignore` डिफॉल्ट रूप से सम्मानित होता है (`context.fileFiltering.respectM31aIgnore`)।
- `advanced.excludedEnvVars` नामित एनवायरनमेंट वेरिएबल्स को प्रोजेक्ट कॉन्टेक्स्ट से बाहर करता है; `advanced.ignoreLocalEnv` जेनेरिक `.env` फाइलों को नज़रअंदाज करता है।

## थीम्स

बिल्ट-इन थीम्स में **M31A** और **Dracula** शामिल हैं। `ui.theme` सेट करें या `/theme` उपयोग करें। कस्टम थीम्स `ui.customThemes` में घोषित होती हैं।

## साइडबार कस्टमाइज़ेशन

लाइव प्रीव्यू के साथ इंटरैक्टिव साइडबार एडिटर खोलने के लिए `/sidebar` (एलायस `/statusline`) चलाएं। क्रमबद्ध सेक्शन में `workspace`, `git-branch`, `sandbox`, `model-name`, `openrouter-quota`, `context-used`, `memory-usage`, `session-id`, `hostname`, `auth`, `code-changes`, `token-count`, `mcp-status`, और `skill-activity` शामिल हैं। क्रमबद्ध सूची के बाहर के डिस्प्ले ब्लॉक इन सेटिंग्स से टॉगल होते हैं:

- `ui.sidebar.showProviderBadge` (डिफ़ॉल्ट `true`)
- `ui.sidebar.showApiKeys` (डिफ़ॉल्ट `true`)
- `ui.sidebar.showSessionStatus` (डिफ़ॉल्ट `true`)
- `ui.sidebar.showFooter` (डिफ़ॉल्ट `true`)

महत्वपूर्ण स्थिति गलती से छिप न जाए इसलिए ट्रांजिएंट अप्रूवल/मोड/एरर इंडिकेटर्स स्वचालित रहते हैं।

## AI योगदान एट्रिब्यूशन

`git.attribution` आपकी अपनी Git author/committer पहचान या शैडो चेकपॉइंटिंग बदले बिना वैकल्पिक कमिट ट्रेलर कॉन्फ़िगर करता है:

- `git.attribution.enabled` (डिफ़ॉल्ट `true`)
- `git.attribution.name` (डिफ़ॉल्ट `M31A`)
- `git.attribution.email` (डिफ़ॉल्ट `373349270+m31a-code[bot]@users.noreply.github.com`)

वैलिडेशन और ऑप्ट-आउट विवरण के लिए [सेटिंग्स रेफरेंस](/hi/reference/settings) देखें।

## जनरेटेड डॉक्यूमेंटेशन और स्कीमा

रिपॉजिटरी मशीन-पठनीय और मानव-पठनीय सेटिंग्स डॉक्यूमेंटेशन रीजनरेट कर सकती है:

```bash
npm run schema:settings     # schemas/settings.schema.json लिखता है
npm run docs:settings       # डॉक्स में जनरेटेड सेक्शन लिखता है
npm run docs:keybindings    # डॉक्स में जनरेटेड शॉर्टकट टेबल लिखता है
```

जनरेटर्स `<!-- SETTINGS-AUTOGEN:START -->` जैसे मार्कर कमेंट्स का उपयोग करते हैं और उन फाइलों को छोड़ देते हैं जो मौजूद नहीं हैं। वे `--check` को भी सपोर्ट करते हैं ताकि जनरेटेड आउटपुट करंट है या नहीं वेरिफाई कर सकें।

## अगले चरण

- पूर्ण [सेटिंग्स रेफरेंस](/hi/reference/settings) ब्राउज़ करें।
- [अप्रूवल मोड](/hi/guides/approval-modes) और पॉलिसीज के बारे में जानें।