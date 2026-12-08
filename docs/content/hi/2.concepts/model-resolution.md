---
title: मॉडल रिज़ॉल्यूशन
description: एलायस, मॉडल परिभाषाएं, ID रिज़ॉल्यूशन, फॉलबैक चेन, और थिंकिंग एफर्ट कैसे एक मॉडल रिक्वेस्ट को NIM कॉल में बदलते हैं।
---

जब M31A "मॉडल" कहता है, तो इसका मतलब यूजर-फेसिंग एलायस, एक कॉन्फिगरेशन एलायस, एक ठोस NIM मॉडल ID, या एक फॉलबैक चेन में स्थिति हो सकती है। रिज़ॉल्यूशन सिस्टम उन्हें अलग रखता है।

मुख्य सोर्स फाइलें:

| फाइल | जिम्मेदारी |
| --- | --- |
| `packages/core/src/services/modelConfigService.ts` | एलायस चेन, ओवरराइड, ID रिज़ॉल्यूशन, चेन। |
| `packages/core/src/config/defaultModelConfigs.ts` | बिल्ट-इन एलायस, परिभाषाएं, रिज़ॉल्यूशन, चेन। |
| `packages/core/src/config/models.ts` | शॉर्ट एलायस और डिफॉल्ट NIM मॉडल। |
| `packages/core/src/availability/policyHelpers.ts` | फॉलबैक चेन चयन और स्लाइसिंग। |
| `packages/core/src/core/nvidiaNimProtocolHelpers.ts` | थिंकिंग एफर्ट से प्रोवाइडर-स्पेसिफिक फील्ड्स। |

## 1. दो प्रकार के एलायस

दो लेयर हैं जो दोनों किसी चीज़ को एलायस कहते हैं:

**शॉर्ट एलायस** `packages/core/src/config/models.ts` में `auto`, `pro`, `flash`, और `flash-lite` हैं। उन सभी का वर्तमान में डिफॉल्ट मॉडल `nvidia/nemotron-3-ultra-550b-a55b` पर रिज़ॉल्व होता है। `resolveModel()` एक अज्ञात या खाली स्ट्रिंग को उसी डिफॉल्ट पर मैप करता है, और स्लैश वाले किसी भी मॉडल ID को पास-थ्रू करता है। `experimental.dynamicModelConfiguration` सक्षम होने पर, `resolveModel()` `modelConfigService.resolveModelId()` को डेलिगेट करता है।

**कॉन्फिगरेशन एलायस** `modelConfigs.aliases` में नामित प्रीसेट हैं जो `extends` के माध्यम से पैरेंट से इनहेरिट कर सकते हैं। `ModelConfigService` रूट से लीफ तक चेन बनाता है और चलते हुए कॉन्फिग्स को मर्ज करता है, ताकि बच्चे पैरेंट को ओवरराइड कर सकें।

बिल्ट-इन उदाहरणों में शामिल हैं:

| एलायस | एक्सटेंड्स | उल्लेखनीय कॉन्फिग |
| --- | --- | --- |
| `base` | — | `temperature: 0`, `topP: 1` |
| `chat-base` | `base` | थॉट्स ऑन, 8192 थिंकिंग बजट, `temperature: 1`, `topP: 0.95`, `topK: 64` |
| `flash-base` | `base` | डिफॉल्ट मॉडल ID पिन करता है |
| `classifier` | `base` | `flash-lite`, छोटा आउटपुट और थिंकिंग बजट |
| `prompt-completion` | `base` | `flash-lite`, शून्य थिंकिंग बजट |
| `summarizer-default` | `base` | `flash-lite`, 2000 आउटपुट टोकन |
| `chat-compression-default` | — | डिफॉल्ट मॉडल ID पिन करता है |

`customAliases` बिल्ट-इन एलायस पर मर्ज होते हैं, और अन्य रनटाइम सबसिस्टम प्रोग्रामेटिकली अतिरिक्त एलायस रजिस्टर कर सकते हैं। एलायस चेन 100 एंट्री तक डेप्थ-लिमिटेड हैं।

## 2. ओवरराइड्स

