---
title: Telegram रिमोट असिस्टेंट
description: अपने लोकल वर्कस्टेशन पर चल रहे M31A कोडिंग एजेंट को Telegram से सुरक्षित रूप से नियंत्रित करने का पूरा आर्किटेक्चर, सेटअप, CLI और API संदर्भ।
---

# M31A रिमोट असिस्टेंट

**M31A रिमोट असिस्टेंट** आपके लोकल वर्कस्टेशन पर चल रहे M31A कोडिंग एजेंट के लिए एक वैकल्पिक Telegram रिमोट इंटरफ़ेस है। सभी रिपॉज़िटरी जांच, फ़ाइल संपादन, शेल कमांड, Git ऑपरेशन, सैंडबॉक्सिंग, अप्रूवल पॉलिसी, सेशन स्टोरेज और मॉडल प्रोवाइडर कॉल आपके लोकल वर्कस्टेशन पर ही M31A के ACP रनटाइम (`@m31a/core` और `packages/cli/src/acp/`) में चलते हैं।

Telegram केवल एक प्रमाणित रिमोट UI के रूप में काम करता है — यह कोई अलग एजेंट इंजन नहीं है।

> **यूज़र-होस्टेड मॉडल:** **आप अपना Telegram बॉट और क्लाउड बैकएंड स्वयं चलाते हैं।** M31A आपके कोड या टोकन के लिए कोई साझा SaaS प्रॉक्सी नहीं चलाता। आप **Telegram Serverless (`tgcloud`)** या अपना **Self-Hosted Cloud Relay (`integrations/remote-cloud`)** चुन सकते हैं।

## दो डिप्लॉयमेंट विकल्प

| क्षमता | ट्रैक A: Telegram Serverless (`integrations/telegram-serverless`) | ट्रैक B: Self-Hosted Cloud Relay (`integrations/remote-cloud`) |
| --- | --- | --- |
| **बॉट रनटाइम** | Telegram Serverless आइसोलेटेड V8 + SQLite (`tgcloud`) | आपका अपना VPS, Docker, Fly.io, Cloud Run, या लोकल होस्ट |
| **वर्कस्टेशन कनेक्शन** | इनबाउंड HTTPS (`cloudflared`, Tailscale Funnel, Caddy, Nginx) | `m31a remote connect` से आउटबाउंड WebSocket (`/ws/tunnel`) |
| **फ़ायरवॉल / टनल** | पोर्ट `38470` के लिए HTTPS टनल आवश्यक | किसी इनबाउंड पोर्ट या `cloudflared` के बिना चलता है |
| **नोटिफिकेशन डिलीवरी** | लोकल कीचेन बॉट टोकन से सीधे Bot API | `/ws/tunnel` से होकर रिले सर्वर द्वारा डिलीवरी |

## त्वरित गाइडेड सेटअप (`m31a remote setup`)

```bash
m31a remote setup
```

यह विज़ार्ड स्वचालित रूप से गेटवे सीक्रेट बनाता है, आपका वर्तमान वर्कस्पेस पंजीकृत करता है, `serverless` या `relay` मोड चुनने देता है, और वन-टाइम `/pair` कमांड प्रिंट करता है।

## चार स्वतंत्र क्रेडेंशियल

| क्रेडेंशियल | स्थान | उपयोग |
| --- | --- | --- |
| **M31A प्रोवाइडर API कुंजी** | लोकल env / कीचेन (`NVIDIA_API_KEY` आदि) | `m31a --acp` को LLM प्रोवाइडर से प्रमाणित करता है। |
| **Telegram Bot API टोकन** | ट्रैक A में कीचेन (`telegram-bot-token`); ट्रैक B में रिले `TELEGRAM_BOT_TOKEN` | Telegram Bot API कॉल (`sendMessage`, `editMessageText`, `getUpdates`, `setMyCommands`)। |
| **गेटवे ऑथ सीक्रेट** | कीचेन (`gateway-auth-secret`) + `tgcloud/lib/config.js` | लोकल गेटवे के `/v1/*` रूट्स पर Bearer प्रमाणीकरण। |
| **डिप्लॉय / टनल सीक्रेट** | शेल में `TGCLOUD_TOKEN` (ट्रैक A), या `relay-tunnel-secret` (ट्रैक B) | `npx tgcloud push`/`migrate` या `/ws/tunnel` WebSocket प्रमाणीकरण। |

## सेटअप सारांश

### ट्रैक A (`tgcloud`)

```bash
m31a remote config set-bot-token --bot-token "<botfather-token>"
m31a remote workspaces add m31a ~/Projects/M31A --name "M31A"
m31a remote doctor
m31a remote start
cloudflared tunnel --url http://127.0.0.1:38470
cd integrations/telegram-serverless
cp tgcloud/lib/config.example.js tgcloud/lib/config.js
export TGCLOUD_TOKEN="<tgcloud-token>"
npx tgcloud push && npx tgcloud migrate
m31a remote pair
```

