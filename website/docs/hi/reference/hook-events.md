---
title: हुक इवेंट्स
description: हर M31A हुक इवेंट, जब यह फायर होता है, और हुक क्या कर सकते हैं।
---

हुक लाइफसाइकिल इवेंट्स पर इनवोक की जाने वाली कमांड परिभाषाएं हैं। इवेंट एनम `packages/core/src/hooks/types.ts` में परिभाषित है; रनटाइम ऑर्केस्ट्रेशन `hookSystem.ts`, `hookRegistry.ts`, `hookRunner.ts`, और `hookAggregator.ts` में रहता है।

## कॉमन फील्ड्स

हर हुक इनपुट में `session_id`, `transcript_path`, `cwd`, `hook_event_name`, और एक ISO `timestamp` शामिल होता है। कॉमन आउटपुट फील्ड्स हैं `continue`, `stopReason`, `suppressOutput`, `systemMessage`, `decision` (`ask`, `block`, `deny`, `approve`, `allow`), `reason`, और `hookSpecificOutput`।

एग्रीगेशन `block` और `deny` को `ask` पर प्राथमिकता देता है; अन्यथा निर्णय `allow` होता है। `continue: false` एक्जीक्यूशन रोक देता है।

## इवेंट रेफरेंस

| इवेंट | कब फायर होता है | सामान्य उपयोग |
| --- | --- | --- |
| `BeforeTool` | एक टूल एक्जीक्यूट होने से ठीक पहले। | टूल कॉल को वैलिडेट या एनोटेट करें। |
| `AfterTool` | एक टूल रिटर्न होने के बाद। | ऑडिट लॉगिंग, रिजल्ट एनरिचमेंट। |
| `BeforeAgent` | एक एजेंट रन शुरू होने से पहले। | कॉन्टेक्स्ट इंजेक्ट करें या प्रीफ्लाइट चेक्स। |
| `AfterAgent` | एक एजेंट रन पूरा होने के बाद। | सारांश, क्लीनअप। |
| `Notification` | M31A एक यूजर नोटिफिकेशन उत्सर्जित करता है। | नोटिफिकेशन फॉरवर्ड करें। |
| `SessionStart` | एक सेशन बनाया या रिज्यूम किया जाता है। | प्रति-सेशन स्टेट इनिशियलाइज़ करें। |
| `SessionEnd` | एक सेशन समाप्त होता है। | लॉग्स या स्टेट फाइनलाइज़ करें। |
| `PreCompress` | कॉन्टेक्स्ट कॉम्प्रेशन से ठीक पहले। | ट्रांसक्रिप्ट आर्काइव या एनोटेट करें। |
| `BeforeModel` | एक मॉडल रिक्वेस्ट से पहले। | आउटगोइंग रिक्वेस्ट इंस्पेक्ट या रिकॉर्ड करें। |
| `AfterModel` | एक मॉडल रिस्पांस के बाद। | रिस्पॉन्स इंस्पेक्ट या रिकॉर्ड करें। |
| `BeforeToolSelection` | टूल लिस्ट मॉडल को प्रस्तुत होने से पहले। | टूल परिभाषाएं जोड़ें, हटाएं, या मॉडिफाई करें। |

## कॉन्फिगरेशन शेप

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
            "name": "shell-audit",
            "type": "command",
            "command": "tee -a .m31a/shell-audit.log >/dev/null",
            "timeout": 5000
          }
        ]
      }
    ]
  }
}
```

`matcher` एक सटीक टूल नाम, `/^read_/` जैसा रेगुलर एक्सप्रेशन, या `*` स्वीकार करता है। प्रत्येक हुक का एक यूनिक `name`, `type: "command"`, एक शेल `command`, एक वैकल्पिक `description`, और मिलीसेकंड में एक वैकल्पिक `timeout` होता है। हुक कमांड्स STDIN पर JSON प्राप्त करती हैं और STDOUT पर JSON उत्सर्जित करने की अपेक्षा की जाती है।

`hooksConfig.enabled` डिफॉल्ट `true`; `hooksConfig.disabled` उन हुक नामों को सूचीबद्ध करता है जो नहीं चलने चाहिए। `hooksConfig` में नॉन-इवेंट फील्ड्स `enabled`, `disabled`, और `notifications` हैं।

### इवेंट-स्पेसिफिक पेलोड्स

| इवेंट | अतिरिक्त इनपुट | उल्लेखनीय आउटपुट |
| --- | --- | --- |
| `BeforeTool` | `tool_name`, `tool_input`, वैकल्पिक `mcp_context` | रिप्लेसमेंट `tool_input`; ब्लॉक या आस्क। |
| `AfterTool` | `llmContent`, `returnDisplay`, `error` के साथ `tool_response` | `additionalContext`, `tailToolCallRequest`। |
| `BeforeAgent` | `prompt` | `additionalContext`। |
| `Notification` | `notification_type`, `message`, `details` | `suppressOutput`, `systemMessage`। |
| `AfterAgent` | `prompt`, `prompt_response`, `stop_hook_active` | `clearContext` चैट रीसेट करता है। |
| `SessionStart` | `source` `startup`, `resume`, या `clear` का | `additionalContext`। |
| `SessionEnd` | `reason` `exit`, `clear`, `logout`, `prompt_input_exit`, `other` का | केवल कॉमन आउटपुट। |
| `PreCompress` | `trigger` `manual` या `auto` का | `suppressOutput`, `systemMessage`। |
| `BeforeModel` | `model`, `messages`, `config`, `toolConfig` के साथ `llm_request` | पार्शियल `llm_request` मर्ज या सिंथेटिक `llm_response`। |
| `AfterModel` | `llm_request`, `llm_response` | रिप्लेसमेंट `llm_response`। |
| `BeforeToolSelection` | `llm_request` | `mode` और `allowedFunctionNames` के साथ `toolConfig`। |

### इवेंट्स मॉडिफाई करना

ये वे एकमात्र इवेंट हैं जिनका आउटपुट आगे क्या होता है उसे बदल सकता है: `BeforeToolHookOutput` और `BeforeToolSelectionHookOutput` टूल-स्पेसिफिक मॉडिफिकेशन ले जाते हैं। अन्य इवेंट्स ऑब्जर्वेशनल हैं।

## मैनेजमेंट

```bash
m31a hooks migrate
```

`/hooks panel` (एलायस `list`, `show`) TUI में हुक्स प्रदर्शित करता है; `enable`, `disable`, `enable-all`, और `disable-all` उनकी स्थिति बदलते हैं।

## सुरक्षा

हुक कमांड्स M31A प्रोसेस के विशेषाधिकारों के साथ चलती हैं। उनकी समीक्षा किसी अन्य एक्जीक्यूटेबल कोड की तरह करें, टाइमआउट्स सेट करें, और उनके आउटपुट से सीक्रेट्स बाहर रखें।

## अगले चरण

वर्क्ड उदाहरण के लिए [हुक्स](../guides/hooks.md) और एक बनाने के लिए [हुक्स ट्यूटोरियल](../tutorials/custom-hook.md) देखें।