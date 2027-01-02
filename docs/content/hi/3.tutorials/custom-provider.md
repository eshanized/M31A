---
title: एक कस्टम प्रोवाइडर कॉन्फिगर करें
description: एनवायरनमेंट वेरिएबल्स और फ्लैग्स के साथ M31A को OpenAI-कम्पैटिबल एंडपॉइंट पर इंगित करें, फिर मॉडल्स और एक वास्तविक रिक्वेस्ट को वेरिफाई करें।
---

M31A में आठ built-in first-class providers हैं: NVIDIA NIM (`nvidia-nim`),
Groq (`groq`), OpenRouter (`openrouter`), TokenRouter (`tokenrouter`),
OrcaRouter (`orcarouter`), RapidRouter (`rapidrouter`), Cloudflare Workers AI
(`cloudflare-workers-ai`) और FreeAI (`freeai`)। M31A custom OpenAI-compatible endpoints भी
समर्थित करता है, जिनमें local vLLM server और corporate gateway शामिल हैं।

Built-in providers के अपने provider-specific defaults और credential
handling हैं। Custom endpoint के लिए `M31A_PROVIDER_*` environment variables
या saved provider definition उपयोग करें। यह tutorial source code बदले बिना
custom endpoint कॉन्फ़िगर करता है।
## पूर्वापेक्षाएं

- `/chat/completions` (और आदर्श रूप से `/models`) एक्सपोज़ करने वाला एक OpenAI-कम्पैटिबल एंडपॉइंट।
- उस एंडपॉइंट के लिए एक API की, यदि इसकी आवश्यकता हो।
- M31A इंस्टॉल; [प्रमाणीकरण](/hi/getting-started/authentication) देखें।

## 1. प्रोवाइडर चयन समझें

`packages/core/src/providers/registry.ts` प्रीसिडेंस परिभाषित करता है:

1. `--provider` या `M31A_PROVIDER` से एक स्पष्ट प्रोवाइडर ID;
2. सेटिंग्स से एक सेव्ड चयन;
3. बिल्ट-इन `nvidia-nim` डिफॉल्ट।

एक अज्ञात स्पष्ट ID एक एरर है, NIM पर साइलेंट फॉलबैक नहीं। यह टाइपो को गलत प्रोवाइडर को ट्रैफिक भेजने से रोकता है।

`packages/cli/src/config/config.ts` में `resolveProviderSelection()` जब चयनित ID `nvidia-nim` नहीं है और `M31A_PROVIDER_BASE_URL` सेट है, तो एनवायरनमेंट वेरिएबल्स से पूरी तरह से एक प्रोवाइडर परिभाषा बनाता है।

## 2. एनवायरनमेंट द्वारा कॉन्फिगर करें

```bash
export M31A_PROVIDER=local
export M31A_PROVIDER_BASE_URL=http://localhost:8000/v1
export M31A_PROVIDER_API_KEY=local-secret
export M31A_PROVIDER_MODEL=my-org/my-model
export M31A_PROVIDER_HEADERS='{"X-Tenant":"engineering"}'
```

फील्ड मैपिंग:

| वेरिएबल | प्रोवाइडर फील्ड |
| --- | --- |
| `M31A_PROVIDER` | चयनित प्रोवाइडर ID। |
| `M31A_PROVIDER_BASE_URL` | `baseUrl`; ट्रेलिंग स्लैश ट्रिम किए जाते हैं। |
| `M31A_PROVIDER_API_KEY` | `apiKey`; `Authorization: Bearer ...` के रूप में भेजा जाता है। |
| `M31A_PROVIDER_MODEL` | डिफॉल्ट मॉडल ID। |
| `M31A_PROVIDER_HEADERS` | एक्स्ट्रा हेडर्स का JSON ऑब्जेक्ट। |

मैलफॉर्म्ड हेडर JSON को स्टार्टअप अबॉर्ट करने के बजाय नज़रअंदाज किया जाता है। बेस URL `http:` या `https:` होने चाहिए; अन्य स्कीम्स रिजेक्ट होती हैं। प्रोवाइडर ID को लोअरकेस में नॉर्मलाइज़ किया जाता है।

## 3. या फ्लैग से चुनें

```bash
m31a --provider local -p "Say hello" -o json
```

`--provider` एक इनवोकेशन के लिए किसी भी सेव्ड चयन को ओवरराइड करता है। यदि आप एक स्थायी चयन पसंद करते हैं, तो रिज़ॉल्वर सेटिंग्स से `provider` या `model.provider` और एक `providers` मैप पढ़ता है, लेकिन वे कीज़ एडिटिव हैं और जनरेटेड सेटिंग्स स्कीमा का हिस्सा नहीं हैं। एनवायरनमेंट वेरिएबल्स सबसे पोर्टेबल विकल्प हैं।

