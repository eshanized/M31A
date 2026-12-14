---
title: डॉक्यूमेंटेशन योगदान
description: M31A Docus डॉक्यूमेंटेशन साइट और जनरेटेड रेफरेंस सामग्री को कैसे मेंटेन करें।
---

डॉक्यूमेंटेशन प्रोडक्ट का हिस्सा है। यदि कोई परिवर्तन यूजर-फेसिंग फ्लैग, कमांड, सेटिंग, या व्यवहार को बदलता है, तो उसी पुल रिक्वेस्ट में इन डॉक्स को अपडेट करें।

## डॉक्यूमेंटेशन साइट

पब्लिश्ड साइट `docs/` में एक **Docus** (Nuxt 4 + Nuxt Content) प्रोजेक्ट है:

```text
docs/
├── nuxt.config.ts            # Nuxt / Docus / i18n / baseURL कॉन्फिग
├── app/
│   ├── app.config.ts         # हेडर, GitHub लिंक, TOC, थीम रंग
│   ├── app.css               # डिज़ाइन टोकन, भारतीय भाषा फ़ॉन्ट्स, लैंडिंग स्टाइल
│   └── components/content/   # DocCards.vue, TerminalShowcase.vue
├── content/
│   ├── en/                   # अंग्रेज़ी लैंडिंग और डॉक्यूमेंटेशन
│   ├── bn/                   # बंगाली लैंडिंग और डॉक्यूमेंटेशन
│   └── hi/                   # हिंदी लैंडिंग और डॉक्यूमेंटेशन
├── public/                   # लोगो, फेविकॉन, सोशल कार्ड, .nojekyll
├── scripts/
│   └── check-docs.mjs        # लोकेल पैरिटी और रूट वैलिडेशन
├── package.json
└── package-lock.json
```

लोकली प्रीव्यू करें:

```bash
cd docs
npm install
npm run dev
```

स्टेटिक साइट बनाएं:

```bash
npm run check:docs
npm run generate   # docs/.output/public
npm run preview
```

`npm run check:docs` अंग्रेज़ी (`en`), बंगाली (`bn`) और हिंदी (`hi`) के फ़ाइल-पाथ parity, non-empty front matter और page content, `.navigation.yml` मेटाडेटा, balanced code fences और आंतरिक Docus/relative Markdown links की जाँच करता है। यदि अनुवादित page का पूरा body अंग्रेज़ी जैसा है तो यह manual review के लिए flag करता है; यह अनुवाद की गुणवत्ता स्वयं नहीं जाँच सकता।

## पेज जोड़ना या एडिट करना

1. `docs/content/en/` (और `docs/content/bn/` व `docs/content/hi/`) के तहत एक मार्कडाउन फाइल बनाएं या एडिट करें।
2. `title` और `description` के साथ फ्रंट मैटर जोड़ें।
3. `.navigation.yml` (`title` और `icon`) के साथ नंबरयुक्त सेक्शन फ़ोल्डरों में पेज व्यवस्थित करें।
4. बिना फाइल एक्सटेंशन के लोकेल-प्रीफिक्स्ड Docus रूट लिंक्स उपयोग करें (उदाहरण `/hi/reference/tools`)।
5. हेडिंग्स को सेंटेंस केस में रखें, सेकंड पर्सन में लिखें, और वर्किंग उदाहरण शामिल करें।

विजुअल सिस्टम `app/app.css` और `app/app.config.ts` में रहता है। पुन: प्रयोज्य MDC कंपोनेंट्स `app/components/content/` में हैं। इंडेक्स पेजेस पर `:doc-cards` और होम पेज पर `:terminal-showcase` उपयोग करें।

## डिप्लॉयमेंट

`.github/workflows/docs.yml` `master` पर पुश होने पर बिल्ड करता है जो `docs/` को छूते हैं और `actions/upload-pages-artifact` और `actions/deploy-pages` के माध्यम से `docs/.output/public` डिप्लॉय करता है। पुल रिक्वेस्ट्स डिप्लॉय किए बिना बिल्ड को वैलिडेट करती हैं।

साइट `https://eshanized.is-a.dev/M31A/` पर पब्लिश्ड है (`eshanized.github.io/M31A/` URL वहां रीडायरेक्ट करता है)। रिपॉजिटरी Pages सेटिंग्स **GitHub Actions** को पब्लिशिंग सोर्स के रूप में उपयोग करती हैं। वर्कफ्लो एक्शन्स रिपॉजिटरी पॉलिसी द्वारा कमिट SHAs पर पिन किए गए हैं।

## जनरेटेड डॉक्यूमेंटेशन

रिपॉजिटरी रूट में स्क्रिप्ट्स हैं जो सोर्स ऑफ ट्रुथ से रेफरेंस मटीरियल जनरेट करती हैं:

| कमांड | आउटपुट |
| --- | --- |
| `npm run schema:settings` | `schemas/settings.schema.json` |
| `npm run docs:settings` | अंग्रेज़ी, बंगाली और हिंदी Settings references की `docs/content/<locale>/6.reference/settings.md` फ़ाइलों में generated setting-key index |
| `npm run docs:keybindings` | `docs/content/en/4.guides/keybindings.md` में generated default shortcut tables; source keybindings बदलने पर बंगाली और हिंदी tables भी अपडेट करें |

ये स्क्रिप्ट्स केवल `<!-- SETTINGS-AUTOGEN:START -->` और `<!-- SETTINGS-AUTOGEN:END -->` जैसे मार्कर कमेंट्स के बीच लिखती हैं, और उन फाइलों को छोड़ देती हैं जो मौजूद नहीं हैं। जनरेटेड कंटेंट करंट है या नहीं वेरिफाई करने के लिए `--check` उपयोग करें। जब कोई सेटिंग या कीबाइंडिंग बदलती है, तो इस साइट में संबंधित पेज को भी अपडेट करें।

## रूट डॉक्यूमेंटेशन फाइलें

रिपॉजिटरी रूट `README.md`, `CONTRIBUTING.md`, `ROADMAP.md`, `SECURITY.md`, और `M31A.md` रखता है। जब प्रोडक्ट व्यवहार बदलता है तो उन्हें सिंक में रखें।

## स्टाइल गाइड

- हेडिंग्स के लिए सेंटेंस केस और प्रेजेंट टेंस उपयोग करें।
- रीडर को "आप" के रूप में संबोधित करें।
- पैराग्राफ्स छोटे रखें और परिणाम से शुरू करें (BLUF)।
- कोड फेंस को भाषा के साथ टैग करें (`bash`, `json`, `text`)।
- Docus कॉलआउट्स (`::note`, `::tip`, `::warning`) का संयम से उपयोग करें।
- कमिट करने से पहले हर कमांड उदाहरण टेस्ट करें।

## सबमिट करने से पहले

```bash
cd docs && npm run check:docs && npm run generate
cd .. && npm run preflight
```

## अगले चरण

[डेवलपमेंट](/hi/contributing/development) और [टेस्टिंग](/hi/contributing/testing) देखें।
