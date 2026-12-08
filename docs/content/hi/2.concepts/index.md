---
title: अवधारणाएं
description: एजेंट लूप से मॉडल रिज़ॉल्यूशन तक, M31A रनटाइम को बनाने वाले विचारों का मैप।
---

यह सेक्शन बताता है कि **M31A कैसे काम करता है**, न कि इसे कैसे ऑपरेट करना है। यूज़र-फेसिंग गाइड कमांड और सेटिंग्स कवर करते हैं; ये पेज रनटाइम के माध्यम से डेटा का पालन करते हैं और प्रत्येक चरण को लागू करने वाली सोर्स फाइलों को नाम देते हैं।

[एजेंट लूप](/hi/concepts/agent-loop) से शुरू करें: यह वह रीढ़ है जो प्रॉम्प्ट असेंबली, NIM रिक्वेस्ट, स्ट्रीम्ड इवेंट, टूल एक्जीक्यूशन, और सेशन पर्सिस्टेंस को जोड़ता है।

## अवधारणा मैप

| अवधारणा | यह किस प्रश्न का उत्तर देता है | मुख्य कार्यान्वयन |
| --- | --- | --- |
| [एजेंट लूप](/hi/concepts/agent-loop) | एक प्रॉम्प्ट रिस्पांस कैसे बनता है, और फिर दूसरा रिक्वेस्ट? | `packages/core/src/core/m31aChat.ts`, `packages/core/src/core/turn.ts` |
| [कॉन्टेक्स्ट लाइफसाइकिल](/hi/concepts/context-lifecycle) | कौन सा कॉन्टेक्स्ट लोड, कॉम्पैक्ट, डिस्टिल्ड, मास्क, या नैरेटेड होता है? | `packages/core/src/context/`, `packages/core/src/utils/memoryDiscovery.ts` |
| [टूल एक्जीक्यूशन](/hi/concepts/tool-execution) | एक टूल कॉल कैसे खोजा, अधिकृत, चलाया, और रिपोर्ट किया जाता है? | `packages/core/src/scheduler/`, `packages/core/src/tools/` |
| [पॉलिसी मूल्यांकन](/hi/concepts/policy-evaluation) | जब ट्रस्ट, मोड, अलाउलिस्ट, और एडमिन नियम असहमत हों तो कौन सा नियम जीतता है? | `packages/core/src/policy/` |
| [सेशन स्टोरेज](/hi/concepts/session-storage) | बातचीत और चेकपॉइंट कहां लिखे जाते हैं, और कैसे मिलते हैं? | `packages/core/src/services/chatRecordingService.ts`, `packages/core/src/services/sessionSearchIndex.ts` |
| [एक्सटेंशन मॉडल](/hi/concepts/extension-model) | एक्सटेंशन, स्किल, MCP सर्वर, हुक, और कमांड में क्या अंतर है? | `packages/cli/src/config/extension-manager.ts`, `packages/core/src/utils/extensionLoader.ts` |
| [मॉडल रिज़ॉल्यूशन](/hi/concepts/model-resolution) | एक एलायस कैसे एक ठोस NIM मॉडल ID बनता है, किस कॉन्फिग और फॉलबैक के साथ? | `packages/core/src/services/modelConfigService.ts` |
| [इंजीनियरिंग लाइफसाइकिल](/hi/concepts/engineering-lifecycle) | `.m31a/.space/` स्पेक्स को रनटाइम स्टेट से अलग कैसे रखता है, वैलिडेशन फिंगरप्रिंट कैसे करता है और मानवीय स्वीकृति पर गेट कैसे लगाता है? | `packages/core/src/engineering/` |

## अवधारणाएं कैसे एक साथ फिट होती हैं

```text
user prompt
   |
   v
[Context lifecycle] ---- M31A.md, include dirs, compression, masking
   |
   v
[Agent loop] ---- [Model resolution] ---- NVIDIA NIM /chat/completions
   |                                          |
   |                                          v
   |                              streamed text / tool calls
   v
[Tool execution] ---- [Policy evaluation] ---- trust, modes, rules, admin
   |
   v
[Session storage] ---- JSONL records, checkpoints, FTS index
```

[एक्सटेंशन](/hi/concepts/extension-model) हर लेयर को काटते हैं: वे स्किल्स, टूल्स, हुक्स, पॉलिसीज, कमांड्स, थीम्स, और कॉन्टेक्स्ट फाइल्स में योगदान करते हैं। वे एजेंट लूप शुरू होने से पहले लोड होते हैं ताकि लूप एक पूरी तरह से असेंबल्ड टूल रजिस्ट्री और पॉलिसी इंजन देख सके।

## इस क्रम में पढ़ें

1. [एजेंट लूप](/hi/concepts/agent-loop) — एंड-टू-एंड रिक्वेस्ट साइकिल।
2. [कॉन्टेक्स्ट लाइफसाइकिल](/hi/concepts/context-lifecycle) — प्रॉम्प्ट में क्या जाता है।
3. [टूल एक्जीक्यूशन](/hi/concepts/tool-execution) और [पॉलिसी मूल्यांकन](/hi/concepts/policy-evaluation) — कॉल कैसे अधिकृत होते हैं।
4. [सेशन स्टोरेज](/hi/concepts/session-storage) — रन के बाद क्या बचता है।
5. [एक्सटेंशन मॉडल](/hi/concepts/extension-model) और [मॉडल रिज़ॉल्यूशन](/hi/concepts/model-resolution) — रनटाइम कैसे कस्टमाइज़ होता है।
6. [इंजीनियरिंग लाइफसाइकिल](/hi/concepts/engineering-lifecycle) — स्थायी स्पेक्स, सत्यापन फिंगरप्रिंट और स्वीकृति गेट्स डिलीवरी को कैसे नियंत्रित करते हैं।

## जब आपको गाइड की आवश्यकता हो

- व्यवहार बदलने के लिए, [कॉन्फिगरेशन](/hi/guides/configuration) और [सेटिंग्स रेफरेंस](/hi/reference/settings) देखें।
- टूल्स को इंटरैक्टिवली अधिकृत करने के लिए, [अप्रूवल मोड और पॉलिसीज](/hi/guides/approval-modes) देखें।
- क्षमताएं जोड़ने के लिए, [MCP](/hi/guides/mcp), [स्किल्स](/hi/guides/skills), [हुक्स](/hi/guides/hooks), और [एक्सटेंशन](/hi/guides/extensions) के गाइड देखें।
- एजेंट को स्क्रिप्ट करने के लिए, [हेडलेस मोड](/hi/guides/headless-mode) देखें।
- पैकेज लेआउट सीखने के लिए, [आर्किटेक्चर](/hi/reference/architecture) देखें।

## हैंड्स-ऑन प्रैक्टिस

[ट्यूटोरियल इंडेक्स](/hi/tutorials) इन अवधारणाओं को अभ्यास में बदलता है: एक डिफ रिव्यू करना, एक MCP सर्वर बनाना, एक स्किल या हुक लिखना, एक एक्सटेंशन पैकेज करना, CI चलाना, वर्कट्रीज का उपयोग करना, एक प्रोवाइडर जोड़ना, और एक सैंडबॉक्स को हार्डन करना।

## अगले चरण

- [एजेंट लूप](/hi/concepts/agent-loop) को प्रॉम्प्ट से पर्सिस्टेंस तक फॉलो करें।
- फिर अवधारणाओं को लागू करने के लिए एक [ट्यूटोरियल](/hi/tutorials) चुनें।