## 4. NIM-विशिष्ट ओवरराइड्स

यदि आपका एंडपॉइंट अभी भी NVIDIA NIM है लेकिन कहीं और होस्टेड है, तो आप बिल्ट-इन प्रोवाइडर को रख सकते हैं और इसके डिफॉल्ट्स बदल सकते हैं:

```bash
export NVIDIA_NIM_BASE_URL=https://nim.example.com/v1
export NVIDIA_NIM_MODEL=nvidia/your-hosted-model
export NVIDIA_API_KEY=nvapi-...
```

ये वेरिएबल्स `packages/core/src/core/nvidiaNimContentGenerator.ts` द्वारा उपभोग किए जाते हैं।

## 5. एंडपॉइंट वेरिफाई करें

जनरेटर मॉडल लिस्ट के लिए `/models` क्वेरी करता है। चलाएं:

```bash
m31a --list-models
m31a models list --output-format json
```

दोनों में `my-org/my-model` शामिल होना चाहिए। यदि एंडपॉइंट `/models` लागू नहीं करता, तो लिस्ट कमांड केवल कॉन्फिगर्ड डिफॉल्ट दिखा सकता है; एक वास्तविक रिक्वेस्ट आधिकारिक जांच है।

फिर एक वन-शॉट प्रॉम्प्ट भेजें:

```bash
m31a --provider local \
  -m my-org/my-model \
  -p "Reply with exactly: provider ok" \
  -o json > provider-check.json
node -e "const r=require('./provider-check.json'); if(r.error){console.error(r.error);process.exit(1)} console.log(r.response)"
```

## 6. रिक्वेस्ट शेप जांचें

जनरेटेड रिक्वेस्ट OpenAI चैट-कम्पलीशन कन्वेंशन का पालन करती है:

```json
{
  "model": "my-org/my-model",
  "messages": [
    {"role": "system", "content": "..."},
    {"role": "user", "content": "..."}
  ],
  "stream": true,
  "stream_options": {"include_usage": true},
  "max_tokens": 4096
}
```

टूल परिभाषाओं को OpenAI `function` एंट्री में `tool_choice: "auto"` के साथ अनुवादित किया जाता है। यदि आपका गेटवे `stream_options` को रिजेक्ट करता है, तो इसे फील्ड स्वीकार करने के लिए सेट करें या एक कम्पैटिबिलिटी शिम प्रदान करें; जनरेटर स्ट्रीमिंग कॉल्स के लिए हमेशा इसे शामिल करता है।

## 7. कस्टम ID के लिए मॉडल कॉन्फिग

चूंकि M31A के पास आपके मॉडल के लिए कोई बिल्ट-इन मेटाडेटा नहीं है, यदि आप चाहते हैं कि यह मॉडल डायलॉग में दिखाई दे तो एक परिभाषा और रिज़ॉल्यूशन जोड़ें:

```json
{
  "modelConfigs": {
    "modelDefinitions": {
      "my-org/my-model": {
        "displayName": "My Model",
        "tier": "custom",
        "family": "custom",
        "isVisible": true,
        "features": {"thinking": false}
      }
    },
    "modelIdResolutions": {
      "my-org/my-model": {"default": "my-org/my-model"}
    }
  }
}
```

एलायस चेन और फॉलबैक व्यवहार के लिए [मॉडल रिज़ॉल्यूशन](/hi/concepts/model-resolution) देखें। स्लैश वाले मॉडल ID अपरिवर्तित पास-थ्रू होते हैं।

## 8. समस्या निवारण

| लक्षण | समाधान |
| --- | --- |
| `Unknown provider id` | ID को `M31A_PROVIDER` या `--provider` से मेल खाना चाहिए। |
| चैट कम्पलीशन पर 404 | सुनिश्चित करें कि बेस URL में API वर्जन पथ शामिल है। |
| 401 | API की और हेडर कॉन्फिगरेशन जांचें। |
| खाली मॉडल लिस्ट | एंडपॉइंट `/models` लागू नहीं कर सकता; प्रॉम्प्ट से टेस्ट करें। |
| टूल-कॉल एरर | गेटवे को OpenAI-स्टाइल फंक्शन टूल्स सपोर्ट करने चाहिए। |

## अगले चरण

- की स्टोरेज के लिए [प्रमाणीकरण](/hi/getting-started/authentication) पढ़ें।
- [मॉडल रिज़ॉल्यूशन](/hi/concepts/model-resolution) पढ़ें।
- पूरी लिस्ट के लिए [एनवायरनमेंट वेरिएबल्स](/hi/reference/environment-variables) पढ़ें।