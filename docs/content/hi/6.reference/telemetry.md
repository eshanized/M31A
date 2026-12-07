---
title: टेलीमेट्री
description: टेलीमेट्री सेटिंग्स, एनवायरनमेंट वेरिएबल्स, प्रीसिडेंस, और प्राइवेसी कंट्रोल्स।
---

टेलीमेट्री `packages/core/src/telemetry/` में लागू है। यह **जब तक सक्षम न हो तब तक ऑफ** है — सेटिंग्स डिफॉल्ट अनडिफाइंड है और SDK टेलीमेट्री डिसेबल होने पर जल्दी बाहर निकल जाता है।

## सेटिंग्स

`telemetry` सेटिंग्स ऑब्जेक्ट स्वीकार करता है:

| कुंजी | अर्थ |
| --- | --- |
| `enabled` | मास्टर स्विच। |
| `traces` | ट्रेस एक्सपोर्ट सक्षम करें। |
| `target` | `local` या `gcp`। |
| `otlpEndpoint` | कलेक्टर एंडपॉइंट; डिफॉल्ट `http://localhost:4317`। |
| `otlpProtocol` | `grpc` या `http`। |
| `otlpHeaders` | कलेक्टर के लिए हेडर्स। |
| `logPrompts` | टेलीमेट्री में प्रॉम्प्ट टेक्स्ट और टूल आर्ग्युमेंट्स शामिल करें। |
| `outfile` | टेलीमेट्री को JSON के रूप में लोकल फाइल में जोड़ें। |
| `useCollector` | कलेक्टर पाइपलाइन उपयोग करें। |
| `useCliAuth` | टेलीमेट्री ऑथ के लिए CLI क्रेडेंशियल्स उपयोग करें। |

```json
{
  "telemetry": {
    "enabled": true,
    "target": "local",
    "otlpProtocol": "grpc"
  },
  "privacy": {"usageStatisticsEnabled": false}
}
```

## एनवायरनमेंट वेरिएबल्स

टेलीमेट्री कॉन्फिग एक अलाउ-लिस्ट ऑफ वेरिएबल्स उपयोग करता है:

- `M31A_TELEMETRY_ENABLED`
- `M31A_TELEMETRY_TRACES_ENABLED`
- `M31A_TELEMETRY_TARGET`
- `M31A_TELEMETRY_OTLP_ENDPOINT`
- `M31A_TELEMETRY_OTLP_PROTOCOL`
- `M31A_TELEMETRY_OTLP_HEADERS`
- `M31A_TELEMETRY_LOG_PROMPTS`
- `M31A_TELEMETRY_OUTFILE`
- `M31A_TELEMETRY_USE_COLLECTOR`
- `M31A_TELEMETRY_USE_CLI_AUTH`
- `OTEL_EXPORTER_OTLP_ENDPOINT`
- `OTEL_EXPORTER_OTLP_HEADERS`

बूलियन मान केवल `true` या `1` के लिए ट्रू होते हैं। अमान्य `target` या प्रोटोकॉल मान कॉन्फिगरेशन एरर हैं। संबंधित वेरिएबल्स में `M31A_STRICT_TELEMETRY_LIMITS`, `M31A_MEMORY_MONITOR_INTERVAL`, और `M31A_EVENT_LOOP_MONITOR_ENABLED` शामिल हैं।

## प्रीसिडेंस

उच्चतम से निम्नतम: **CLI आर्ग्युमेंट्स → एनवायरनमेंट → सेटिंग्स**। अपवाद: `traces`, `useCollector`, और `useCliAuth` का कोई CLI-आर्ग्युमेंट ओवरराइड नहीं है। हेडर्स सेटिंग्स, `OTEL_EXPORTER_OTLP_HEADERS`, `M31A_TELEMETRY_OTLP_HEADERS`, और CLI आर्ग्युमेंट्स से मर्ज होते हैं।

## एक्सपोर्टर्स

- वैध एंडपॉइंट और कोई `outfile` नहीं — gRPC या HTTP पर OTLP एक्सपोर्ट।
- `outfile` सेट — JSON एपेंड एक्सपोर्टर्स एक लोकल फाइल में।
- कोई नहीं — कंसोल एक्सपोर्टर्स।

मेट्रिक एक्सपोर्ट 10-सेकंड अंतराल का उपयोग करता है।

## प्राइवेसी

- प्रॉम्प्ट टेक्स्ट और टूल आर्ग्युमेंट्स केवल तभी उत्सर्जित होते हैं जब `logPrompts` ट्रू हो। अन्यथा रिकॉर्डेड प्रॉम्प्ट बॉडी लंबाई-मात्र मैसेज होता है।
- इवेंट नाम कॉन्फिगरेशन, यूजर प्रॉम्प्ट्स, टूल कॉल्स, API रिक्वेस्ट्स, एरर्स और रिस्पॉन्स, कम्प्रेशन, रिवाइंड, स्लैश कमांड्स, मॉडल रूटिंग, अप्रूवल मोड, हुक्स, और एजेंट लाइफसाइकिल को कवर करते हैं।
- संवेदनशील काम के लिए `logPrompts` अनसेट रखें, और लॉग्स और एक्सपोर्टेड सेशन्स से सीक्रेट्स बचाने के लिए `security.environmentVariableRedaction` उपयोग करें।

## अगले चरण

[सेटिंग्स](/hi/reference/settings), [एनवायरनमेंट वेरिएबल्स](/hi/reference/environment-variables), और [सुरक्षा](/hi/contributing/security) देखें।