---
title: स्लैश कमांड्स
description: बिल्ट-इन M31A स्लैश कमांड्स, एलायस, और सबकमांड्स की पूरी सूची।
---

स्लैश कमांड्स M31A प्रॉम्प्ट में एक अग्रणी `/` के साथ टाइप की जाती हैं। वे `BuiltinCommandLoader` द्वारा रजिस्टर्ड होती हैं और `packages/cli/src/ui/commands/` के तहत परिभाषित होती हैं। कुछ कमांड्स एक्सपेरिमेंटल सेटिंग्स या फीचर फ्लैग्स के पीछे गेटेड हैं।

## कमांड कैटलॉग

| कमांड | उद्देश्य |
| --- | --- |
| `/about` | वर्जन, बिल्ड और रनटाइम जानकारी वाला ब्रांडेड कार्ड दिखाएं। |
| `/agents` | सबएजेंट्स को लिस्ट, इनेबल, डिसेबल, कॉन्फिगर, या रीलोड करें। |
| `/auth` | प्रमाणीकरण और API क्रेडेंशियल कॉन्फिगर करें। |
| `/bug` | कॉन्फिगर्ड बग कमांड का उपयोग करके बग रिपोर्ट फाइल करें। |
| `/bug-memory` | मेमोरी या कॉन्टेक्स्ट के साथ समस्या रिपोर्ट करें। |
| `/chat` | ब्राउज़ करें, सेव करें, रिज्यूम करें, डिलीट करें, शेयर करें, और चेकपॉइंट्स इंस्पेक्ट करें। |
| `/clear` | एक नया सेशन शुरू करें (एलायस: `/new`)। |
| `/commands` | उपलब्ध कमांड्स को लिस्ट और रीलोड करें। |
| `/compress` | बातचीत का इतिहास कॉम्पैक्ट करें (एलायस: `/summarize`, `/compact`)। |
| `/context-window` | कॉन्टेक्स्ट विंडो उपयोग दिखाएं। |
| `/copy` | अंतिम रिस्पांस को क्लिपबोर्ड पर कॉपी करें। |
| `/directory` | वर्कस्पेस डायरेक्टरी जोड़ें या दिखाएं (एलायस: `/dir`)। |
| `/docs` | प्रोजेक्ट डॉक्यूमेंटेशन खोलें। |
| `/editor` | पसंदीदा एडिटर को इंटरैक्टिवली चुनें। |
| `/export-session` | वर्तमान सेशन को एक फाइल में एक्सपोर्ट करें। |
| `/extensions` | एक्सटेंशन मैनेज करें और रजिस्ट्री एक्सप्लोर करें। |
| `/help` | इन-ऐप मदद दिखाएं। |
| `/hooks` | हुक्स मैनेज और इंस्पेक्ट करें। |
| `/impact` | नेटिव कोड-इंटेलिजेंस और डिपेंडेंसी इम्पैक्ट विश्लेषण चलाएं (`status`, `index`, `file`, `symbol`, `diff`, `explain`)। |
| `/init` | प्रोजेक्ट कॉन्टेक्स्ट फाइल्स इनिशियलाइज़ करें। |
| `/mcp` | MCP सर्वर्स, टूल्स, रिसोर्सेज, और प्रॉम्प्ट्स मैनेज करें। |
| `/memory` | मेमोरी दिखाएं, रीलोड करें, लिस्ट करें, या इंस्पेक्ट करें। |
| `/model` | प्रोवाइडर-समूहित मॉडल ब्राउज़र खोलें (टाइप-टू-फ़िल्टर, `*` / `Ctrl+F` फेवरेट, `Ctrl+R` रिफ्रेश, `Tab` पर्सिस्ट), या मॉडल/प्रोवाइडर सेट करें। |
| `/opencode` | खोजे गए OpenCode सेशन ब्राउज़ करें और M31A में जारी रखें (`list`, `refresh`, `status`, `continue`)। `/resume opencode` और `/chat opencode` के रूप में भी उपलब्ध। |
| `/palette` | फजी कमांड पैलेट खोलें। |
| `/permissions` | वर्तमान फोल्डर पर भरोसा करें। |
| `/plan` | प्लान कॉपी या मैनेज करें। |
| `/policies` | सक्रिय पॉलिसी नियम लिस्ट करें। |
| `/privacy` | प्राइवेसी सेटिंग्स दिखाएं। |
| `/profile` | परफॉर्मेंस प्रोफाइल इंस्पेक्ट करें (केवल डेवलपमेंट बिल्ड्स)। |
| `/quit` | M31A से बाहर निकलें (एलायस: `/exit`)। |
| `/restore` | चेकपॉइंट से फाइलें रीस्टोर करें। |
| `/resume` | सेव्ड सेशन रिज्यूम करें। |
| `/rewind` | बातचीत को एक चेकपॉइंट पर रिवाइंड करें। |
| `/settings` | सेटिंग्स डायलॉग खोलें। |
| `/shortcuts` | कीबोर्ड शॉर्टकट्स दिखाएं। |
| `/sidebar` | स्टेटस साइडबार टॉगल या कॉन्फिगर करें (एलायस: `/statusline`)। |
| `/skills` | एजेंट स्किल्स लिस्ट, लिंक, इनेबल, डिसेबल, या रीलोड करें। |
| `/space` | 4-टैब वाला Engineering Workspace डायलॉग खोलें या `.m31a/.space/` प्रबंधित करें (`view`, `status`, `init`, `consistency`, `stale`)। |
| `/setup-github` | GitHub इंटीग्रेशन कॉन्फिगर करें। |
| `/stats` | सेशन, मॉडल और टूल आँकड़े तथा 196-दिन का इंजीनियरिंग गतिविधि हीटमैप दिखाएं (एलायस: `/usage`)। |
| `/stash` | स्टैश्ड बदलाव लिस्ट, सेव, पॉप, या क्लियर करें। |
| `/terminal-setup` | टर्मिनल इंटीग्रेशन कॉन्फिगर करें। |
| `/theme` | UI थीम बदलें। |
| `/thinking` | रीजनिंग एफर्ट सेट करें। |
| `/tools` | टूल्स लिस्ट करें और टूल विवरण दिखाएं। |
| `/tasks` | बैकग्राउंड टास्क मैनेज करें (एलायस: `/bg`, `/background`)। |
| `/vim` | Vim इनपुट मोड टॉगल करें। |
| `/voice` | वॉइस मोड मैनेज करें (एक्सपेरिमेंटल)। |

