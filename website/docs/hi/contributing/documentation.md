---
title: डॉक्यूमेंटेशन योगदान
description: M31A डॉक्यूमेंटेशन साइट और जनरेटेड रेफरेंस सामग्री को कैसे मेंटेन करें।
---

डॉक्यूमेंटेशन प्रोडक्ट का हिस्सा है। यदि कोई परिवर्तन यूजर-फेसिंग फ्लैग, कमांड, सेटिंग, या व्यवहार को बदलता है, तो उसी पुल रिक्वेस्ट में इन डॉक्स को अपडेट करें।

## डॉक्यूमेंटेशन साइट

पब्लिश्ड साइट `website/` में एक **VitePress 1** प्रोजेक्ट है:

```text
website/
├── index.md              # लैंडिंग पेज (layout: home)
├── docs/                 # मार्कडाउन डॉक्यूमेंटेशन
│   ├── index.md          # /docs/ लैंडिंग पेज
│   ├── concepts/
│   ├── tutorials/
│   ├── getting-started/
│   ├── guides/
│   ├── reference/
│   └── contributing/
├── .vitepress/
│   ├── config.mjs        # साइट कॉन्फिग, नेव, साइडबार, सर्च
│   ├── theme/            # कस्टम थीम, CSS, Vue कंपोनेंट्स
│   └── public/           # लोगो, फेविकॉन, सोशल कार्ड, .nojekyll
├── package.json
└── package-lock.json
```

लोकली प्रीव्यू करें:

```bash
cd website
npm install
npm run dev
```

स्टेटिक साइट बनाएं:

```bash
npm run build      # website/.vitepress/dist
npm run preview
```

VitePress डेड इंटरनल लिंक्स पर बिल्ड फेल करता है, इसलिए पुल रिक्वेस्ट खोलने से पहले लोकली वेरिफाई करें।

## पेज जोड़ना या एडिट करना

1. `website/docs/` के तहत एक मार्कडाउन फाइल बनाएं या एडिट करें।
2. `title` और `description` के साथ फ्रंट मैटर जोड़ें।
3. `.vitepress/config.mjs` में `themeConfig.sidebar` में इसके रूट का उपयोग करके पेज रजिस्टर करें (उदाहरण `/docs/reference/tools`)।
4. डॉक्स के बीच रिलेटिव `.md` लिंक्स उपयोग करें; VitePress इन्हें सही URLs में रीराइट करता है और `/M31A/` बेस ऑटोमैटिकली प्रीपेंड करता है।
5. हेडिंग्स को सेंटेंस केस में रखें, सेकंड पर्सन में लिखें, और वर्किंग उदाहरण शामिल करें।

विजुअल सिस्टम `.vitepress/theme/custom.css` में रहता है। पुन: प्रयोज्य Vue कंपोनेंट्स `.vitepress/theme/components/` में हैं और `.vitepress/theme/index.js` में ग्लोबली रजिस्टर्ड हैं। इंडेक्स पेजेस पर `<DocCards />` और होम पेज पर `<TerminalShowcase />` उपयोग करें।

## डिप्लॉयमेंट

`.github/workflows/docs.yml` `master` पर पुश होने पर बिल्ड करता है जो `website/` को छूते हैं और `actions/upload-pages-artifact` और `actions/deploy-pages` के माध्यम से `.vitepress/dist` डिप्लॉय करता है। पुल रिक्वेस्ट्स डिप्लॉय किए बिना बिल्ड को वैलिडेट करती हैं।

साइट `https://eshanized.is-a.dev/M31A/` पर पब्लिश्ड है (`eshanized.github.io/M31A/` URL वहां रीडायरेक्ट करता है)। रिपॉजिटरी Pages सेटिंग्स **GitHub Actions** को पब्लिशिंग सोर्स के रूप में उपयोग करती हैं। वर्कफ्लो एक्शन्स रिपॉजिटरी पॉलिसी द्वारा कमिट SHAs पर पिन किए गए हैं।

## जनरेटेड डॉक्यूमेंटेशन

रिपॉजिटरी रूट में स्क्रिप्ट्स हैं जो सोर्स ऑफ ट्रुथ से रेफरेंस मटीरियल जनरेट करती हैं:

| कमांड | आउटपुट |
| --- | --- |
| `npm run schema:settings` | `schemas/settings.schema.json` |
| `npm run docs:settings` | `docs/reference/configuration.md` और `docs/cli/settings.md` में सेटिंग्स सेक्शन (जब वे फाइलें मौजूद हों) |
| `npm run docs:keybindings` | `docs/reference/keyboard-shortcuts.md` में शॉर्टकट टेबल (जब फाइल मौजूद हो) |

ये स्क्रिप्ट्स केवल `<!-- SETTINGS-AUTOGEN:START -->` और `<!-- SETTINGS-AUTOGEN:END -->` जैसे मार्कर कमेंट्स के बीच लिखती हैं, और उन फाइलों को छोड़ देती हैं जो मौजूद नहीं हैं। जनरेटेड कंटेंट करंट है या नहीं वेरिफाई करने के लिए `--check` उपयोग करें। जब कोई सेटिंग या कीबाइंडिंग बदलती है, तो इस साइट में संबंधित पेज को भी अपडेट करें।

## रूट डॉक्यूमेंटेशन फाइलें

रिपॉजिटरी रूट `README.md`, `CONTRIBUTING.md`, `ROADMAP.md`, `SECURITY.md`, और `M31A.md` रखता है। जब प्रोडक्ट व्यवहार बदलता है तो उन्हें सिंक में रखें।

## स्टाइल गाइड

- हेडिंग्स के लिए सेंटेंस केस और प्रेजेंट टेंस उपयोग करें।
- रीडर को "आप" के रूप में संबोधित करें।
- पैराग्राफ्स छोटे रखें और परिणाम से शुरू करें (BLUF)।
- कोड फेंस को भाषा के साथ टैग करें (`bash`, `json`, `text`)।
- VitePress कॉलआउट्स (`::: note`, `::: tip`, `::: warning`) का संयम से उपयोग करें।
- कमिट करने से पहले हर कमांड उदाहरण टेस्ट करें।

## सबमिट करने से पहले

```bash
cd website && npm run build
cd .. && npm run preflight
```

## अगले चरण

[डेवलपमेंट](./development.md) और [टेस्टिंग](./testing.md) देखें।