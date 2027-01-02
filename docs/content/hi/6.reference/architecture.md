---
title: आर्किटेक्चर
description: M31A वर्कस्पेस पैकेज, रनटाइम फ्लो, बिल्ड पाइपलाइन, और ऑन-डिस्क लेआउट।
---

M31A npm वर्कस्पेस का उपयोग करने वाला एक TypeScript मोनोरिपो है। यह JavaScript में बिल्ड होता है, एक सिंगल CLI एंट्री पॉइंट में बंडल होता है, और एक सिंगल-एक्सीक्यूटेबल एप्लिकेशन (SEA) के रूप में भी पैकेज किया जा सकता है।

## वर्कस्पेस पैकेज

| पैकेज | डायरेक्टरी | जिम्मेदारी |
| --- | --- | --- |
| `@m31a/cli` | `packages/cli` | Ink/React टर्मिनल UI, yargs CLI, स्लैश कमांड्स, ACP, हब, शेड्यूल्स, कनेक्टर्स। |
| `@m31a/core` | `packages/core` | एजेंट लूप, NIM क्लाइंट, प्रॉम्प्ट कंस्ट्रक्शन, टूल्स, पॉलिसीज, हुक्स, स्किल्स, सर्विसेज, सैंडबॉक्स हेल्पर्स। |
| `@m31a/genai` | `packages/genai` | NVIDIA NIM से ब्रिज्ड संरचनात्मक रिक्वेस्ट और रिस्पांस टाइप्स। |
| `@m31a/devtools` | `packages/devtools` | इंटीग्रेटेड डेवलपर टूल्स इंस्पेक्टर। |
| `@m31a/test-utils` | `packages/test-utils` | साझा टेस्ट यूटिलिटीज और हार्नेस। |

ESLint वर्कस्पेस के बीच पैकेज इम्पोर्ट्स के बजाय रिलेटिव पाथ्स के उपयोग को लागू करता है।

## रनटाइम फ्लो

1. **एंट्री पॉइंट** — `packages/cli/src/m31a.tsx` (`dist/index.js` में बिल्ड; `bundle/m31a.js` के रूप में पब्लिश)।
2. **आर्ग्युमेंट पार्सिंग** — `config/config.ts` में `parseArguments()` सबकमांड्स रजिस्टर करता है और फ्लैग कॉम्बिनेशन्स वैलिडेट करता है।
3. **कॉन्फिगरेशन** — सेटिंग्स यूजर, वर्कस्पेस, सिस्टम, और एडमिन स्कोप्स से लोड होती हैं; ट्रस्ट और पॉलिसी स्टेट रिज़ॉल्व होते हैं।
4. **रनटाइम कंस्ट्रक्शन** — `@m31a/core` में `Config` मॉडल्स, टूल्स, हुक्स, MCP क्लाइंट्स, स्किल्स, और सर्विसेज को जोड़ता है।
5. **एजेंट लूप** — वर्कस्पेस कॉन्टेक्स्ट (`M31A.md`, इन्क्लूड डायरेक्टरीज़) के साथ प्रॉम्प्ट्स कंस्ट्रक्ट होते हैं, OpenAI-कम्पैटिबल NVIDIA NIM एंडपॉइंट पर भेजे जाते हैं, और Ink UI या हेडलेस आउटपुट में स्ट्रीम्ड बैक होते हैं।
6. **टूल एक्जीक्यूशन** — टूल कॉल्स एक्जीक्यूशन से पहले पॉलिसी और अप्रूवल चेक्स, हुक्स, और वैकल्पिक सैंडबॉक्सिंग से गुजरते हैं।
7. **पर्सिस्टेंस** — सेशन रिकॉर्ड्स, चेकपॉइंट्स, और एक SQLite सेशन सर्च इंडेक्स लोकली लिखे जाते हैं।

## मुख्य सबसिस्टम्स