ओवरराइड एक `ModelConfigKey` से मेल खाते हैं: `model`, वैकल्पिक `overrideScope` (उदाहरण के लिए एक सबएजेंट नाम), और `isRetry`। प्रत्येक ओवरराइड एलायस हायरार्की में जहां यह मेल खाता है उसके आधार पर एक लेवल असाइन करता है, फिर लेवल, स्पेसिफिसिटी, और डिक्लेरेशन ऑर्डर के क्रम में लागू होता है। हर फील्ड को समान माना जाता है, इसलिए एक अधिक स्पेसिफिक ओवरराइड टार्गेट मॉडल को भी बदल सकता है।

बिल्ट-इन ओवरराइड है:

```text
match: { model: "chat-base", isRetry: true }
=> temperature: 1
```

अपने खुद के जोड़ने के लिए सेटिंग्स में `modelConfigs.overrides` और `modelConfigs.customOverrides` सेट करें। यह एक एडवांस्ड फीचर है; `/model list` और एक हेडलेस प्रोब से वेरिफाई करने के बाद ही ऑटोमेशन में इस पर भरोसा करें।

## 3. मॉडल परिभाषाएं

`modelDefinitions` मेटाडेटा है, रूटिंग लॉजिक नहीं। प्रत्येक एंट्री `displayName`, `tier` (`pro`, `flash`, `flash-lite`, `custom`, `auto`), `family`, `isPreview`, `isVisible`, `dialogDescription`, और `features` जैसे `thinking` और `multimodalToolUse` घोषित कर सकती है।

`ModelConfigService.getAvailableModelOptions()` इन एंट्रीज का उपयोग करता है, रिज़ॉल्यूशन कॉन्टेक्स्ट (उदाहरण के लिए `hasAccessToPreview`) द्वारा फ़िल्टर करके, TUI और ACP मॉडल लिस्ट को पॉप्युलेट करने के लिए। `pro` और `flash` जैसे छिपे हुए एलायस रजिस्ट्री में मौजूद हैं लेकिन अलग विकल्प के रूप में नहीं दिखाए जाते।

## 4. ID रिज़ॉल्यूशन

`modelIdResolutions` एक अनुरोधित नाम को एक ठोस ID पर मैप करता है:

```json
{
  "modelConfigs": {
    "modelIdResolutions": {
      "auto": {
        "default": "nvidia/nemotron-3-ultra-550b-a55b",
        "contexts": [
          {
            "condition": {"requestedModels": ["my-favorite"]},
            "target": "my-provider/my-model"
          }
        ]
      }
    }
  }
}
```

`resolveModelId()` क्रम में `contexts` को वॉक करता है और पहला `target` लौटाता है जिसकी कंडीशन मेल खाती है; अन्यथा यह `default` लौटाता है। यदि अनुरोधित नाम का कोई रिज़ॉल्यूशन एंट्री नहीं है, तो यह अपरिवर्तित लौटाया जाता है। `classifierIdResolutions` क्लासिफायर टियर के लिए उसी तरह काम करता है और अनुपस्थित होने पर नियमित मॉडल रिज़ॉल्यूशन पर फॉलबैक करता है। कंडीशन `useCustomTools`, `hasAccessToPreview`, और `requestedModels` जैसे फ्लैग्स टेस्ट कर सकते हैं।

सभी बिल्ट-इन शॉर्ट एलायस वर्तमान में सिंगल डिफॉल्ट NIM मॉडल पर रिज़ॉल्व होते हैं, इसलिए रिज़ॉल्यूशन कस्टमाइज़ करने का व्यावहारिक कारण एक कस्टम प्रोवाइडर या एक अलग होस्टेड मॉडल है।

## 5. फॉलबैक चेन

`modelChains` एक चेन नाम को `ModelPolicy` एंट्री की एक क्रमबद्ध सूची पर मैप करता है। प्रत्येक एंट्री एक मॉडल, `isLastResort`, वैकल्पिक `maxAttempts`, प्रति विफलता प्रकार `actions` (`prompt` या `silent`), और प्रति विफलता प्रकार `stateTransitions` घोषित करती है।

बिल्ट-इन चेन:

| चेन | व्यवहार |
| --- | --- |
| `default` | एक लास्ट-रिज़ॉर्ट मॉडल; हर विफलता प्रकार पर प्रॉम्प्ट। |
| `auto-default` | एक लास्ट-रिज़ॉर्ट मॉडल `maxAttempts: 3` के साथ; `sticky_retry` के साथ ट्रांजिएंट विफलताओं पर साइलेंट। |
| `lite` | एक लास्ट-रिज़ॉर्ट मॉडल; सभी विफलता प्रकारों पर साइलेंट। |

