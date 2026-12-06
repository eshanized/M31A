---
title: टूल रेफरेंस
description: सटीक बिल्ट-इन टूल नाम, उनके उद्देश्य, प्रतिबंध, और प्लान मोड उपलब्धता।
---

नीचे दिए गए टूल नाम `packages/core/src/tools/definitions/base-declarations.ts` और `packages/core/src/tools/tool-names.ts` से आते हैं। इन सटीक नामों का उपयोग पॉलिसी नियमों, `tools.allowed`, `tools.confirmationRequired`, और `tools.exclude` में करें।

## फाइलसिस्टम और सर्च

| नाम | उद्देश्य | प्लान मोड |
| --- | --- | --- |
| `list_directory` | डायरेक्टरी की एंट्रीज़ लिस्ट करें। | हाँ |
| `glob` | फाइलों को ग्लोब पैटर्न से मिलाएं। | हाँ |
| `grep_search` | ripgrep या फॉलबैक मैचर से फाइल कंटेंट सर्च करें। | हाँ |
| `read_file` | एक फाइल पढ़ें, वैकल्पिक रूप से लाइन रेंज द्वारा। | हाँ |
| `read_many_files` | एक कॉल में कई फाइलें पढ़ें। | नहीं |

## एडिटिंग

| नाम | उद्देश्य | प्लान मोड |
| --- | --- | --- |
| `write_file` | एक फाइल बनाएं या ओवरराइट करें। | नहीं |
| `replace` | एक फाइल के भीतर टेक्स्ट रिप्लेस करें। | नहीं |
| `apply_patch` | संरचित मल्टी-फाइल पैच लागू करें। | नहीं |

## शेल और बैकग्राउंड प्रोसेस

| नाम | उद्देश्य | प्लान मोड |
| --- | --- | --- |
| `run_shell_command` | एक शेल कमांड एक्जीक्यूट करें। | नहीं |
| `execute` | कोडमोड कम्पोजिट एक्जीक्यूशन टूल। | नहीं |
| `list_background_processes` | चल रहे बैकग्राउंड शेल्स लिस्ट करें। | नहीं |
| `read_background_output` | बैकग्राउंड शेल से आउटपुट पढ़ें। | नहीं |

## प्लानिंग, टास्क, और कोऑर्डिनेशन

| नाम | उद्देश्य | प्लान मोड |
| --- | --- | --- |
| `enter_plan_mode` / `exit_plan_mode` | प्लान मोड ऑन और ऑफ स्विच करें। | नहीं |
| `write_todos` | एक संरचित टास्क लिस्ट मेंटेन करें। | नहीं |
| `update_topic` | टॉपिक और प्रोग्रेस अपडेट नैरेट करें। | हाँ |
| `complete_task` | एक डेलीगेटेड टास्क को पूरा मार्क करें। | नहीं |
| `ask_user` | एक स्पष्टीकरण प्रश्न पूछें। | हाँ |
| `invoke_agent` | एक सबएजेंट इनवोक करें। | नहीं |

## टास्क ट्रैकर टूल्स

ट्रैकर फीचर सक्षम होने पर उपलब्ध:

- `tracker_create_task`
- `tracker_update_task`
- `tracker_get_task`
- `tracker_list_tasks`
- `tracker_add_dependency`
- `tracker_visualize`

## वेब, स्किल्स, मेमोरी, और डॉक्स

| नाम | उद्देश्य | प्लान मोड |
| --- | --- | --- |
| `web_search` | वेब सर्च करें। | हाँ |
| `web_fetch` | एक URL फेच और सारांशित करें। | नहीं |
| `session_search` | पिछले लोकल सेशन्स सर्च करें। | नहीं |
| `get_internal_docs` | जब डॉक्स रूट मिले तो बंडल्ड डॉक्यूमेंटेशन पढ़ें। | हाँ |
| `activate_skill` | स्किल के पूरे निर्देश लोड करें। | हाँ |

## MCP-संबंधित टूल्स

