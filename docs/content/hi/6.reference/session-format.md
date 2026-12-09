---
title: सेशन फाइल फॉर्मेट
description: JSONL कन्वर्सेशन रिकॉर्ड संरचना, मैसेज टाइप्स, चेकपॉइंट्स, पैचेज, और स्टोरेज पथ।
---

M31A बातचीत को JSONL फाइलों के रूप में स्टोर करता है जिन्हें `packages/core/src/services/chatRecordingService.ts` द्वारा मैनेज किया जाता है। टाइप्स `chatRecordingTypes.ts` में परिभाषित हैं।

## स्टोरेज लेआउट

मेन सेशन्स प्रोजेक्ट टेम्प डायरेक्टरी के तहत `chats/` में रहते हैं:

```text
<temp>/<project-id>/chats/session-<YYYY-MM-DDTHH-MM>-<session-id-prefix>.jsonl
```

सबएजेंट सेशन्स `<chats>/<parent-session-id>/` के तहत नेस्टेड होते हैं और सैनिटाइज़्ड सेशन id प्लस `.jsonl` से नामित होते हैं। फाइलनाम टकराव को `-1`, `-2`, आदि मिलते हैं। लेगेसी `.json` फाइलें लोड पर `.jsonl` में नॉर्मलाइज़ हो जाती हैं।

## एनवेलप

पहली लाइन मेटाडेटा है; प्रत्येक बाद की लाइन एक मैसेज या कंट्रोल रिकॉर्ड है। लिखना केवल-एपेंड है, प्रति लाइन एक JSON ऑब्जेक्ट प्लस एक न्यूलाइन।

```json
{
  "sessionId": "8f1c...",
  "projectHash": "....",
  "startTime": "2026-11-30T10:00:00.000Z",
  "lastUpdated": "2026-11-30T10:05:00.000Z",
  "messages": [],
  "summary": "optional summary",
  "directories": [],
  "kind": "main"
}
```

`kind` `main` या `subagent` है। History V2 सेशन्स में `history` ऑब्जेक्ट ब्रांच पहचान और user organization fields रख सकता है: `pinned`, `archived`, `tags`, और `branch`। `branch` में `version: 2`, `conversationId`, `branchId`, `name`, `parentBranchId`, और `forkedFromMessageId` होते हैं। पुराने सेशन्स में यह field न हो तब भी वे standalone root conversation के रूप में लोड होते हैं। वैकल्पिक `memoryScratchpad` में `version: 1` होता है और इसमें `workflowSummary`, `toolSequence`, `touchedPaths`, और `validationStatus` `passed`, `failed`, या `unknown` का हो सकता है।

## मैसेज रिकॉर्ड्स

| फील्ड | अर्थ |
| --- | --- |
| `id` | मैसेज के लिए UUID। |
| `timestamp` | ISO टाइमस्टैम्प। |
| `content` | संरचित कंटेंट पार्ट्स। |
| `displayContent` | वैकल्पिक प्रेजेंटेशन फॉर्म। |
| `type` | `user`, `info`, `error`, `warning`, या `m31a`। |

एक `m31a` मैसेज `toolCalls`, `thoughts`, `tokens`, और `model` जोड़ सकता है। `tokens` में `input`, `output`, `cached`, `total`, और वैकल्पिक `thoughts` और `tool` काउंट्स होते हैं।

एक टूल कॉल रिकॉर्ड में `id`, `name`, `args`, `result`, `status`, `timestamp`, और वैकल्पिक `agentId`, `displayName`, `description`, `resultDisplay`, और `renderOutputAsMarkdown` होते हैं।

## कंट्रोल रिकॉर्ड्स

| रिकॉर्ड | प्रभाव |
| --- | --- |
| `{ "$rewindTo": "<messageId>" }` | उस id से आगे के मैसेजेस को ट्रंकेट करें। |
| `{ "$patch": { ... } }` | कंटेंट, टूल-कॉल, ऑर्डरिंग, या रिमूवल पैच लागू करें। |
| `{ "$set": { ... } }` | मेटाडेटा अपडेट करें। लेगेसी फुल-हिस्ट्री चेकपॉइंट्स द्वारा भी उपयोग किया जाता है। |
| `{ "$historyEvent": { ... } }` | ब्रांच बनाने या सेशन मेटाडेटा बदलने का typed History V2 event जोड़ें। |
| `{ "$assistantDelta": { ... } }` | चल रहे असिस्टेंट टर्न में बैच किया गया दृश्यमान टेक्स्ट जोड़ें (`id`, `attemptId`, मोनोटोनिक `seq`, `text`, `timestamp`)। |
| `{ "$assistantTurn": { ... } }` | असिस्टेंट टर्न प्रयास का लाइफसाइकिल बदलाव रिकॉर्ड करें (स्टेटस, प्रयास इंडेक्स, मॉडल, प्रॉम्प्ट, टाइमस्टैम्प, वैकल्पिक एरर)। |
| `sessionId` और `projectHash` वाला रिकॉर्ड | पार्शियल मेटाडेटा अपडेट। |

`$patch` `id`, `content`, `toolCalls`, `updates`, `removeIds`, और `orderIds` निर्दिष्ट कर सकता है। नया `/rewind` स्रोत सेशन को `$rewindTo` से छोटा नहीं करता; यह एक अलग ब्रांच बनाता है। पुराने `$rewindTo` रिकॉर्ड अब भी पढ़े जाते हैं। `$historyEvent` में `branch.created` और `session.metadata.updated` events होते हैं; ये model input का हिस्सा नहीं हैं।

## लिमिट्स और रिकवरी

- इन-मेमोरी हिस्ट्री विंडो 50 मैसेजेस पर कैप्ड है।
- टूल आउटपुट प्रति रिकॉर्ड 50 KiB पर कैप्ड है।
- रिकवरी `.tmp-<pid>` फाइल के माध्यम से एटॉमिकली फाइलों को रीराइट करती है और रीनेम करती है। अनरीडेबल फाइलें `.unreadable-<timestamp>` के रूप में संरक्षित होती हैं।
- अमान्य या कटी हुई अलग पंक्तियाँ (जैसे आंशिक रूप से लिखा अंतिम डेल्टा) छोड़ दी जाती हैं; पहले के सभी वैध रिकॉर्ड संरक्षित रहते हैं।
- कोई सेशन खोलने पर जर्नल के अंत में अभी भी `streaming` स्थिति वाला प्रयास ठीक एक बार `interrupted` चिह्नित होता है। बाधित टूल्स को स्वचालित रूप से दोबारा नहीं चलाया जाता।

## सेशन्स के साथ काम करना

```bash
m31a --list-sessions
m31a --resume latest
m31a --session-file /path/to/session.jsonl
m31a --delete-session 3
```

TUI में: `/chat list`, `/chat checkpoints`, `/rewind`, `/restore`, और `/export-session`। [सेशन्स और कॉन्टेक्स्ट](/hi/guides/sessions-and-context) देखें।

## सावधानी

सेशन फाइलों में प्रॉम्प्ट्स, फाइल कंटेंट्स, और टूल आउटपुट हो सकते हैं। इश्यूज या पुल रिक्वेस्ट्स में शेयर करने से पहले सीक्रेट्स रिडैक्ट करें। [रनबुक](/hi/reference/runbook) देखें।

## अगले चरण

रिटेंशन कॉन्फिगरेशन के लिए [सेशन स्टोरेज](/hi/concepts/session-storage) और [सेटिंग्स](/hi/reference/settings) देखें।