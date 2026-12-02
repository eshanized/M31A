---
title: आउटपुट फॉर्मेट्स
description: M31A हेडलेस मोड द्वारा उत्सर्जित सटीक JSON और stream-json एनवेलप्स।
---

हेडलेस आउटपुट फॉर्मेट्स `packages/core/src/output/types.ts` में परिभाषित हैं और CLI द्वारा `text`, `json`, और `stream-json` के रूप में स्वीकार किए जाते हैं। डिफॉल्ट को `output.format` सेटिंग से भी सेट किया जा सकता है।

## `text`

मानव-पठनीय, सैनिटाइज़्ड टर्मिनल आउटपुट। यह डिफॉल्ट है और आउटपुट सीधे प्रदर्शित होने पर सबसे सुरक्षित विकल्प है।

## `json`

रन के अंत में उत्सर्जित एक सिंगल प्रिटी-प्रिंटेड JSON ऑब्जेक्ट:

| फील्ड | टाइप | अर्थ |
| --- | --- | --- |
| `session_id` | स्ट्रिंग, वैकल्पिक | सेशन पहचानकर्ता। |
| `response` | स्ट्रिंग | ANSI एस्केप्स हटाकर अंतिम रिस्पांस। |
| `stats` | ऑब्जेक्ट | सेशन मेट्रिक्स। |
| `error` | ऑब्जेक्ट, वैकल्पिक | `{ type, message, code? }`। |
| `warnings` | सरणी | वार्निंग स्ट्रिंग्स। |

```bash
m31a -p "विफल टेस्ट सारांशित करें" --output-format json > result.json
```

## `stream-json`

न्यूलाइन-डिलीमिटेड JSON इवेंट्स। हर इवेंट में `type` और `timestamp` होता है।

| `type` | फील्ड्स | अर्थ |
| --- | --- | --- |
| `init` | `session_id`, `model` | रन शुरू हुआ। |
| `message` | `role` (`user`/`assistant`), `content`, वैकल्पिक `delta` | कन्वर्सेशन कंटेंट। |
| `tool_use` | `tool_name`, `tool_id`, `parameters` | एक टूल कॉल प्रस्तावित किया गया। |
| `tool_result` | `tool_id`, `status` (`success`/`error`), वैकल्पिक `output`, `error` | टूल रिजल्ट। |
| `error` | `severity` (`warning`/`error`), `message` | डायग्नोस्टिक इवेंट। |
| `result` | `status` (`success`/`error`), वैकल्पिक `error`, `stats` | अंतिम रिजल्ट। |

Stats फील्ड्स में `total_tokens`, `input_tokens`, `output_tokens`, `cached`, `input`, `duration_ms`, `tool_calls`, और मॉडल नाम द्वारा कीड `models` शामिल हैं।

```bash
m31a -p "टेस्ट सूट चलाएं" --output-format stream-json > events.jsonl
tail -n 1 events.jsonl | jq '.type, .status'
```

## रॉ आउटपुट

`--raw-output` सैनिटाइज़ेशन को अक्षम करता है, मॉडल आउटपुट से ANSI सीक्वेंसेज को stdout तक पहुंचने देता है। यह अविश्वसनीय कंटेंट के साथ खतरनाक हो सकता है; `--accept-raw-output-risk` वार्निंग को दबा देता है। ऑटोमेशन में सैनिटाइज़्ड आउटपुट पसंद करें।

## फॉर्मेट चुनना

- **स्क्रिप्ट्स जिन्हें सिंगल उत्तर चाहिए** — `json`।
- **प्रोग्रेस डैशबोर्ड्स या लंबे समय तक चलने वाले जॉब्स** — `stream-json`।
- **टर्मिनल आउटपुट पढ़ने वाले मानव** — `text`।

पूरे उदाहरणों के लिए [हेडलेस मोड](../guides/headless-mode.md) और [CI ट्यूटोरियल](../tutorials/headless-ci.md) देखें।