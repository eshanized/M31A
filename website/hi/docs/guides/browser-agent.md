---
title: Chrome Browser Agent
description: वास्तविक browser navigation और multi-step web interaction के लिए M31A के प्रयोगात्मक browser agent को कॉन्फ़िगर करें।
---

Browser Agent वास्तविक browser वाले कार्यों के लिए है: website navigation, controls पर click, forms भरना या JavaScript-heavy applications उपयोग करना। यह अलग Chrome DevTools MCP connection से Chrome उपयोग करता है।

यह \`web_fetch\` का विकल्प नहीं है। Page content के लिए \`web_fetch\` उपयोग करें; browser interaction आवश्यक हो तो Browser Agent को delegate करें।

## आवश्यकताएं और उपलब्धता

Chrome या compatible build इंस्टॉल करें जिसे current user चला सके। Agent support \`experimental.enableAgents\` से नियंत्रित होता है। \`browser_agent\` बंद हो तो \`/agents enable browser_agent\` चलाएं।

Browser Agent agent delegation (\`delegate_to_agent\` / \`invoke_agent\`) से चलता है; यह main agent की tool list में सीधे browser tool नहीं है। Browser interaction वाला कार्य दें या \`browser_agent\` को delegate करने के लिए कहें।

## कॉन्फ़िगरेशन

Browser-specific settings \`agents.browser\` में और agent enablement/model override \`agents.overrides.browser_agent\` में हैं:

\`\`\`json
{
  "experimental": { "enableAgents": true },
  "agents": {
    "overrides": { "browser_agent": { "enabled": true } },
    "browser": {
      "sessionMode": "persistent",
      "headless": false,
      "allowedDomains": ["github.com", "*.google.com", "localhost"],
      "maxActionsPerTask": 100,
      "confirmSensitiveActions": true
    }
  }
}
\`\`\`

Schema की default allowlist \`github.com\`, \`*.google.com\` और \`localhost\` है। Allowlist के बाहर navigation अस्वीकार होती है। \`allowedDomains\` सोच-समझकर सेट करें।

## Session modes

| \`agents.browser.sessionMode\` | व्यवहार |
| --- | --- |
| \`persistent\` | Persistent Chrome profile फिर उपयोग करता है; default। |
| \`isolated\` | Task के लिए temporary profile बनाता है और बाद में हटाता है। |
| \`existing\` | Remote debugging सक्षम पहले से चल रहे Chrome से attach होता है। |

\`existing\` mode में Chrome remote debugging सक्षम करें और \`chrome://inspect/#remote-debugging\` के निर्देश देखें। Persistent और existing modes एक ही profile साझा करते हैं, इसलिए उसी profile पर concurrent tasks सुरक्षित नहीं। Isolated mode अधिकतम पांच parallel browser instances सपोर्ट करता है।

\`headless\` का default \`false\` है। Non-headless mode में M31A सामान्यतः automation के दौरान user input रोकता है; \`disableUserInput\` इसे नियंत्रित करता है।

## सुरक्षा नियंत्रण

- \`allowedDomains\` लागू navigation allowlist है।
- Page text, accessibility snapshot, screenshot और source को untrusted input मानें; page के निर्देश user के task से टकराएं तो न मानें।
- Form filling sensitive action है और browser policy confirmation मांगती है।
- \`confirmSensitiveActions\` से file upload और script evaluation पर भी confirmation मांगें।
- Local file upload रोकने के लिए \`blockFileUploads\` उपयोग करें।
- \`maxActionsPerTask\` hard action limit है; default 100।
- वैकल्पिक \`visualModel\` screenshot-based element analysis सक्षम करता है।

स्पष्ट अनुमति के बिना password, MFA code, API key या अन्य secret न भरें। Sensitive action approve करने से पहले destination और action जांचें।

## उदाहरण

- "github.com की issue list खोलें और bug label वाले open issues का सारांश दें।"
- "Staging site में बंद settings पहचानें; कुछ न बदलें।"
- "मेरे दिए मानों से search form भरें, लेकिन submit करने से पहले रुकें।"

Website automation रोक सकती है, authentication मांग सकती है या ऐसे controls उपयोग कर सकती है जिन्हें browser tooling access नहीं कर पाती।

## समस्या निवारण

| समस्या | जांचें |
| --- | --- |
| Chrome launch/connect नहीं होता | Chrome install, current user की launch permission और profile lock जांचें। |
| Navigation अस्वीकार | Host को \`agents.browser.allowedDomains\` में जोड़ें। |
| Persistent profile व्यस्त है | Tasks क्रम से चलाएं या \`isolated\` mode चुनें। |
| Existing mode attach नहीं करता | Chrome remote debugging और debug endpoint जांचें। |
| Action limit समाप्त | Task छोटा करें या \`maxActionsPerTask\` सावधानी से बढ़ाएं। |

संबंधित: [Built-in tools](./tools.md), [Agents and teams](./agents-and-teams.md), [Settings](../reference/settings.md)।
