---
title: बिल्ट-इन टूल्स
description: M31A एजेंट के लिए उपलब्ध बिल्ट-इन टूल सरफेस और टूल्स कैसे खोजे जाते हैं।
---

टूल्स वे प्रिमिटिव्स हैं जिनका उपयोग एजेंट वर्कस्पेस को इंस्पेक्ट और बदलने के लिए करता है। बिल्ट-इन टूल नाम `packages/core/src/tools/definitions/base-declarations.ts` और `packages/core/src/tools/tool-names.ts` में घोषित हैं।

## फाइलसिस्टम और सर्च

| टूल नाम | उद्देश्य |
| --- | --- |
| `list_directory` | फाइलों और डायरेक्टरीज़ को लिस्ट करें। |
| `glob` | ग्लोब पैटर्न द्वारा फाइलें खोजें। |
| `grep_search` | ripgrep (या फॉलबैक मैचर) से फाइल कंटेंट सर्च करें। |
| `read_file` | एक फाइल पढ़ें, वैकल्पिक रूप से लाइन रेंज के साथ। |
| `read_many_files` | एक कॉल में कई फाइलें पढ़ें। |
| `write_file` | एक फाइल बनाएं या ओवरराइट करें। |
| `replace` | एक फाइल में टेक्स्ट रिप्लेस करें। |
| `apply_patch` | संरचित मल्टी-फाइल पैच लागू करें। |

## शेल और बैकग्राउंड प्रोसेस

| टूल नाम | उद्देश्य |
| --- | --- |
| `run_shell_command` | एक शेल कमांड एक्जीक्यूट करें। |
| `list_background_processes` | चल रहे बैकग्राउंड शेल्स को गिनें। |
| `read_background_output` | बैकग्राउंड शेल से आउटपुट पढ़ें। |
| `execute` | कम्पोजिट ऑपरेशन के लिए कोडमोड एक्जीक्यूशन टूल। |

शेल व्यवहार `tools.shell` के माध्यम से कॉन्फिगरेबल है: `enableInteractiveShell` (node-pty), `pager`, `showColor`, `inactivityTimeout`, `backgroundCompletionBehavior`, और `enableShellOutputEfficiency`।

## वेब और एक्सटर्नल कॉन्टेक्स्ट

| टूल नाम | उद्देश्य |
| --- | --- |
| `web_search` | वेब सर्च। |
| `web_fetch` | एक URL फेच और सारांशित करें। |
| `session_search` | पिछले लोकल सेशन सर्च करें। |
| `get_internal_docs` | जब डॉक्स रूट उपलब्ध हो तो M31A की अपनी बंडल्ड डॉक्यूमेंटेशन पढ़ें। |

`get_internal_docs` `docs/sidebar.json` की तलाश करके डॉक्यूमेंटेशन रूट का पता लगाता है और एजेंट को मार्कडाउन फाइलें सर्व करता है।

## प्लानिंग और कोऑर्डिनेशन

| टूल नाम | उद्देश्य |
| --- | --- |
| `enter_plan_mode` / `exit_plan_mode` | प्लान मोड ऑन और ऑफ स्विच करें। |
| `write_todos` | एक संरचित टास्क लिस्ट मेंटेन करें (`useWriteTodos`)। |
| `update_topic` | टॉपिक नैरेट करें और प्रोग्रेस अपडेट करें। |
| `complete_task` | एक डेलीगेटेड टास्क को पूरा मार्क करें। |
| `ask_user` | यूजर से एक स्पष्टीकरण प्रश्न पूछें। |
| `invoke_agent` | एक सबएजेंट इनवोक करें। |

## टास्क ट्रैकर (एक्सपेरिमेंटल)

`tracker_create_task`, `tracker_update_task`, `tracker_get_task`, `tracker_list_tasks`, `tracker_add_dependency`, और `tracker_visualize` टास्क ट्रैकर सक्षम होने पर उपलब्ध हैं।

## स्किल्स और MCP

| टूल नाम | उद्देश्य |
| --- | --- |
| `activate_skill` | मांग पर एक एजेंट स्किल लोड करें। |
| `list_mcp_resources` | MCP सर्वर्स द्वारा एक्सपोज़ किए गए रिसोर्सेज लिस्ट करें। |
| `read_mcp_resource` | एक विशिष्ट MCP रिसोर्स पढ़ें। |

MCP सर्वर्स द्वारा योगदान किए गए टूल्स सर्वर नाम से प्रीफिक्स्ड होते हैं। [MCP](/hi/guides/mcp) देखें।

## टूल डिस्कवरी और प्रतिबंध

- `tools.allowed` नामित टूल्स के लिए कन्फर्मेशन बायपास करता है।
- `tools.confirmationRequired` अन्यथा अनुमत टूल्स के लिए भी कन्फर्मेशन बाध्य करता है।
- `tools.exclude` टूल्स को डिस्कवरी से हटा देता है।
- `tools.core` बिल्ट-इन टूल सेट को प्रतिबंधित करता है।
- `tools.useRipgrep` कंटेंट सर्च के लिए ripgrep चुनता है।
- `tools.truncateToolOutputThreshold` प्रदर्शित आउटपुट को कैप करता है (डिफॉल्ट `40000` कैरेक्टर)।
- `tools.disableLLMCorrection` असफल एडिट टूल्स के लिए रीट्राई व्यवहार को नियंत्रित करता है।

CLI में वर्तमान सेशन में उपलब्ध टूल्स देखने के लिए `/tools list` और `/tools desc` उपयोग करें। टूल कॉल्स कैसे अधिकृत होते हैं, इसके लिए [अप्रूवल मोड्स](/hi/guides/approval-modes) देखें।