- **प्रोवाइडर रजिस्ट्री और मॉडल कैटलॉग** — `packages/core/src/providers/registry.ts` और `packages/core/src/providers/catalogue/` बिल्ट-इन (`nvidia-nim`, `groq`, `openrouter`, `tokenrouter`, `orcarouter`, `rapidrouter`, `cloudflare-workers-ai`, `freeai`) और कस्टम प्रोवाइडर (`openai-chat`, `openai-responses`, और `anthropic` वायर प्रोटोकॉल सहित), मानकीकृत मेटाडेटा/कम्पैटिबिलिटी हेल्पर्स और कैटलॉग कैशिंग संभालते हैं।
- **टूल सिस्टम** — `packages/core/src/tools/`; [बिल्ट-इन टूल्स](/hi/guides/tools) देखें।
- **पॉलिसी इंजन** — `packages/core/src/policy/`; [अप्रूवल मोड्स](/hi/guides/approval-modes) देखें।
- **कॉन्टेक्स्ट कम्प्रेशन** — `packages/core/src/context/`; [सेशन्स और कॉन्टेक्स्ट](/hi/guides/sessions-and-context) देखें।
- **MCP** — `packages/core/src/tools/mcp-client-manager.ts` और `packages/core/src/mcp/`।
- **हुक्स** — `packages/core/src/hooks/`।
- **स्किल्स** — `packages/core/src/skills/`।
- **ACP** — `packages/cli/src/acp/`।
- **टास्क एक्जीक्यूशन लाइफसाइकिल और शेल पॉलिसी** — `packages/core/src/services/taskExecutionController.ts`, `packages/core/src/services/taskShellPolicy.ts`, और `packages/core/src/prompts/user-request.ts` प्रामाणिक यूजर रिक्वेस्ट प्रोवेनेंस, वैलिडेटेड टास्क फेज़, `authorizedWriteScope`, कैपेबिलिटी-आधारित शेल/वेरिफिकेशन पॉलिसी और सिमेंटिक स्टॉल डिटेक्शन लागू करते हैं।
- **फाइलसिस्टम सर्विस कैपेबिलिटीज** — `packages/core/src/services/fileSystemService.ts` बैकएंड कैपेबिलिटी फ्लैग्स, मानकीकृत `ENOTSUP` एरर और स्ट्रीमिंग BOM-अवेयर रेंज रीड प्रदान करता है।
- **प्रोजेक्ट प्रोफाइल** — `packages/core/src/project-profile/` सीमित, रीड-ओनली स्टैक डिटेक्शन और स्किल मैचिंग करता है।
- **इम्पैक्ट विश्लेषण** — `packages/core/src/impact/`; [Impact Analysis](/hi/guides/impact-analysis) देखें।
- **नेटिव LSP** — `packages/core/src/lsp/`; [Native LSP](/hi/guides/lsp) देखें।
- **वेब रेंडरिंग** — `packages/core/src/web/rendering/` और `packages/core/src/web/lightpanda/` (वैकल्पिक Lightpanda JS रेंडरिंग)।
- **सेफ्टी चेकर्स** — `packages/core/src/safety/` (`allowed-path`, `plan-mode-command-guard`, और एक्सपेरिमेंटल `conseca`)।
- **रूटिंग, उपलब्धता और फॉलबैक** — `packages/core/src/routing/`, `packages/core/src/availability/`, और `packages/core/src/fallback/`।
- **एक्सटर्नल सेशन कंटिन्यूएशन** — `packages/core/src/external/`; [External session continuation](/hi/guides/external-session-continuation) देखें।
- **वॉइस ट्रांसक्रिप्शन** — `packages/core/src/voice/`; [Voice mode](/hi/guides/voice-mode) देखें।
- **रिमोट गेटवे, हब, शेड्यूल्स और कनेक्टर्स** — `packages/cli/src/remote/`, `packages/cli/src/hub/`, `packages/cli/src/schedules/`, और `packages/cli/src/connectors/`।
- **सैंडबॉक्स** — `packages/cli/src/utils/sandbox.ts` और macOS प्रोफाइल फाइलें।

## बिल्ड और बंडल पाइपलाइन

| कमांड | प्रभाव |
| --- | --- |
| `npm run build` | `scripts/build.js` के माध्यम से सभी वर्कस्पेस कंपाइल करें। |
| `npm run bundle` | बिल्ड इन्फो जनरेट करें, esbuild के साथ बंडल करें, एसेट्स कॉपी करें। |
| `npm run build:all` | पैकेज और सैंडबॉक्स इमेज बिल्ड करें। |
| `npm run build:binary` | `scripts/build_binary.js` के माध्यम से SEA बाइनरी बिल्ड करें। |
| `npm run generate` | Git कमिट इन्फो जनरेट करें। |
| `npm run clean` | जनरेटेड आर्टिफैक्ट्स हटाएं। |
| `npm run preflight` | क्लीन, इंस्टॉल, फॉर्मेट, बिल्ड, लिंट, टाइपचेक, टेस्ट। |