`applyModelSelection()` एक चेन चुनता है:

- डायनामिक पथ में, `flash-lite` रिक्वेस्ट `lite` उपयोग करती हैं; ऑटो-पसंदीदा या ऑटो-कॉन्फिगर मॉडल कॉन्फिगर्ड एलायस के नाम पर या `auto-default` नाम की चेन उपयोग करते हैं; अन्यथा यह सिंगल-मॉडल चेन पर फॉलबैक करता है।
- `resolveChain()` उपयोग से पहले `modelIdResolutions` के माध्यम से प्रत्येक एंट्री के मॉडल ID को रिज़ॉल्व करता है।
- `applyDynamicSlicing()` चेन को घुमाता है ताकि वर्तमान में रिज़ॉल्व मॉडल पहले हो। ऑटो और सेम-फैमिली चयन रैप अराउंड करते हैं; एक मॉडल जो चेन में नहीं है वह केवल उस मॉडल के साथ एक सिंगल-मॉडल चेन उत्पन्न करता है।
- प्लान मोड में, चेन एक्शन साइलेंट एक्शन से रिप्लेस हो जाते हैं।

`experimental.dynamicModelConfiguration` डिफ़ॉल्ट रूप से ऑफ है, इसलिए लेगेसी हार्ड-कोडेड चेन चयन उपयोग किया जाता है जब तक कि आप ऑप्ट-इन न करें।

## 6. थिंकिंग एफर्ट

`model.thinkingEffort` `default`, `off`, `minimal`, `low`, `medium`, और `high` स्वीकार करता है। मेन मॉडल भूमिका के लिए, `M31aChat` एक नॉन-डिफॉल्ट मान को `thinkingConfig` में बदल देता है:

- `off` `includeThoughts: false` और शून्य बजट सेट करता है।
- `minimal`, `low`, `medium`, और `high` थिंकिंग लेवल पर मैप होते हैं, और रीजनिंग बजट वाले मॉडल फैमिली के लिए, क्रमशः 4096, 4096, अधिकतम 16384, और फैमिली मैक्सिमम बजट (Nemotron Ultra मॉडल के लिए 32768)।

`resolveNimThinkingBodyPatch()` फिर उस कॉन्फिग को प्रति मॉडल फैमिली प्रोवाइडर फील्ड्स में अनुवाद करता है: `reasoning_effort`, `reasoning_budget`, या `chat_template_kwargs` जैसे DeepSeek और Kimi के लिए `thinking: true`। NIM जनरेटर इन्हें `max_tokens` के साथ रिक्वेस्ट बॉडी में जोड़ता है।

## 7. रिज़ॉल्यूशन वेरिफाई करना

```bash
m31a --list-models
m31a models list --output-format json
m31a models list --provider tokenrouter --output-format json
m31a -p "Reply with one word" --model nvidia/nemotron-3-ultra-550b-a55b -o json
```

TUI में, `/model list` और `/model set <name>` एक्टिव मॉडल को इंस्पेक्ट और बदलते हैं। `TOKENROUTER_MODEL` TokenRouter का और `ORCAROUTER_MODEL` OrcaRouter का शुरुआती मॉडल चुनता है (डिफ़ॉल्ट `orcarouter/auto`, जो NIM `auto` एलियास नहीं है); `M31A_MODEL` और `NVIDIA_NIM_MODEL` अन्य इंटरनल पथ के लिए ओवरराइड कर सकते हैं। `--provider tokenrouter` से प्रोवाइडर चुनें और `--model` से मॉडल चुनें। कस्टम एंडपॉइंट के लिए, [कस्टम प्रोवाइडर](/hi/tutorials/custom-provider) देखें।

## अगले चरण

- रिज़ॉल्यूशन कहां होता है, इसके लिए [एजेंट लूप](/hi/concepts/agent-loop) पढ़ें।
- `modelConfigs` कुंजियों के लिए [सेटिंग्स रेफरेंस](/hi/reference/settings) पढ़ें।
- एक ठोस सेटअप के लिए [कस्टम प्रोवाइडर](/hi/tutorials/custom-provider) पढ़ें।