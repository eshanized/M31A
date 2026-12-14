---
title: Sidebar में OpenRouter quota
description: M31A में OpenRouter का free-model daily allowance, key spending जानकारी, observed requests per minute और rate-limit status समझें।
---

M31A workspace sidebar में OpenRouter quota और key-usage जानकारी दिखा सकता
है। इस display में OpenRouter से मिला account data और मौजूदा M31A process का
अपना request counter शामिल होता है। इन मानों का scope अलग है; इन्हें एक
account-wide rate measurement न मानें।

## Sidebar item सक्षम करें

कॉन्फ़िगर किया जा सकने वाला sidebar item `openrouter-quota` है। यह default
sidebar order में शामिल है। Settings में `ui.sidebar.items` के अंदर इस item
को जोड़कर इसे स्पष्ट रूप से सक्षम कर सकते हैं:

```json
{
  "ui": {
    "sidebar": {
      "items": [
        "workspace",
        "model-name",
        "openrouter-quota",
        "context-used"
      ]
    }
  }
}
```

Quota display तभी दिखता है जब OpenRouter active provider हो। दूसरे providers
के लिए यह display नहीं दिखता।

## इन मानों का अर्थ

| Display | स्रोत और scope |
| --- | --- |
| Daily free-model quota | OpenRouter का current-key API response। API वैध मान लौटाए तो उपयोग हुए requests, allowance और शेष requests दिखाता है। |
| Key spending | API द्वारा लौटाए गए key-level usage और spending-limit fields। |
| Daily, weekly और monthly usage | मौजूदा OpenRouter key के लिए API से लौटे period totals। |
| BYOK usage | OpenRouter द्वारा लौटाए जाने पर Bring Your Own Key usage fields। |
| M31A observed RPM | इस M31A process के rolling 60-second window में गिने गए requests; free-model reference value 20 RPM के मुकाबले दिखाए जाते हैं। |
| Server 429 | M31A द्वारा देखा गया नवीनतम OpenRouter rate-limit response; server remaining और limit उपलब्ध हों तो दिखाए जाते हैं। |

**M31A observed RPM केवल इसी process का आँकड़ा है।** यह चल रहे M31A
process द्वारा भेजे गए requests गिनता है। यह आपके OpenRouter account, API
key, अन्य terminal या अन्य applications के सभी requests नहीं मापता।
`20 RPM` display में उपयोग किया गया free-model reference threshold है;
यह account-wide usage आँकड़ा नहीं है।

Daily allowance OpenRouter के current-key response से आता है। M31A लगभग
हर मिनट key data refresh करता है। Daily countdown अगले UTC दिन की सीमा
के अनुसार चलता है।

## उपलब्धता और stale data

इन स्थितियों में quota values के बजाय status दिखाई दे सकता है:

- **OpenRouter key नहीं है:** OpenRouter API key कॉन्फ़िगर होने तक M31A
  key usage query नहीं कर सकता।
- **Custom endpoint:** M31A इस जानकारी के लिए OpenRouter के official
  `https://openrouter.ai/api/v1` endpoint को query करता है। Custom
  OpenAI-compatible endpoint यह OpenRouter-specific quota view उपलब्ध नहीं
  कराता।
- **Quota unavailable:** API response में आवश्यक fields नहीं हैं, response
  invalid है, या उपयोगी snapshot मिलने से पहले request विफल हो गई।
- **Stale:** उपयोगी data मिलने के बाद refresh विफल हुआ। पिछला snapshot
  दिखाई देता रहता है और stale चिह्नित होता है; M31A मनगढ़ंत zero values
  नहीं दिखाता।

कुछ key fields वैकल्पिक हैं। OpenRouter कोई field न लौटाए तो M31A उसे
zero के रूप में नहीं, unavailable के रूप में दिखाता है। API द्वारा लौटाया
गया `null` spending limit बताता है कि कोई spending limit कॉन्फ़िगर नहीं
है; यह उस स्थिति से अलग है जब API field लौटाता ही नहीं।

## Rate-limit responses

OpenRouter rate-limit response लौटाए तो M31A server की जानकारी दर्ज करता
है और key snapshot refresh करता है। Sidebar में observed RPM counter के
साथ server `429` status दिख सकता है। सफल refresh पुराने और reconcile
हो चुके rate-limit status को हटाता है; नया rate-limit response अगले सफल
refresh तक दिखाई देता रहता है।

Quota या rate-limit error मौजूदा request रोक सकता है। कोई दूसरा उपलब्ध
OpenRouter model चुनने के लिए `/model` उपयोग करें, या provider द्वारा
बताई गई retry window के बाद दोबारा प्रयास करें। Sidebar केवल जानकारी देता
है; यह provider allowance नहीं बढ़ाता और provider-side limits को bypass
नहीं करता।

## समस्या निवारण

| लक्षण | क्या जाँचें |
| --- | --- |
| Quota item नहीं दिखता | जाँचें कि OpenRouter active provider है और `ui.sidebar.items` में `openrouter-quota` शामिल है। |
| Key या usage data नहीं है | `/auth` या `OPENROUTER_API_KEY` से OpenRouter API key कॉन्फ़िगर करें। |
| Custom endpoint संदेश | OpenRouter quota endpoint केवल official OpenRouter API base URL के लिए query होता है। |
| Stale या unavailable values | OpenRouter तक network access जाँचें और अगले refresh की प्रतीक्षा करें। अनुपस्थित API fields unavailable ही रहते हैं। |
| Server 429 दिखाई देता है | Provider के rate-limit response और retry guidance का पालन करें; आवश्यकता होने पर `/model` से दूसरा model चुनें। |

संबंधित जानकारी के लिए [Authentication](/hi/getting-started/authentication),
[Settings](/hi/reference/settings) और
[Environment variables](/hi/reference/environment-variables) देखें।
