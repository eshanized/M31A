---
title: डेवलपमेंट सेटअप
description: M31A को सोर्स से क्लोन, बिल्ड, रन, और डिबग करें।
---

## पूर्वापेक्षाएं

- **Node.js** `>=22.0.0` (रिपॉजिटरी `.nvmrc` में `22` पिन करती है)।
- **Git**।
- वैकल्पिक: कंटेनर सैंडबॉक्सिंग के लिए Docker या Podman; सैंडबॉक्स प्रोवाइडर केवल तभी आवश्यक है जब आप `M31A_SANDBOX` सक्षम करते हैं।

## क्लोन और इंस्टॉल

```bash
git clone https://github.com/eshanized/M31A.git
cd M31A
npm install
```

## बिल्ड और रन

```bash
npm run build          # सभी वर्कस्पेस कंपाइल करें
npm start              # डेवलपमेंट मोड में CLI चलाएं
npm run start:prod     # प्रोडक्शन-मोड लॉन्च
npm run debug          # node --inspect-brk, डिबगर अटैच होने तक रुकें
npm run bundle         # bundle/m31a.js उत्पन्न करें
```

`npm run build:all` सैंडबॉक्स कंटेनर इमेज भी बनाता है। सामान्य डेवलपमेंट के लिए इसकी आवश्यकता नहीं है।

## रिपॉजिटरी स्क्रिप्ट्स

| स्क्रिप्ट | उद्देश्य |
| --- | --- |
| `npm run format` | Prettier फॉर्मेटिंग। |
| `npm run lint` | ESLight शून्य वार्निंग के साथ। |
| `npm run typecheck` | TypeScript प्रोजेक्ट चेक्स। |
| `npm run preflight` | क्लीन, इंस्टॉल, फॉर्मेट, बिल्ड, लिंट, टाइपचेक, और टेस्ट। |
| `npm run clean` | जनरेटेड आर्टिफैक्ट्स हटाएं। |
| `npm run schema:settings` | सेटिंग्स JSON स्कीमा रीजनरेट करें। |
| `npm run docs:settings` | सेटिंग्स डॉक्यूमेंटेशन सेक्शन रीजनरेट करें। |
| `npm run docs:keybindings` | कीबाइंडिंग डॉक्यूमेंटेशन रीजनरेट करें। |
| `npm run branches:purge` | पुरानी local और remote ब्रांच हटाएँ (`master`/`main` सुरक्षित); `--dry-run` समर्थित। |

टेस्ट कमांड्स के लिए [टेस्टिंग](/hi/contributing/testing) देखें।

## डिबगिंग

### VS Code

`F5` लॉन्च कॉन्फिगरेशन उपयोग करें, या `npm run debug` शुरू करें और "Attach" कॉन्फिगरेशन से अटैच करें। प्रोसेस तब तक रुकता है जब तक डिबगर कनेक्ट न हो।

### Chrome DevTools

`npm run debug` चलाएं, फिर `chrome://inspect` खोलें।

### React DevTools

```bash
DEV=true npm start
npx react-devtools@6
```

CLI React DevTools वर्जन 6 से कनेक्ट होती है।

### सैंडबॉक्स के अंदर डिबग करें

```bash
DEBUG=1 m31a
```

ध्यान दें कि प्रोजेक्ट `.env` फाइल में `DEBUG=true` डिफॉल्ट रूप से बाहर रखा जाता है; M31A-विशिष्ट डिबग सेटिंग्स के लिए `.m31a/.env` उपयोग करें।

## प्री-कमिट वर्कफ्लो

Husky और lint-staged कॉन्फिगर्ड हैं। एक सख्त लोकल गेट इंस्टॉल करने के लिए, रूट `CONTRIBUTING.md` में प्री-कमिट हुक गाइडेंस देखें। पुल रिक्वेस्ट खोलने से पहले हमेशा `npm run preflight` चलाएं।

## कोड कन्वेंशन्स

- Conventional Commits फॉलो करें, उदाहरण `feat(cli): add --json flag`।
- इम्पोर्ट्स को प्रत्येक वर्कस्पेस पैकेज के भीतर स्कोप्ड रखें (ESLint द्वारा लागू)।
- सोर्स फाइलें प्रति-फाइल लाइसेंस हेडर्स नहीं रखतीं; प्रोजेक्ट MIT लाइसेंस्ड है।
- AI-असिस्टेड डेवलपमेंट कन्वेंशन्स के लिए रूट `M31A.md` देखें।
- हर पुल रिक्वेस्ट को इश्यू से लिंक करें; चेंजेस छोटे और फोकस्ड रखें।

## अगले चरण

- [टेस्टिंग](/hi/contributing/testing)
- [डॉक्यूमेंटेशन योगदान](/hi/contributing/documentation)