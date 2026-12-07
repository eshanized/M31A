---
title: Telegram से M31A रिमोट कंट्रोल
description: अपना Telegram बॉट बनाकर लोकल M31A वर्कस्पेस जोड़ने, रिमोट कार्य चलाने, इनलाइन टूल अनुमति देने और सेशन रीस्टोर करने का व्यावहारिक ट्यूटोरियल।
---

# Telegram से M31A रिमोट कंट्रोल

इस ट्यूटोरियल में आप `@BotFather` पर एक Telegram बॉट बनाकर उसे अपने लोकल M31A वर्कस्टेशन से जोड़ेंगे, वर्कस्पेस चुनेंगे, कार्य भेजेंगे, टूल अनुमति कार्ड पर निर्णय देंगे और रीस्टार्ट के बाद सेशन फिर से शुरू करेंगे।

- **समय:** 10 मिनट
- **आवश्यकताएं:** कॉन्फ़िगर किया हुआ M31A और प्रोवाइडर ऑथ, Node.js 20+, और Telegram खाता।

## चरण 1: Telegram में बॉट बनाएं

1. Telegram में **`@BotFather`** को `/newbot` भेजें।
2. बॉट का नाम और यूज़रनेम चुनकर **Bot API टोकन** कॉपी करें।

## चरण 2: वर्कस्पेस जोड़ें और जांचें

```bash
cd ~/Projects/M31A
m31a remote workspaces add m31a . --name "M31A"
m31a remote doctor
```

*(सोर्स चेकआउट में `m31a` के स्थान पर `node bundle/m31a.js` उपयोग करें।)*

## चरण 3: बॉट बैकएंड और गेटवे चालू करें

**टर्मिनल 1 (`integrations/remote-cloud` लॉन्ग-पोलिंग मोड में, बिना ओपन पोर्ट के):**

```bash
cd ~/Projects/M31A/integrations/remote-cloud
npm install
TELEGRAM_BOT_TOKEN="<your-botfather-token>" TELEGRAM_POLLING=true npm start
```

**टर्मिनल 2 (अपने प्रोजेक्ट फ़ोल्डर में):**

```bash
cd ~/Projects/M31A
m31a remote connect --cloud-url http://127.0.0.1:8787
```

*(वैकल्पिक रूप से आप `integrations/telegram-serverless` + `cloudflared` भी उपयोग कर सकते हैं।)*

## चरण 4: पेयर करें और कार्य चलाएं

1. टर्मिनल 2 में दिए गए `https://t.me/<YourBot>?start=pair_...` लिंक को खोलें और प्राइवेट चैट में **Start** दबाएं।
2. `/start` या **📁 Workspaces** बटन से अपना वर्कस्पेस देखें।
3. सीधे कोई भी प्रॉम्प्ट भेजें, जैसे: `Read package.json and list the workspaces.`
4. टूल अनुमति कार्ड आने पर **✅ Allow once** या **🛑 Reject** चुनें।
5. सक्रिय कार्य रोकने के लिए `/cancel`, रिपोर्ट के लिए `/summary` और `/result`, और पुराने सेशन जारी रखने के लिए `/sessions` व `/resume <id>` चलाएं।

## आगे पढ़ें

- [Telegram रिमोट असिस्टेंट संदर्भ](../integrations/telegram-remote-assistant.md)
- [ACP एकीकरण गाइड](../guides/acp.md)
