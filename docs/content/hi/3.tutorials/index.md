---
title: ट्यूटोरियल
description: कोड रिव्यू करने, M31A को बढ़ाने, CI स्क्रिप्टिंग, और समानांतर या सैंडबॉक्स्ड एनवायरनमेंट में सुरक्षित रूप से काम करने के लिए हैंड्स-ऑन अभ्यास।
---

ये ट्यूटोरियल टास्क-ओरिएंटेड हैं। प्रत्येक एक वर्किंग M31A इंस्टॉल से शुरू होता है, कुछ ठोस बनाता है, और एक वेरिफिकेशन स्टेप के साथ समाप्त होता है।

यदि आपने M31A अभी तक इंस्टॉल नहीं किया है, तो [इंस्टॉलेशन](/hi/getting-started/installation), [प्रमाणीकरण](/hi/getting-started/authentication), और [क्विकस्टार्ट](/hi/getting-started/quickstart) से शुरू करें।

## कैटलॉग

| ट्यूटोरियल | आप क्या बनाते हैं | समय |
| --- | --- | --- |
| [डिफ रिव्यू करें](/hi/tutorials/code-review) | एक रीड-ओनली, प्लान मोड रिव्यू वर्कफ्लो एक लिखित रिपोर्ट के साथ। | 10 मिनट |
| [Impact और Native LSP के साथ कोड इंटेलिजेंस](/hi/tutorials/code-intelligence) | संपादन से पहले ब्लास्ट रेडियस मापें, डायग्नोस्टिक्स जांचें और सुरक्षित रीनेम प्रीव्यू करें। | 15 मिनट |
| [Engineering Workspace वर्कफ़्लो](/hi/tutorials/engineering-workspace) | `.m31a/.space/` इनिशियलाइज़ करें, कंसिस्टेंसी जांचें, फिंगरप्रिंट से सत्यापित करें और स्वीकृति दर्ज करें। | 20 मिनट |
| [कस्टम MCP सर्वर](/hi/tutorials/custom-mcp-server) | एक मिनिमल stdio MCP सर्वर जो एक टूल एक्सपोज़ करता है। | 20 मिनट |
| [कस्टम स्किल](/hi/tutorials/custom-skill) | एक `SKILL.md` जिसे मॉडल मांग पर सक्रिय करता है। | 15 मिनट |
| [कस्टम हुक](/hi/tutorials/custom-hook) | एक `BeforeTool` हुक जो कॉल्स को लॉग और वैलिडेट करता है। | 20 मिनट |
| [कस्टम एक्सटेंशन](/hi/tutorials/custom-extension) | एक एक्सटेंशन जो कमांड, स्किल, MCP सर्वर, और हुक को बंडल करता है। | 25 मिनट |
| [हेडलेस CI](/hi/tutorials/headless-ci) | एक CI जॉब जो डिफ रिव्यू करता है और JSON उत्सर्जित करता है। | 20 मिनट |
| [पैरेलल वर्कट्रीज](/hi/tutorials/parallel-worktrees) | दो आइसोलेटेड सेशन जिनके परिणाम मर्ज होते हैं। | 15 मिनट |
| [कस्टम प्रोवाइडर](/hi/tutorials/custom-provider) | एक एनवायरनमेंट और फ्लैग्स द्वारा कॉन्फिगर किया गया OpenAI-कम्पैटिबल प्रोवाइडर। | 15 मिनट |
| [सैंडबॉक्स हार्डनिंग](/hi/tutorials/sandbox-hardening) | लेयर्ड ट्रस्ट, पॉलिसीज, कंटेनर, और प्रॉक्सी नेटवर्किंग। | 25 मिनट |
| [Telegram से M31A रिमोट कंट्रोल](/hi/tutorials/telegram-remote-assistant) | `@BotFather` बॉट जोड़ें, रिमोट टास्क चलाएं, इनलाइन टूल अप्रूव करें और सेशन रिज्यूम करें। | 10 मिनट |

## लक्ष्य के अनुसार चुनें

**संपादन से पहले समझें और योजना बनाएं**

1. [डिफ रिव्यू करें](/hi/tutorials/code-review) — किसी कॉन्फिगरेशन की आवश्यकता नहीं।
2. [Impact और Native LSP के साथ कोड इंटेलिजेंस](/hi/tutorials/code-intelligence) — डिपेंडेंसी ट्रेस और सुरक्षित रिफैक्टर प्रीव्यू करें।
3. [Engineering Workspace वर्कफ़्लो](/hi/tutorials/engineering-workspace) — स्पेक्स, ADRs, फिंगरप्रिंटेड जांच और मानवीय स्वीकृति प्रबंधित करें।
4. [एजेंट लूप](/hi/concepts/agent-loop) पढ़ें जो आपने देखा उसे कार्यान्वयन से जोड़ने के लिए।

**M31A बढ़ाएं**

1. [कस्टम स्किल](/hi/tutorials/custom-skill) पुन: प्रयोज्य निर्देशों के लिए।
2. [कस्टम MCP सर्वर](/hi/tutorials/custom-mcp-server) एक्सटर्नल टूल्स और डेटा के लिए।
3. [कस्टम हुक](/hi/tutorials/custom-hook) इवेंट-ड्रिवन ऑटोमेशन के लिए।
4. [कस्टम एक्सटेंशन](/hi/tutorials/custom-extension) उन्हें एक साथ शिप करने के लिए।

**ऑटोमेट या आइसोलेट करें**

1. [हेडलेस CI](/hi/tutorials/headless-ci) स्क्रिप्टेड रन के लिए।
2. [पैरेलल वर्कट्रीज](/hi/tutorials/parallel-worktrees) समवर्ती कार्यों के लिए।
3. [सैंडबॉक्स हार्डनिंग](/hi/tutorials/sandbox-hardening) अविश्वसनीय रिपॉजिटरी के लिए।

**मॉडल बैकएंड बदलें**

- [कस्टम प्रोवाइडर](/hi/tutorials/custom-provider) और [मॉडल रिज़ॉल्यूशन](/hi/concepts/model-resolution)।

**M31A को दूर से नियंत्रित करें**

- [Telegram से M31A रिमोट कंट्रोल](/hi/tutorials/telegram-remote-assistant) और [Telegram Remote Assistant रेफरेंस](/hi/integrations/telegram-remote-assistant)।

## यहां उपयोग किए गए कन्वेंशन

कमांड मानते हैं कि `m31a` आपके `PATH` पर है। यदि आप चेकआउट से चला रहे हैं, तो `m31a` को `node bundle/m31a.js` से बदलें जैसा [हेडलेस मोड](/hi/guides/headless-mode) में वर्णित है।

सेटिंग्स उदाहरण `~/.m31a/settings.json` में यूजर स्कोप के लिए या `<project>/.m31a/settings.json` में वर्कस्पेस स्कोप के लिए जाते हैं। किसी भी स्थान पर सीक्रेट्स कमिट न करें। [कॉन्फिगरेशन](/hi/guides/configuration) देखें।

शेल कमांड या हुक वाले उदाहरण पहले थ्रोअवे डायरेक्टरी या `plan` मोड में चलाए जाने चाहिए। [अप्रूवल मोड](/hi/guides/approval-modes) देखें।

## अगले चरण

- कैटलॉग से एक ट्यूटोरियल चुनें।
- सटीक फ्लैग नामों के लिए [CLI रेफरेंस](/hi/reference/cli) और [सेटिंग्स रेफरेंस](/hi/reference/settings) खुले रखें।