## About पैनल

`/about` M31A वर्डमार्क और वर्जन के साथ एक ब्रांडेड कार्ड खोलता है, जिसके बाद तीन समूह होते हैं: **Build** (CLI वर्जन और git commit), **Runtime** (मॉडल, sandbox और OS), और **Connection** (प्रोवाइडर और endpoint)। जब `ui.showUserIdentity` बंद होता है तो Connection समूह छिप जाता है, इसलिए इस कार्ड को बग रिपोर्ट में सुरक्षित रूप से पेस्ट किया जा सकता है। ACP क्लाइंट्स को यही जानकारी प्लेन टेक्स्ट में मिलती है। संकुचित टर्मिनल पर वर्डमार्क की जगह छोटा M31A मास्कॉट दिखता है।

## सबकमांड्स

कई कमांड्स एक दूसरा कीवर्ड स्वीकार करती हैं:

| कमांड | सबकमांड्स |
| --- | --- |
| `/agents` | `list`, `enable`, `disable`, `config`, `reload` |
| `/chat` | `list`, `save`, `resume` (`load`), `delete`, `share`, `debug`, `checkpoints` |
| `/commands` | `list`, `reload` |
| `/directory` | `add`, `show` |
| `/extensions` | `list`, `update`, `disable`, `enable`, `install`, `link`, `uninstall`, `explore`, `reload`, `config` |
| `/hooks` | `panel` (`list`, `show`), `enable`, `disable`, `enable-all`, `disable-all` |
| `/impact` | `status`, `index [--rebuild]`, `file <path>`, `symbol <name> [file]`, `diff [--staged]`, `explain <source> <target>` (`--compact`, `--max-results <n>`, `--json` समर्थित) |
| `/mcp` | `auth`, `list` (`ls`), `desc` (`description`), `schema`, `reload`, `enable`, `disable` |
| `/memory` | `show`, `reload`, `list`, `inbox` |
| `/model` | `set <model> [--provider <id>] [--persist]`, `manage` |
| `/opencode` | `list`, `refresh` (`reload`), `status`, `continue <number\|session-id> [projectDirectory]` |
| `/permissions` | `trust` |
| `/plan` | `copy` |
| `/policies` | `list` |
| `/stash` | `list`, `save`, `pop`, `clear` |
| `/stats` | `session`, `model`, `tools`, `heatmap` |
| `/tools` | `list`, `desc` |
| `/skills` | `list`, `link`, `disable`, `enable`, `reload` |
| `/space` | `view`, `status`, `init [lightweight|standard|comprehensive]`, `consistency`, `stale` |
| `/thinking` | `default`, `off`, `minimal`, `low`, `medium`, `high` |
| `/voice` | `model` |

## कस्टम कमांड्स

बिल्ट-इन के अलावा, M31A तीन स्रोतों से कमांड्स लोड करता है:

- **फाइल कमांड्स** — यूजर और वर्कस्पेस कमांड डायरेक्टरी से खोजी गई मार्कडाउन कमांड परिभाषाएं (`FileCommandLoader`)।
- **स्किल कमांड्स** — कमांड के रूप में एक्सपोज़ की गई स्किल्स (`SkillCommandLoader`)।
- **MCP प्रॉम्प्ट्स** — कनेक्टेड MCP सर्वर्स द्वारा विज्ञापित प्रॉम्प्ट्स (`McpPromptLoader`)।

`/commands reload` से उन्हें रीलोड करें।

## कमांड प्रोसेसिंग

इनपुट को `slashCommandProcessor.ts` द्वारा पार्स किया जाता है। बिल्ट-इन कमांड परिभाषाएं `altNames` (एलायस), सबकमांड्स, और गेटिंग प्रीडिकेट्स डिक्लेयर करती हैं। गेटेड कमांड्स केवल तभी दिखाई देती हैं जब उनकी अंतर्निहित फीचर सक्षम होती है — उदाहरण के लिए `/skills` को स्किल्स सपोर्ट और `/agents` को `experimental.enableAgents` की आवश्यकता होती है।

## अगले चरण

- एक्सेलेरेटर कीज़ के लिए [कीबाइंडिंग्स](/hi/guides/keybindings) देखें।
- कमांड-विशिष्ट गाइड्स के लिए [MCP](/hi/guides/mcp), [स्किल्स](/hi/guides/skills), [हुक्स](/hi/guides/hooks), [Impact Analysis](/hi/guides/impact-analysis), और [Engineering Workspace](/hi/guides/engineering-workspace) देखें।