### ट्रैक B (`remote-cloud`)

```bash
cd integrations/remote-cloud
npm install
TELEGRAM_BOT_TOKEN="<botfather-token>" TELEGRAM_POLLING=true npm start

# दूसरे टर्मिनल में अपने प्रोजेक्ट फ़ोल्डर से
m31a remote connect --cloud-url http://127.0.0.1:8787
```

## Gateway CLI और Telegram कमांड

```bash
m31a remote <setup|start|connect|stop|status|pair|workspaces|config|doctor>
```

समर्थित प्राइवेट-चैट कमांड: `/start`, `/help`, `/pair`, `/workspaces`, `/use`, `/task`, `/new`, `/sessions`, `/resume`, `/status`, `/summary`, `/result`, `/cancel`, `/disconnect` — साथ ही `remote-cloud` और `telegram-serverless` दोनों बैकएंड में अनुमति (`ap:a:`, `ap:r:`) और कार्य/सेशन नियंत्रण (`ui:st:`, `ui:can:`, `ui:out:`, `ui:sum:`, `ui:res:`, `ui:status`, `ui:new`, `ui:sessions`) के इनलाइन बटन समर्थित हैं।

## सुरक्षा, विश्वसनीयता और डेटा प्रतिधारण नीति

- **गेटवे लॉक और स्टार्टअप क्रम:** `RemoteGatewayServer` किसी भी कार्य रिकवरी (`markInFlightTasksInterrupted`) या कॉन्फ़िग अपडेट से **पहले** एक्सक्लूसिव `gateway.lock.json` लॉक प्राप्त करता है; स्टार्टअप विफल होने पर केवल अपने `claimId` वाला लॉक ही रिलीज़ किया जाता है।
- **कंकरेंट आइडेंपोटेंसी:** Telegram Serverless SQLite में `processed_updates` एटॉमिक `ON CONFLICT DO NOTHING` क्लेम का उपयोग करता है (`60s` स्टेल रिकवरी सहित), और गेटवे `/v1/pair`, `/v1/sessions`, `/v1/tasks`, `/v1/approvals/:id` रूट `telegramUserId` और पेलोड हैश से बंधे `in_progress` क्लेम का उपयोग करते हैं (इन-फ्लाइट डुप्लिकेट पर `409 Conflict`, विफलता पर क्लेम रिलीज़)।
- **बॉट टोकन और डायग्नोस्टिक्स:** Serverless मोड में आउटबाउंड नोटिफिकेशन और ACP अनुमतियों के लिए `m31a remote setup --mode serverless` में `@BotFather` टोकन अनिवार्य है; Relay मोड में `--cloud-url` अनिवार्य है। `m31a remote doctor` सक्रिय ट्रांसपोर्ट (`api.telegram.org/getMe` या रिले `/health`) और चल रहे गेटवे की आउटबाउंड तत्परता की जांच करता है।
- **फेल-क्लोज़्ड अनुमति:** **Allow once** केवल स्पष्ट ACP `allow_once` विकल्प ही चुनता है (कभी `allow_always` में नहीं बदलता); यदि `allow_once` उपलब्ध न हो या नोटिफिकेशन डिलीवरी विफल हो, तो अनुरोध तुरंत `cancelled` होकर फेल-क्लोज़्ड हो जाता है।
- **Serverless डेटाबेस प्रतिधारण और माइग्रेशन:** `processed_updates` के पूर्ण रिकॉर्ड **24 घंटे** और टर्मिनल `task_refs` **7 दिन** बाद बाउंडेड बैच (`50` पंक्तियाँ) में साफ़ होते हैं; सक्रिय `processing` क्लेम, सक्रिय/लंबित कार्य और सक्रिय सेशन संदर्भ सुरक्षित रहते हैं। अपग्रेड के बाद `npx tgcloud push && npx tgcloud migrate` चलाएँ।
- **CI और लाइव सीमाएँ:** `.github/workflows/ci.yml` का `integrations` जॉब Node 22, 24 और 26 पर दोनों इंटीग्रेशन के स्टैटिक वैलिडेशन और क्रेडेंशियल-मुक्त Vitest परीक्षण चलाता है; वास्तविक Telegram सर्वर डिलीवरी सत्यापन के लिए लाइव `@BotFather` / `TGCLOUD_TOKEN` वातावरण आवश्यक है।

चरण-दर-चरण अभ्यास के लिए देखें [Telegram से M31A रिमोट कंट्रोल ट्यूटोरियल](/hi/tutorials/telegram-remote-assistant) और [CLI संदर्भ](/hi/reference/cli)।