| नाम | उद्देश्य | प्लान मोड |
| --- | --- | --- |
| `list_mcp_resources` | MCP रिसोर्सेज गिनें। | हाँ |
| `read_mcp_resource` | एक MCP रिसोर्स पढ़ें। | हाँ |

MCP सर्वर्स द्वारा योगदान किए गए टूल्स सर्वर प्रीफिक्स के साथ नामित होते हैं। इन्हें रनिंग सेशन में खोजने के लिए `/mcp list` और `/mcp schema` उपयोग करें।

## अतिरिक्त प्लान मोड टूल्स

प्लान मोड में `codebase_investigator` सक्षम होने पर रिपॉज़िटरी खोज के लिए उसका उपयोग किया जा सकता है। M31A दस्तावेज़ीकरण या कॉन्फ़िगरेशन के प्रश्नों के लिए मुख्य एजेंट सीधे `get_internal_docs` का उपयोग करता है; अलग CLI-help सबएजेंट की आवश्यकता नहीं है।

## मुख्य पैरामीटर्स

टूल नाम और पैरामीटर कॉन्स्टेंट्स `packages/core/src/tools/definitions/base-declarations.ts` में रजिस्टर्ड हैं; आधिकारिक विवरण `definitions/model-family-sets/default.ts` में हैं।

| टूल | उल्लेखनीय पैरामीटर्स |
| --- | --- |
| `grep_search` | `pattern`, `include_pattern`, `exclude_pattern`, `names_only`, `max_matches_per_file`, `total_max_matches`, `fixed_strings`, `context`, `after`, `before`, `no_ignore` |
| `read_file` | `file_path`, `start_line`, `end_line` |
| `run_shell_command` | `command`, `is_background`, `additional_permissions` |
| `replace` | `file_path`, `instruction`, `old_string`, `new_string`, `allow_multiple` |
| `apply_patch` | `patch_text` |
| `execute` | `code` |
| `session_search` | `limit` |
| `read_many_files` | `include`, `exclude`, `recursive`, `useDefaultExcludes` |
| `get_internal_docs` | `path` |
| `activate_skill` | `name` |
| `ask_user` | `questions` साथ `question`, `header`, `type`, `options`, `multiSelect`, `placeholder` |
| `enter_plan_mode` | `reason` |
| `exit_plan_mode` | `plan_filename` |
| `update_topic` | `title`, `summary`, `strategic_intent` |
| `web_fetch` | `prompt` |
| `web_search` | `query` |
| `write_todos` | `todos` साथ `description` और `status` |

## टूल्स प्रतिबंधित करना

```json
{
  "tools": {
    "allowed": ["read_file", "glob", "grep_search"],
    "confirmationRequired": ["run_shell_command", "apply_patch"],
    "exclude": ["web_search"],
    "core": ["list_directory", "glob", "grep_search", "read_file"]
  }
}
```

प्रीसिडेंस नोट्स:

- `confirmationRequired` `allowed` पर प्राथमिकता लेता है।
- कोर पॉलिसी इंजन द्वारा मूल्यांकन किए गए पॉलिसी नियम सिंपल अलाउलिस्ट पर प्राथमिकता लेते हैं। [पॉलिसी मूल्यांकन](../concepts/policy-evaluation.md) देखें।
- `useWriteTodos` `write_todos` की उपलब्धता को नियंत्रित करता है।
- `advanced` और `admin` सेटिंग्स टूल्स को और प्रतिबंधित कर सकती हैं।

## रनटाइम पर टूल्स इंस्पेक्ट करना

```text
/tools list
/tools desc
```

वर्तमान में सक्रिय कौन से नियम हैं, यह देखने के लिए `/policies list` उपयोग करें।

## अगले चरण

कॉन्फिगरेशन उदाहरणों के लिए [बिल्ट-इन टूल्स (गाइड)](../guides/tools.md) और पूर्ण एक्जीक्यूशन पाइपलाइन के लिए [टूल एक्जीक्यूशन](../concepts/tool-execution.md) देखें।