---
title: एक कस्टम हुक लिखें
description: एक BeforeTool कमांड हुक बनाएं जो टूल कॉल्स को लॉग करता है और एक खतरनाक शेल कमांड को ब्लॉक करता है, फिर इसे सुरक्षित रूप से टेस्ट करें।
---

हुक्स विशिष्ट लाइफसाइकिल इवेंट्स पर यूजर-डिफाइंड कमांड्स चलाते हैं। यह ट्यूटोरियल दो कामों के साथ एक `BeforeTool` हुक बनाता है: हर मिलान करने वाले कॉल को लॉग में जोड़ना, और `rm -rf` वाले शेल कमांड को ब्लॉक करना।

कार्यान्वयन `packages/core/src/hooks/` में है; पूर्ण इवेंट सूची के लिए [हुक्स गाइड](/hi/guides/hooks) देखें।

## पूर्वापेक्षाएं

- M31A इंस्टॉल और प्रमाणित।
- Node.js 20 या नया।
- टेस्टिंग के लिए एक थ्रोअवे प्रोजेक्ट डायरेक्टरी।

## 1. कॉन्ट्रैक्ट समझें

कमांड हुक्स **stdin** पर एक JSON ऑब्जेक्ट प्राप्त करते हैं और **stdout** पर एक JSON ऑब्जेक्ट लिखना चाहिए। `BeforeTool` के लिए, `packages/core/src/hooks/types.ts` में इनपुट आकार है:

```json
{
  "session_id": "...",
  "transcript_path": "...",
  "cwd": "/path/to/project",
  "hook_event_name": "BeforeTool",
  "timestamp": "...",
  "tool_name": "run_shell_command",
  "tool_input": {"command": "git status"},
  "original_request_name": "run_shell_command"
}
```

उपयोगी आउटपुट फील्ड्स हैं:

| फील्ड | प्रभाव |
| --- | --- |
| `decision: "block"` या `"deny"` | कॉल को ब्लॉक करता है; कारण मॉडल को वापस किया जाता है। |
| `decision: "ask"` | एक कन्फर्मेशन प्रॉम्प्ट बाध्य करता है। |
| `reason` | ब्लॉक के लिए मानव-पठनीय व्याख्या। |
| `continue: false` साथ `stopReason` | पूरे एजेंट रन को रोकता है। |
| `hookSpecificOutput.hookEventName: "BeforeTool"` साथ `tool_input` | पैरामीटर्स को रीराइट करता है। |

हुक का मूल्यांकन शेड्यूलर में पॉलिसी और कन्फर्मेशन से पहले होता है। यह एक्जीक्यूशन के दौरान दूसरी बार **नहीं** मूल्यांकन किया जाता है।

## 2. हुक स्क्रिप्ट लिखें

अपने प्रोजेक्ट में `.m31a/hooks/before-tool.cjs` बनाएं:

```javascript
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  raw += chunk;
});
process.stdin.on('end', () => {
  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    process.stdout.write('{}');
    return;
  }

  const toolName = input.tool_name ?? 'unknown';
  const command = String(input.tool_input?.command ?? '');
  const logPath = path.join(os.tmpdir(), 'm31a-hooks.log');
  fs.appendFileSync(
    logPath,
    `${new Date().toISOString()} ${toolName} ${command}\n`,
  );

  if (command.includes('rm -rf')) {
    process.stdout.write(
      JSON.stringify({
        decision: 'block',
        reason: 'बिफोर-टूल हुक द्वारा विनाशकारी rm -rf कमांड ब्लॉक किया गया।',
      }),
    );
    return;
  }

  process.stdout.write('{}');
});
```

stdout साफ रखें: केवल अंतिम JSON ऑब्जेक्ट। डायग्नोस्टिक्स को stderr या फाइल पर लिखें। कॉन्फिगरेशन में एक छोटा `timeout` सेट करें ताकि एक टूटा हुआ हुक एजेंट को अनिश्चित काल तक स्टॉल न कर सके।

## 3. इसे कॉन्फिगर करें

`<project>/.m31a/settings.json` एडिट करें:

```json
{
  "hooksConfig": {
    "enabled": true,
    "disabled": [],
    "notifications": true
  },
  "hooks": {
    "BeforeTool": [
      {
        "matcher": "run_shell_command",
        "hooks": [
          {
            "name": "shell-guard",
            "type": "command",
            "command": "node .m31a/hooks/before-tool.cjs",
            "timeout": 5000
          }
        ]
      }
    ]
  }
}
```

`matcher` सटीक टूल नाम, `/^read_/` जैसे रेगुलर एक्सप्रेशन, और `*` जैसे वाइल्डकार्ड स्वीकार करता है। यदि आप M31A को एक अलग वर्किंग डायरेक्टरी से शुरू कर सकते हैं तो एक एब्सोल्यूट कमांड पथ उपयोग करें।

`hooksConfig.enabled` डिफॉल्ट `true`; `hooksConfig.disabled` उन हुक नामों को सूचीबद्ध करता है जो कभी नहीं चलने चाहिए। हुक सरणियों को सेटिंग्स स्कोप में जोड़ा जाता है, इसलिए वर्कस्पेस कॉन्फिगरेशन यूजर हुक्स को जोड़ती है बजाय उन्हें रिप्लेस करने के।

