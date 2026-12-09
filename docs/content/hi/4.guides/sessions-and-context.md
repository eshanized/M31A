---
title: सेशन्स और कॉन्टेक्स्ट
description: सेशन पर्सिस्टेंस, रिज्यूम, चेकपॉइंट्स, रिवाइंड, मेमोरी, और कॉन्टेक्स्ट कॉम्प्रेशन।
---

M31A बातचीत को स्थानीय रूप से रिकॉर्ड करता है ताकि आप काम रिज्यूम कर सकें, पिछले सेशन्स सर्च कर सकें, और बदलाव रिवाइंड कर सकें। बातचीत रिकॉर्ड्स `chatRecordingService.ts` द्वारा लिखे जाते हैं; एक लोकल SQLite इंडेक्स सेशन सर्च को सपोर्ट करता है।

## सेशन शुरू करना और रिज्यूम करना

```bash
m31a --resume latest
m31a --resume 5
m31a --session-file /path/to/session.json
m31a --session-id my-custom-id
m31a --list-sessions
m31a --delete-session 3
```

`--resume`, `--session-id`, और `--session-file` परस्पर अनन्य हैं। `--prompt-interactive` एक प्रॉम्प्ट एक्जीक्यूट करता है और फिर इंटरैक्टिव UI में रहता है।

यदि पिछला रन जवाब के बीच में खत्म हुआ हो (क्रैश, बंद टर्मिनल, रद्द किया अनुरोध), तो सेशन रीज्यूम करने पर पहले से प्राप्त आंशिक असिस्टेंट टेक्स्ट एक छोटी स्टेटस पंक्ति के साथ बहाल होता है — जैसे "Response interrupted before completion" — उसे finished जवाब के रूप में नहीं दिखाया जाता। तब भी चल रहे टूल कॉल्स अपनी अंतिम रिकॉर्ड की गई स्थिति बनाए रखते हैं; वे आंशिक रूप से एक्जीक्यूट हुए हो सकते हैं, इसलिए आगे बढ़ने से पहले वर्कस्पेस जांच लें।

ऐप में, उपयोग करें:

- `/chat` से history browse करें, transcript preview देखें और branches बदलें;
- `/chat tag <session-id-or-number> <tag>` से tag जोड़ें (`-<tag>` से हटाएँ);
- `/chat list|save|resume|delete|share|checkpoints`,
- सेशन चुनने के लिए `/resume`,
- नया सेशन शुरू करने के लिए `/clear` (एलायस `/new`),
- सेशन रिकॉर्ड डिस्क पर लिखने के लिए `/export-session`।

## चेकपॉइंट्स और रिवाइंड

चेकपॉइंटिंग फाइल स्टेट रिकॉर्ड करता है ताकि आप सेशन में पहले के पॉइंट्स पर रीस्टोर कर सकें। इसे सक्षम करें:

```json
{
  "general": {"checkpointing": {"enabled": true}}
}
```

`/chat checkpoints` से snapshots देखें और `/restore` से फाइलें restore करें। `/rewind` में कोई पिछला prompt चुनने पर उस prompt से पहले के messages की एक नई branch बनती है और prompt को edit करने के लिए input में वापस रखा जाता है। मूल session truncate नहीं होता। Branch बदलने से workspace files अपने-आप restore नहीं होतीं।

History browser में preview के लिए `i`, pin/unpin के लिए `p`, archive/unarchive के लिए `a`, और archived view के लिए `v` उपयोग करें। Pinned sessions automatic retention से सुरक्षित हैं; archived sessions retention policy के अधीन रहते हैं।

## सेशन रिटेंशन

`general.sessionRetention` ऑटोमैटिक क्लीनअप को नियंत्रित करता है:

| कुंजी | डिफॉल्ट | अर्थ |
| --- | --- | --- |
| `enabled` | `true` | क्लीनअप सक्षम करें। |
| `maxAge` | `30d` | इससे पुरानी चैट्स डिलीट करें। |
| `maxCount` | अनसेट | अधिकतम इतने हालिया सेशन रखें। |
| `minRetention` | `1d` | रिटेंशन के लिए सेफ्टी फ्लोर। |

## कॉन्टेक्स्ट कॉम्प्रेशन

जैसे-जैसे बातचीत बढ़ती है, M31A हिस्ट्री को ऑटोमैटिकली कॉम्पैक्ट करता है। कोर `chatCompressionService.ts` कॉन्टेक्स्ट विंडो के एक अंश पर ट्रिगर होता है और सबसे हाल के टर्न्स को प्रोटेक्ट करता है; रिट्रीवल टूल्स को कॉलैप्स से छूट दी जा सकती है।

```json
{
  "model": {
    "compressionThreshold": 0.5,
    "maxSessionTurns": -1,
    "summarizeToolOutput": {}
  },
  "contextManagement": {
    "historyWindow": {"maxTokens": 150000, "retainedTokens": 40000},
    "messageLimits": {
      "normalMaxTokens": 2500,
      "retainedMaxTokens": 12000,
      "normalizationHeadRatio": 0.25
    }
  }
}
```

मैनुअल कंट्रोल्स: `/compress` (एलायस `/summarize`, `/compact`) और `/context-window`। `PreCompress` हुक इवेंट कॉम्पैक्शन से पहले चलता है।

## वर्कस्पेस मेमोरी (`M31A.md`)

M31A `M31A.md` फाइलों को ड्यूरेबल निर्देशों के रूप में खोजता है। डिस्कवरी वॉक कॉन्फिगर्ड बाउंड्री मार्कर्स (डिफॉल्ट `.git`) पर रुकती है। स्टार्टर फाइल बनाने के लिए `/init`, लोडेड मेमोरी इंस्पेक्ट करने के लिए `/memory show`, और इसे रिफ्रेश करने के लिए `/memory reload` उपयोग करें। संबंधित सेटिंग्स के लिए [कॉन्फिगरेशन](/hi/guides/configuration#context-files-m31amd) देखें।

## अतिरिक्त डायरेक्टरीज़ शामिल करना

```bash
m31a --include-directories ../lib,../shared
```

या सेटिंग्स में `context.includeDirectories` सेट करें। गायब डायरेक्टरीज़ को छोड़ दिया जाता है, और `context.loadMemoryFromIncludeDirectories` कंट्रोल करता है कि रीलोड पर उनके `M31A.md` फाइलें स्कैन होती हैं या नहीं।

## अगले चरण

- आइसोलेटेड सेशन्स के लिए [वर्कट्रीज](/hi/guides/worktrees) पढ़ें।
- स्क्रिप्टेड सेशन उपयोग के लिए [हेडलेस मोड](/hi/guides/headless-mode) पढ़ें।