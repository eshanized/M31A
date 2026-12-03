---
title: M31A DevTools inspector
description: Network activity, console logs और sessions देखने के लिए integrated DevTools UI सक्षम करें।
---

M31A में CLI sessions की activity जांचने के लिए integrated developer-tools inspector है। इसमें Network view, Console view, session connection status और JSONL log import/export है। यह local development और troubleshooting के लिए है तथा default रूप से बंद है।

## DevTools सक्षम करें

M31A settings में \`general.devtools\` को \`true\` करें:

\`\`\`json
{
  "general": {
    "devtools": true
  }
}
\`\`\`

Interactive M31A session शुरू करें। CLI local buffer में activity capture आरंभ करता है। DevTools server शुरू/जोड़ने और network transport attach करने के लिए **F12** दबाएं।

Default address \`http://localhost:25417\` है। Service loopback interface (\`127.0.0.1\`) पर bind होती है, इसलिए यह उसी machine के लिए है। DevTools interactive CLI path में initialize होता है; headless \`m31a -p\` run में UI अपने-आप खुलने की अपेक्षा न करें।

## क्या दिखता है

**Network** activity events और request/response जानकारी दिखाता है; उपलब्ध होने पर streamed chunks और duration tracking भी दिखाता है।

**Console** \`log\`, \`warn\`, \`error\`, \`debug\` और \`info\` levels के captured messages दिखाता है।

**Sessions and logs** कई CLI sessions, live connection status, JSONL activity-log import और current-session log export सपोर्ट करता है।

Server का WebSocket ingestion endpoint \`/ws\` और event stream \`/events\` है। ये implementation endpoints हैं; सामान्य users को UI उपयोग करना चाहिए।

## समस्या निवारण

| समस्या | जांचें |
| --- | --- |
| F12 से DevTools नहीं खुलता | \`general.devtools\` true है और session interactive है—यह जांचें। |
| Page load नहीं होता | Port 25417 व्यस्त है या local DevTools reachable है—यह जांचें। |
| Network activity नहीं दिखती | F12 दबाएं; UI खुलने से पहले activity buffer में हो सकती है। |
| दूसरा instance चल रहा है | M31A default port probe करके मौजूदा local instance से जुड़ सकता है। |
| Log साझा करना है | Export log में secrets जांचें। |

Inspector को local machine पर रखें; port को untrusted network में expose न करें। Raw activity log साझा करने से पहले authorization data, URLs, request content और sensitive जानकारी जांचें।

संबंधित: [कॉन्फ़िगरेशन](./configuration.md), [Telemetry](../reference/telemetry.md), [समस्या निवारण](./troubleshooting.md)।