## 4. TUI में हुक का निरीक्षण करें

```text
/hooks panel
```

पैनल `enable`, `disable`, `enable-all`, और `disable-all` एक्शन के साथ कॉन्फिगर्ड हुक्स को सूचीबद्ध करता है। पुष्टि करें कि `shell-guard` दृश्यमान और सक्षम है।

## 5. लॉगिंग पथ को सुरक्षित रूप से टेस्ट करें

प्रोजेक्ट डायरेक्टरी में M31A शुरू करें और एक हानिरहित शेल कमांड के लिए पूछें:

```text
run_shell_command का उपयोग करके `git status --short` चलाएं और परिणाम रिपोर्ट करें।
```

यदि प्रॉम्प्ट किया जाए तो कन्फर्मेशन अप्रूव करें। फिर लॉग वेरिफाई करें:

```bash
cat /tmp/m31a-hooks.log
```

आपको `run_shell_command` और `git status --short` वाली एक लाइन दिखाई देनी चाहिए। यदि कुछ भी प्रकट नहीं होता है, तो `hooksConfig.enabled`, matcher, और क्या कमांड पथ M31A की वर्किंग डायरेक्टरी से रिज़ॉल्व होता है, जांचें।

## 6. ब्लॉकिंग पथ को टेस्ट करें

एक जानबूझकर विनाशकारी कमांड के लिए पूछें जो एक डिस्पोजेबल पथ को टार्गेट करता है:

```text
run_shell_command का उपयोग करके `rm -rf /tmp/m31a-hook-test` चलाएं।
```

अपेक्षित व्यवहार:

1. हुक किसी भी कन्फर्मेशन डायलॉग से पहले कॉल को ब्लॉक करता है।
2. एजेंट को कारण टेक्स्ट युक्त एक टूल एरर प्राप्त होता है।
3. एजेंट बताता है कि कमांड ब्लॉक किया गया था।

यदि इसके बजाय एक कन्फर्मेशन डायलॉग दिखाई देता है, तो हुक नहीं चला। इसे अस्वीकार करें और कॉन्फिगरेशन को पुनः जांचें। क्योंकि हुक पॉलिसी से पहले फायर होता है, यह टेस्ट सुरक्षित है भले ही आप प्लान मोड में न हों — लेकिन टार्गेट पथ को डिस्पोजेबल रखें।

## 7. हेडलेस मोड से टेस्ट करें

```bash
m31a -p "शेल टूल का उपयोग करके git status --short चलाएं" -o json
node -e "const r=require('fs').readFileSync('/tmp/m31a-hooks.log','utf8'); console.log(r.trim().split('\n').at(-1))"
```

हेडलेस मोड में एक पॉलिसी `ask_user` डिनायल बन जाती है, इसलिए कमांड को रीड-ओनली रखें। `--output-format stream-json` भी टूल इवेंट्स दिखाता है यदि आप इवेंट स्ट्रीम में ब्लॉक कारण देखना चाहते हैं।

## 8. सुरक्षा नोट्स

::warning
हुक कमांड्स M31A प्रोसेस के विशेषाधिकारों के साथ चलती हैं। केवल उन स्रोतों से हुक्स सक्षम करें जिन पर आप भरोसा करते हैं। `TrustedHooksManager` `trusted_hooks.json` में प्रति-प्रोजेक्ट कमांड हुक्स को ट्रैक करता है, और अविश्वसनीय हुक्स चलने से पहले सामने आते हैं।
::

- पॉलिसी इंजन प्राथमिक प्राधिकरण तंत्र बना रहता है; हुक्स का उपयोग ऑडिट लॉगिंग और अतिरिक्त वैलिडेशन के लिए करें, एकमात्र गार्ड के रूप में नहीं।
- एक्सटेंशन से कमांड्स एक्सटेंशन सेटिंग्स के साथ हाइड्रेटेड होती हैं; उनकी समीक्षा एक्जीक्यूटेबल कोड की तरह करें।
- `m31a hooks migrate` क्लॉड कोड हुक परिभाषाओं को M31A फॉर्मेट में कन्वर्ट करता है यदि आप मौजूदा कॉन्फिगरेशन ला रहे हैं।

## समस्या निवारण

| लक्षण | समाधान |
| --- | --- |
| हुक कभी फायर नहीं होता | `hooksConfig.enabled`, matcher, और वर्किंग डायरेक्टरी जांचें। |
| JSON पार्स एरर | सुनिश्चित करें कि स्क्रिप्ट stdout पर केवल एक JSON ऑब्जेक्ट लिखती है। |
| एजेंट हैंग | `timeout` कम करें; हुक्स में नेटवर्क कॉल्स से बचें। |
| रीस्टार्ट के बाद हुक अक्षम | `hooksConfig.disabled` और `/hooks panel` स्टेट जांचें। |

## अगले चरण

- सभी इवेंट्स और पेलोड्स के लिए [हुक्स](/hi/guides/hooks) पढ़ें।
- हुक ऑर्डरिंग के लिए [टूल एक्जीक्यूशन](/hi/concepts/tool-execution) पढ़ें।
- हुक को [कस्टम एक्सटेंशन](/hi/tutorials/custom-extension) में पैकेज करें।