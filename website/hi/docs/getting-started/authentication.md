---
title: प्रमाणीकरण
description: NVIDIA NIM क्रेडेंशियल, कस्टम प्रोवाइडर, और इंटरैक्टिव प्रमाणीकरण कॉन्फिगर करें।
---

M31A अपने मॉडल बैकएंड के रूप में **NVIDIA NIM** का उपयोग करता है। प्रमाणीकरण एक NVIDIA API की का उपयोग करता है जिसे OpenAI-कम्पैटिबल NIM एंडपॉइंट पर बियरर टोकन के रूप में भेजा जाता है।

## API की सेट करें

```bash
export NVIDIA_API_KEY="nvapi-..."
m31a
```

## TokenRouter प्रोवाइडर

TokenRouter को बिल्ट-इन प्रोवाइडर के रूप में चुनने के लिए उसकी API की सेट करें। डिफॉल्ट API बेस URL `https://api.tokenrouter.com/v1` है। `TOKENROUTER_MODEL` वैकल्पिक रूप से शुरुआती मॉडल चुनता है।

```bash
export TOKENROUTER_API_KEY="tr-..."
export TOKENROUTER_MODEL="z-ai/glm-5.2"
m31a --provider tokenrouter
```

M31A में TokenRouter इंटीग्रेशन फिलहाल OpenAI-compatible **Chat Completions**
इंटरफ़ेस का उपयोग करता है। Responses API, Anthropic Messages, या अलग
image/video-generation endpoints की आवश्यकता वाले मॉडल इस इंटीग्रेशन में
समर्थित नहीं हैं।

आप `/auth` स्लैश कमांड के साथ ऐप के अंदर इंटरैक्टिव रूप से भी प्रमाणित कर सकते हैं। `/auth` के माध्यम से दर्ज की गई कीज़ आपके शेल प्रोफाइल के बजाय प्रति-यूजर M31A कॉन्फिगरेशन डायरेक्टरी में स्टोर होती हैं।

## प्रमाणीकरण प्रकार और प्राथमिकता

रनटाइम NVIDIA NIM का पता लगाता है जब `NVIDIA_API_KEY` मौजूद होता है। प्रभावी की इस क्रम में रिज़ॉल्व होती है:

1. `NVIDIA_API_KEY` एनवायरनमेंट वेरिएबल,
2. `/auth` द्वारा लोकल स्टोरेज में सेव की गई की,
3. एक स्पष्ट रूप से कॉन्फिगर की गई प्रोवाइडर की, जब कस्टम OpenAI-कम्पैटिबल प्रोवाइडर उपयोग कर रहे हों।

संबंधित सेटिंग्स आपकी सेटिंग्स फाइल में `security.auth` के अंतर्गत रहती हैं:

- `selectedType` — वर्तमान में चयनित प्रमाणीकरण प्रकार,
- `enforcedType` — एक आवश्यक प्रकार; मिसमैच आपको स्विच करने के लिए प्रेरित करता है,
- `useExternal` — बाहरी प्रमाणीकरण फ्लो का उपयोग करना है या नहीं।

## उपलब्ध मॉडल लिस्ट करें

```bash
m31a --list-models
m31a models list
```

TUI के अंदर, सक्रिय मॉडल को इंस्पेक्ट और बदलने के लिए `/model list` या `/model set <name>` का उपयोग करें। डिफॉल्ट मॉडल `nvidia/nemotron-3-ultra-550b-a55b` है।

## कस्टम OpenAI-कम्पैटिबल प्रोवाइडर

M31A अतिरिक्त OpenAI-कम्पैटिबल एंडपॉइंट को टार्गेट कर सकता है। प्रोवाइडर चयन इसके माध्यम से एक्सपोज़ होता है:

- `--provider <id>` CLI फ्लैग,
- `M31A_PROVIDER`, `M31A_PROVIDER_API_KEY`, `M31A_PROVIDER_BASE_URL`, `M31A_PROVIDER_HEADERS`, और `M31A_PROVIDER_MODEL` एनवायरनमेंट वेरिएबल,
- `@m31a/core` में प्रोवाइडर रजिस्ट्री।

कस्टम प्रोवाइडर उपयोग करते समय, क्रेडेंशियल्स को एनवायरनमेंट वेरिएबल या सिक्योर क्रेडेंशियल स्टोर में रखें — कभी भी वर्कस्पेस `M31A.md` फाइल या कमिटेड सेटिंग्स फाइल में नहीं।

## मॉडल कॉन्फिगरेशन

मॉडल व्यवहार `model` सेटिंग्स ऑब्जेक्ट द्वारा नियंत्रित होता है:

```json
{
  "model": {
    "name": "nvidia/nemotron-3-ultra-550b-a55b",
    "thinkingEffort": "default",
    "contextWindow": 128000,
    "maxSessionTurns": -1,
    "compressionThreshold": 0.5
  }
}
```

सभी मॉडल कीज़ के लिए, जिनमें `modelConfigs` में एलायस, ओवरराइड, रिज़ॉल्यूशन, और फॉलबैक चेन शामिल हैं, [सेटिंग्स रेफरेंस](../reference/settings.md) देखें।

## प्रमाणीकरण समस्या निवारण

| लक्षण | समाधान |
| --- | --- |
| "You must specify the NVIDIA_API_KEY environment variable" | की एक्सपोर्ट करें या `/auth` चलाएं। |
| रेट-लिमिट एरर | प्रतीक्षा करें और रीट्राई करें; अपना NVIDIA NIM कोटा जांचें। |
| अज्ञात मॉडल | `--list-models` चलाएं और एक पब्लिश्ड NIM स्लग चुनें। |
| टूल आउटपुट में की दिखाई देती है | `security.environmentVariableRedaction.enabled` सक्षम करें। |

## अगले चरण

[क्विकस्टार्ट](./quickstart.md) के साथ जारी रखें।