`esbuild.config.js` `bundle/m31a.js` उत्पन्न करता है। `scripts/copy_bundle_assets.js` बंडल्ड एसेट्स कॉपी करता है; जब रूट `docs/` डायरेक्टरी मौजूद होती है तो यह `bundle/docs/` और `packages/core/dist/docs/` में कॉपी होती है।

## ऑन-डिस्क लेआउट

| पथ | उद्देश्य |
| --- | --- |
| `~/.m31a/settings.json` | यूजर सेटिंग्स। |
| `~/.m31a/keybindings.json` | यूजर कीबाइंडिंग ओवरराइड्स। |
| `<project>/.m31a/` | वर्कस्पेस सेटिंग्स, कमांड्स, स्किल्स, कस्टम सैंडबॉक्स फाइलें। |
| `M31A.md` | वर्कस्पेस कॉन्टेक्स्ट निर्देश। |
| `bundle/` | बंडल्ड CLI और उदाहरण एसेट्स। |
| `schemas/settings.schema.json` | जनरेटेड सेटिंग्स JSON स्कीमा। |

## डिज़ाइन सिद्धांत

- **टर्मिनल फर्स्ट।** UI React है जिसे Ink के माध्यम से रेंडर किया जाता है; हर क्षमता माउस के बिना भी पहुंच योग्य है।
- **वन कोर, कई फ्रंट एंड्स।** इंटरैक्टिव TUI, हेडलेस मोड, और ACP सभी एक ही `@m31a/core` रनटाइम को चलाते हैं।
- **स्पष्ट प्राधिकरण।** मॉडल आउटपुट कभी सीधे एक्जीक्यूट नहीं होता; यह टूल कॉल्स का प्रस्ताव करता है जो कन्फर्मेशन, पॉलिसी, हुक्स, और सैंडबॉक्स बाउंड्रीज से गुजरते हैं।
- **स्कोप्ड एक्सटेंसिबिलिटी।** MCP, स्किल्स, हुक्स, और कमांड्स एजेंट लूप को फोर्क करने के बजाय संकीर्ण इंटरफेस के माध्यम से अटैच होते हैं।
- **लोकल-फर्स्ट स्टेट।** सेटिंग्स, सेशन रिकॉर्ड्स, और क्रेडेंशियल्स डिफ़ॉल्ट रूप से यूजर के कॉन्फिगरेशन डायरेक्टरी के तहत रहते हैं।

## एक्सटेंसिबिलिटी सीम्स

| सीम | कॉन्ट्रैक्ट | गाइड |
| --- | --- | --- |
| टूल्स | `@m31a/core` में टाइप्ड डिक्लेरेशन्स | [टूल रेफरेंस](/hi/reference/tools) |
| MCP | टूल्स, रिसोर्सेज, प्रॉम्प्ट्स एक्सपोज़ करने वाले एक्सटर्नल सर्वर्स | [MCP](/hi/guides/mcp) |
| स्किल्स | फ्रंट मैटर के साथ `SKILL.md` | [स्किल्स](/hi/guides/skills) |
| हुक्स | लाइफसाइकिल इवेंट्स पर JSON-इन/JSON-आउट कमांड्स | [हुक्स](/hi/guides/hooks) |
| ACP | stdio पर JSON-RPC | [ACP](/hi/guides/acp) |

## रिलीज आर्टिफैक्ट्स

रिलीज वर्कफ्लो npm पैकेज्स, सोर्स और बंडल टारबॉल्स, क्रॉस-प्लेटफॉर्म SEA बाइनरी, और एक सैंडबॉक्स कंटेनर इमेज पब्लिश करता है। [इंस्टॉलेशन](/hi/getting-started/installation) और [रिलीज](/hi/reference/releases) देखें।

## अगले चरण

डेवलपमेंट वर्कफ्लोज़ के लिए [योगदान](/hi/contributing/development) देखें।