---
title: CI में M31A चलाएं
description: एक हेडलेस प्रॉम्प्ट, JSON आउटपुट, सीक्रेट हैंडलिंग, और स्पष्ट परिणाम जांच के साथ एक CI कोड-रिव्यू जॉब बनाएं।
---

हेडलेस मोड TUI के बिना एक प्रॉम्प्ट चलाता है और स्क्रिप्ट्स के लिए डिज़ाइन किया गया है। यह ट्यूटोरियल एक CI जॉब बनाता है जो पुल रिक्वेस्ट डिफ को रिव्यू करता है और एक JSON परिणाम उत्सर्जित करता है। मैकेनिक्स [हेडलेस मोड](/hi/guides/headless-mode) में दस्तावेज़ हैं।

## पूर्वापेक्षाएं

- Node.js 22 या नए के साथ एक GitHub Actions रिपॉजिटरी।
- एक रिपॉजिटरी सीक्रेट के रूप में संग्रहीत NVIDIA NIM API की (उदाहरण के लिए `NVIDIA_API_KEY`)।
- M31A एक डिपेंडेंसी के रूप में या बंडल्ड एंट्री पॉइंट के माध्यम से उपलब्ध।

## 1. कमांड को स्थानीय रूप से आज़माएं

```bash
export NVIDIA_API_KEY="nvapi-..."
m31a -p "Review the uncommitted diff for correctness and security issues." \
  --output-format json > review.json
```

`-p/--prompt` नॉन-इंटरैक्टिवली चलता है। प्रॉम्प्ट stdin पर पाइप की गई किसी भी चीज़ से जुड़ा होता है, इसलिए आप इसे स्पष्ट रूप से एक डिफ खिला सकते हैं:

```bash
git diff | m31a -p "Review this diff and list findings by severity." -o json > review.json
```

`-p` को एक पोजिशनल प्रॉम्प्ट या `-i` के साथ नहीं जोड़ा जा सकता।

`packages/core/src/output/json-formatter.ts` द्वारा लिखा गया JSON ऑब्जेक्ट है:

```json
{
  "session_id": "...",
  "response": "...",
  "stats": {},
  "warnings": []
}
```

जब रन विफल होता है तो एक `error` फील्ड जोड़ा जाता है। डायग्नोस्टिक मैसेज JSON मोड में stderr पर जाते हैं ताकि stdout पार्सेबल रहे।

## 2. परिणाम का निरीक्षण करें

```bash
node -e "
const fs=require('node:fs');
const r=JSON.parse(fs.readFileSync('review.json','utf8'));
if (r.error) { console.error(r.error); process.exit(1); }
console.log(r.response);
"
```

यह CI में पुन: उपयोग करने का पैटर्न है: पहले पार्स करें, `error` जांचें, फिर `response` पर कार्य करें। डाउनस्ट्रीम लॉजिक के लिए मानव-पठनीय टेक्स्ट पर भरोसा न करें।

इवेंट-दर-इवेंट स्ट्रीमिंग आउटपुट के लिए, `--output-format stream-json` उपयोग करें। प्रत्येक लाइन एक JSON इवेंट है, जिसमें `status` के साथ `success` या `error` वाला एक अंतिम परिणाम इवेंट शामिल है।

## 3. रन को डिटरमिनिस्टिक बनाएं

प्लान मोड का उपयोग करें ताकि कोई टूल कॉल चेकआउट को मॉडिफाई न कर सके:

```bash
git diff | M31A_TRUST_WORKSPACE=true m31a \
  --approval-mode plan \
  -p "Review this diff. Return a JSON array of findings with severity, file, line, and message." \
  --output-format json > review.json
```

ये सेटिंग्स क्यों:

- `plan` पॉलिसी इंजन के माध्यम से राइट्स और म्यूटेटिंग शेल कमांड को डिनाय करता है।
- कोई भी टूल कॉल जिसे अन्यथा कन्फर्मेशन की आवश्यकता होगी, नॉन-इंटरैक्टिव रन में प्रॉम्प्ट करने के बजाय **डिनायड** होता है।
- `M31A_TRUST_WORKSPACE=true` CI में इंटरैक्टिव ट्रस्ट प्रॉम्प्ट से बचाता है।

मॉडल प्रॉम्प्ट को आउटपुट फॉर्मेट के बारे में सख्त रखें, फिर इसे अपने स्क्रिप्ट में वेरिफाई करें। यदि आपको एजेंट को एक फाइल लिखने की आवश्यकता है, तो इसे एक अलग चरण में स्पष्ट प्रॉम्प्ट और एक राइटेबल डायरेक्टरी के साथ करें।

## 4. GitHub Actions वर्कफ्लो

`.github/workflows/m31a-review.yml` बनाएं:

```yaml
name: M31A review

on:
  pull_request:

permissions:
  contents: read

jobs:
  review:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0

      - uses: actions/setup-node@v4
        with:
          node-version: 20

      - name: Install M31A
        run: npm install -g m31a

      - name: Review diff
        env:
          NVIDIA_API_KEY: ${{ secrets.NVIDIA_API_KEY }}
          M31A_TRUST_WORKSPACE: 'true'
        run: |
          git diff "origin/${{ github.base_ref }}...HEAD" \
            | m31a --approval-mode plan \
                -p "Review this diff. Return a JSON array of findings with severity, file, line, and message." \
                --output-format json > review.json

      - name: Check result
        run: |
          node -e "
          const fs=require('node:fs');
          const r=JSON.parse(fs.readFileSync('review.json','utf8'));
          if (r.error) { console.error(r.error); process.exit(1); }
          console.log(r.response);
          "

      - name: Upload review artifact
        if: always()
        uses: actions/upload-artifact@v4
        with:
          name: m31a-review
          path: review.json
```

यदि आप ग्लोबली इंस्टॉल करना पसंद नहीं करते, तो [हेडलेस मोड](/hi/guides/headless-mode) में दिखाए अनुसार M31A के चेकआउट से `node bundle/m31a.js` चलाएं।

## 5. सीक्रेट्स और रिडैक्शन

- की को GitHub Secrets में स्टोर करें, कभी भी कमिटेड सेटिंग्स फाइल में नहीं।
- की को `M31A.md` में न रखें।
- यदि टूल आउटपुट में एनवायरनमेंट मान शामिल हो सकते हैं तो `security.environmentVariableRedaction.enabled` सक्षम करें।
- संवेदनशील वेरिएबल्स को प्रोजेक्ट कॉन्टेक्स्ट से बाहर रखने के लिए `advanced.excludedEnvVars` उपयोग करें; डिफॉल्ट एक्सक्लूज़न `DEBUG` और `DEBUG_MODE` हैं।
- `--raw-output` से बचें; यह ANSI सैनिटाइज़ेशन को अक्षम करता है। यदि आपको इसका उपयोग करना ही है, तो `--accept-raw-output-risk` वार्निंग को दबा देता है लेकिन जोखिम को नहीं।

## 6. एग्जिट हैंडलिंग

M31A घातक एरर पर नॉन-जीरो प्रोसेस एग्जिट कोड सेट करता है, और JSON मोड में एक `error` फील्ड लिखता है। CI को **दोनों** सिग्नल जांचने चाहिए:

```bash
set -o pipefail
if ! m31a -p "..." -o json > review.json; then
  echo "M31A exited non-zero" >&2
fi
node -e "const r=require('./review.json'); if (r.error) process.exit(1)"
```

`json` और `stream-json` मोड में, स्पष्ट CLI एग्जिट कोड के बिना API एरर `1` के साथ एग्जिट करता है। प्रोवाइडर का एरर कोड या HTTP स्टेटस जानने के लिए `json` मोड में `error.code` देखें।

कैंसिलेशन एग्जिट अलग कोड का उपयोग करते हैं: `SIGINT` के लिए `130`, `SIGTERM` के लिए `143`, और `SIGHUP` के लिए `129`। एक जॉब जो टाइम आउट होता है उसे इन्हें रिव्यू परिणाम के बजाय विफलता के रूप में मानना चाहिए।

## 7. लागत और विश्वसनीयता

`general.maxAttempts` डिफॉल्ट 10 है और मेन-मॉडल प्रयासों को 10 पर कैप करता है। `model.compressionThreshold` डिफॉल्ट `0.5` है; बहुत बड़े डिफ्स के लिए, फुल पैच के बजाय एक समराइज़्ड डिफ पाइप करें। यदि आपके रनर में सख्त स्टेप टाइमआउट हैं तो `model.requestTimeoutMs` सेट करें।

जब आप CI लॉग्स में प्रोग्रेस चाहते हैं तो `stream-json` उपयोग करें; जब आप एक सिंगल आर्टिफैक्ट चाहते हैं तो `json` उपयोग करें। दोनों का वर्णन [CLI रेफरेंस](/hi/reference/cli) में है।

## समस्या निवारण

| लक्षण | समाधान |
| --- | --- |
| खाली stdout | जांचें कि stderr में डायग्नोस्टिक है और की मौजूद है। |
| JSON पार्स विफलता | स्टेप से अन्य stdout राइट्स हटाएं; डायग्नोस्टिक्स stderr पर जाते हैं। |
| कन्फर्मेशन एरर | आप हेडलेस मोड में नहीं हैं, या एक टूल को अप्रूवल की आवश्यकता थी। |
| ट्रस्ट प्रॉम्प्ट | `M31A_TRUST_WORKSPACE=true` या `--skip-trust` सेट करें। |
| टूल डिनायड | नॉन-इंटरैक्टिव मोड में अपेक्षित; प्रॉम्प्ट को संकीर्ण करें या प्लान मोड उपयोग करें। |

## अगले चरण

- सभी आउटपुट फॉर्मेट्स के लिए [हेडलेस मोड](/hi/guides/headless-mode) पढ़ें।
- इंटरैक्टिव वर्जन के लिए [डिफ रिव्यू करें](/hi/tutorials/code-review) पढ़ें।
- CI रन कौन से रिकॉर्ड छोड़ता है, इसके लिए [सेशन स्टोरेज](/hi/concepts/session-storage) पढ़ें।