---
title: एनवायरनमेंट वेरिएबल्स
description: M31A प्रमाणीकरण, सैंडबॉक्सिंग, IDE इंटीग्रेशन, टेलीमेट्री, और आउटपुट को प्रभावित करने वाले एनवायरनमेंट वेरिएबल्स।
---

M31A एनवायरनमेंट वेरिएबल्स को सीधे और `.env` फाइलों के माध्यम से पढ़ता है। नीचे सूची सोर्स में पाए जाने वाले यूजर-फेसिंग वेरिएबल्स का एक क्यूरेटेड सेट है; अतिरिक्त इंटरनल और टेस्ट-ओनली वेरिएबल्स मौजूद हैं। प्रोजेक्ट `.env` फाइल्स को `advanced.ignoreLocalEnv` से नज़रअंदाज किया जा सकता है।

## प्रमाणीकरण और मॉडल

| वेरिएबल | उद्देश्य |
| --- | --- |
| `NVIDIA_API_KEY` | NVIDIA NIM API की। डिफॉल्ट `nvidia-nim` प्रमाणीकरण के लिए आवश्यक। |
| `NVIDIA_NIM_BASE_URL` | `nvidia-nim` प्रोवाइडर के लिए बेस URL ओवरराइड करें। |
| `NVIDIA_NIM_MODEL` | `nvidia-nim` के लिए डिफॉल्ट मॉडल ओवरराइड करें। |
| `GROQ_API_KEY` | `groq` प्रोवाइडर उपयोग करते समय Groq API की। |
| `GROQ_BASE_URL` | `groq` प्रोवाइडर के लिए बेस URL ओवरराइड करें। |
| `GROQ_MODEL` | `--provider groq` चुने जाने पर डिफॉल्ट मॉडल ओवरराइड करें। |
| `OPENROUTER_API_KEY` | `openrouter` प्रोवाइडर उपयोग करते समय OpenRouter API की। |
| `OPENROUTER_BASE_URL` | `openrouter` प्रोवाइडर के लिए बेस URL ओवरराइड करें। |
| `OPENROUTER_MODEL` | `--provider openrouter` चुने जाने पर डिफॉल्ट मॉडल ओवरराइड करें। |
| `TOKENROUTER_API_KEY` | TokenRouter API की। |
| `TOKENROUTER_BASE_URL` | TokenRouter बेस URL; डिफॉल्ट `https://api.tokenrouter.com/v1`। |
| `TOKENROUTER_MODEL` | TokenRouter के लिए शुरुआती मॉडल ID। |
| `ORCAROUTER_API_KEY` | `orcarouter` प्रोवाइडर के लिए OrcaRouter API की। |
| `ORCAROUTER_BASE_URL` | OrcaRouter बेस URL ओवरराइड (डिफॉल्ट `https://api.orcarouter.ai/v1`)। |
| `ORCAROUTER_MODEL` | OrcaRouter डिफ़ॉल्ट मॉडल ओवरराइड (डिफ़ॉल्ट `orcarouter/auto`)। |
| `RAPIDROUTER_API_KEY` | `rapidrouter` प्रोवाइडर के लिए RapidRouter API की। |
| `RAPIDROUTER_BASE_URL` | RapidRouter बेस URL ओवरराइड (डिफ़ॉल्ट `https://rapidrouter.ai/api/v1`)। |
| `RAPIDROUTER_MODEL` | RapidRouter डिफ़ॉल्ट मॉडल ओवरराइड (डिफ़ॉल्ट `rapidrouter/auto`)। |
| `FREEAI_API_KEY` | `freeai` प्रोवाइडर के लिए FreeAI API की। |
| `FREEAI_BASE_URL` | FreeAI बेस URL ओवरराइड (डिफ़ॉल्ट `https://www.freeai.com/api/v1`)। |
| `FREEAI_MODEL` | FreeAI डिफ़ॉल्ट मॉडल ओवरराइड (डिफ़ॉल्ट `auto/coding:free`)। |
| `CLOUDFLARE_API_TOKEN` | Workers AI inference और model discovery के लिए Cloudflare API token। |
| `CLOUDFLARE_ACCOUNT_ID` | 32-अक्षरों वाली hexadecimal Cloudflare Account ID; account-scoped endpoint बनाने के लिए उपयोग की जाती है। |
| `CLOUDFLARE_MODEL` | Cloudflare Workers AI मॉडल ओवरराइड (डिफ़ॉल्ट `@cf/zai-org/glm-4.7-flash`)। |
| `M31A_AUTH_OVERRIDE` | रीलॉन्च के दौरान उपयोग किया जाने वाला इंटरनल ऑथ-टाइप हैंडऑफ। |
| `M31A_DEFAULT_AUTH_TYPE` | डिफॉल्ट प्रमाणीकरण प्रकार। |
| `M31A_PROVIDER` | प्रोवाइडर id ओवरराइड। |
| `M31A_PROVIDER_API_KEY` | कस्टम प्रोवाइडर के लिए API की। |
| `M31A_PROVIDER_BASE_URL` | कस्टम प्रोवाइडर के लिए बेस URL। |
| `M31A_PROVIDER_HEADERS` | कस्टम प्रोवाइडर के लिए एक्स्ट्रा हेडर्स। |
| `M31A_PROVIDER_MODEL` | कस्टम प्रोवाइडर के लिए मॉडल id। |
| `M31A_CUSTOM_HEADERS` | JSON-एन्कोडेड कस्टम रिक्वेस्ट हेडर्स। |
| `M31A_API_HEADERS_TIMEOUT_MS` | API रिक्वेस्ट्स के लिए हेडर टाइमआउट। |
| `M31A_MODEL` | कुछ इंटरनल पथ द्वारा उपयोग किया जाने वाला मॉडल ओवरराइड। |

## सैंडबॉक्सिंग

| वेरिएबल | उद्देश्य |
| --- | --- |
| `M31A_SANDBOX` | `true`, `docker`, `podman`, या एक सैंडबॉक्स कमांड। |
| `M31A_SANDBOX_PROXY_COMMAND` | `:::8877` पर प्रॉक्सी शुरू करने वाली कमांड। |
| `M31A_SANDBOX_IMAGE` | सैंडबॉक्स कंटेनर इमेज ओवरराइड करें। |
| `M31A_SANDBOX_IMAGE_TAG` | सैंडबॉक्स इमेज टैग ओवरराइड करें। |
| `SEATBELT_PROFILE` | macOS Seatbelt प्रोफाइल (डिफॉल्ट `permissive-open`।) |
| `SANDBOX_MOUNTS` | अतिरिक्त कंटेनर माउंट्स। |
| `SANDBOX_PORTS` | अतिरिक्त एक्सपोज्ड पोर्ट्स। |
| `SANDBOX_ENV` | कंटेनर के लिए अतिरिक्त एनवायरनमेंट वेरिएबल्स। |
| `SANDBOX_FLAGS` | कंटेनर रनटाइम को भेजे जाने वाले अतिरिक्त CLI फ्लैग्स। |
| `SANDBOX_SET_UID_GID` | कंटेनर यूजर/ग्रुप IDs को होस्ट यूजर से मैप करें (`true`/`false`)। |
| `BUILD_SANDBOX` | कस्टम सैंडबॉक्स रीबिल्ड करने के लिए `1` सेट करें। |
| `BUILD_SANDBOX_FLAGS` | सैंडबॉक्स बिल्ड के लिए एक्स्ट्रा फ्लैग्स। |

## वर्कस्पेस और ट्रस्ट

| वेरिएबल | उद्देश्य |
| --- | --- |
| `M31A_HOME` | प्रति-यूजर कॉन्फिगरेशन होम ओवरराइड करें। |
| `M31A_CONFIG_DIR` | कॉन्फिगरेशन डायरेक्टरी ओवरराइड करें। |
| `M31A_TRUST_WORKSPACE` | वर्कस्पेस ट्रस्ट स्टेट बाध्य करने के लिए `true` या `false`। |
| `M31A_RESTRICTED_MODE` | अनट्रस्टेड/प्रतिबंधित वर्कस्पेस मोड बाध्य करने के लिए `true` सेट करें। |
| `M31A_SYSTEM_MD` | अतिरिक्त सिस्टम कॉन्टेक्स्ट कंटेंट। |
| `M31A_WRITE_SYSTEM_MD` | डिस्क पर सिस्टम कॉन्टेक्स्ट लिखने को नियंत्रित करता है। |
| `M31A_PLANS_DIR` | हुक्स में प्लान आर्टिफैक्ट्स के लिए उपयोग की जाने वाली डायरेक्टरी। |
| `M31A_AUTO_FORMAT` | `false` पर सेट होने पर ऑटोमैटिक फॉर्मेटिंग अक्षम करें। |
| `M31A_FORCE_FILE_STORAGE` | OS कीचेन के बजाय फाइल-आधारित सीक्रेट स्टोरेज बाध्य करें। |
| `M31A_SYSTEM_DEFAULTS_PATH` | सिस्टम डिफॉल्ट्स JSON फाइल पथ ओवरराइड करें। |
| `M31A_SYSTEM_SETTINGS_PATH` | सिस्टम सेटिंग्स JSON फाइल पथ ओवरराइड करें। |
| `M31A_TRUSTED_FOLDERS_PATH` | ट्रस्टेड फोल्डर्स JSON फाइल पथ ओवरराइड करें। |

## हब और रिमोट गेटवे

| वेरिएबल | उद्देश्य |
| --- | --- |
| `M31A_HUB_DATA_DIR` | हब डेमन और शेड्यूल्स के लिए डेटा डायरेक्टरी। |
| `M31A_REMOTE_DATA_DIR` | M31A Remote Gateway स्टेट (`config.json`, `auth.json`, `sessions.json`, `tasks.json`) के लिए डेटा डायरेक्टरी। |
| `M31A_REMOTE_CLOUD_URL` | `m31a remote connect` / `m31a remote start --cloud` के लिए डिफॉल्ट सेल्फ-होस्टेड M31A Remote Cloud रिले URL। |

## वेब और DevTools

| वेरिएबल | उद्देश्य |
| --- | --- |
| `M31A_WEB_FETCH_MAX_BYTES` | `web_fetch` के लिए अधिकतम डिकोडेड रिस्पॉन्स बॉडी आकार (डिफॉल्ट `10485760`, सीमा 1 KiB–50 MiB)। |
| `M31A_LIGHTPANDA_BINARY` | JS-रेंडर्ड `web_fetch` के लिए Lightpanda एक्ज़ीक्यूटेबल पथ ओवरराइड करें। |
| `M31A_DEVTOOLS_PORT` | `@m31a/devtools` इंस्पेक्टर पोर्ट ओवरराइड करें। |
| `M31A_DEVTOOLS_INCLUDE_LOCALHOST` | `@m31a/devtools` में localhost ट्रैफिक कैप्चर की अनुमति दें। |

## टेलीमेट्री और ऑब्जर्वेबिलिटी

| वेरिएबल | उद्देश्य |
| --- | --- |
| `M31A_TELEMETRY_ENABLED` | टेलीमेट्री सक्षम करें। |
| `M31A_TELEMETRY_OUTFILE` | टेलीमेट्री को फाइल में लिखें। |
| `M31A_TELEMETRY_TARGET` | टेलीमेट्री टार्गेट। |
| `M31A_TELEMETRY_OTLP_ENDPOINT` | OTLP एंडपॉइंट। |
| `M31A_TELEMETRY_OTLP_HEADERS` | OTLP हेडर्स। |
| `M31A_TELEMETRY_OTLP_PROTOCOL` | OTLP प्रोटोकॉल। |
| `M31A_TELEMETRY_TRACES_ENABLED` | ट्रेसेस सक्षम करें। |
| `M31A_TELEMETRY_LOG_PROMPTS` | प्रॉम्प्ट कंटेंट लॉग करें (संवेदनशील डेटा के साथ टालें)। |
| `M31A_DEBUG` | डिबग लॉगिंग सक्षम करें। |
| `M31A_DEBUG_LOG_FILE` | डिबग लॉग्स को इस फाइल में लिखें। |
| `M31A_ACTIVITY_LOG` | एक्टिविटी लॉग आउटपुट टार्गेट। |
| `M31A_ACTIVITY_LOG_TARGET` | एक्टिविटी लॉग डेस्टिनेशन। |
| `M31A_CONTEXT_TRACE_DIR` | कॉन्टेक्स्ट ट्रेसिंग डिबग आउटपुट लिखने की डायरेक्टरी। |
| `M31A_STRICT_TELEMETRY_LIMITS` | सख्त टेलीमेट्री पेलोड/एट्रिब्यूट सीमाएं लागू करें। |
| `M31A_MEMORY_MONITOR_INTERVAL` | मेमोरी मॉनिटरिंग टेलीमेट्री का अंतराल। |
| `M31A_EVENT_LOOP_MONITOR_ENABLED` | इवेंट-लूप लैग मॉनिटरिंग टेलीमेट्री सक्षम करें। |
| `M31A_TRANSPARENCY_OUT_DIR` | `npm run transparency:generate` की आउटपुट डायरेक्टरी ओवरराइड करें (डिफ़ॉल्ट `dist/transparency`)। |

## टर्मिनल और रेंडरिंग

| वेरिएबल | उद्देश्य |
| --- | --- |
| `NO_COLOR` | कलर आउटपुट अक्षम करें। |
| `FORCE_COLOR` | कलर आउटपुट बाध्य करें। |
| `TERM` / `COLORTERM` | टर्मिनल क्षमता पहचान। |
| `M31A_REDUCED_MOTION` | सेट होने पर UI स्पिनर/एनीमेशन अपडेट कम करता है। |
| `M31A_ICON_MODE` | टर्मिनल आइकन मोड ओवरराइड करें (`ascii` या `nerd-font`); `ui.iconMode` से प्राथमिकता लेता है। |
| `M31A_NO_FONT_INSTALL` | Windows पर स्वचालित Cascadia Mono NF फॉन्ट इंस्टॉलेशन छोड़ने के लिए `1` सेट करें। |
| `M31A_NO_RELAUNCH` | स्वचालित प्रोसेस रीलॉन्च अक्षम करें (हब, रिमोट गेटवे, शेड्यूल्स और ACP एडॉप्टर द्वारा उपयोग किया जाता है)। |
| `DEBUG` | जनरल डिबग फ्लैग; डिफॉल्ट रूप से प्रोजेक्ट कॉन्टेक्स्ट से बाहर। |
| `CI` / `GITHUB_ACTIONS` | CI एनवायरनमेंट पहचान। |

## प्रीसिडेंस

एनवायरनमेंट वेरिएबल्स आमतौर पर फाइल सेटिंग्स को ओवरराइड करते हैं, और कमांड-लाइन फ्लैग्स एनवायरनमेंट वेरिएबल्स को ओवरराइड करते हैं। उदाहरण के लिए, `--skip-trust` वर्तमान प्रोसेस के लिए `M31A_TRUST_WORKSPACE=true` सेट करता है।

## अगले चरण

संबंधित सेटिंग्स के लिए [सैंडबॉक्सिंग](/hi/guides/sandboxing) और [कॉन्फिगरेशन](/hi/guides/configuration) देखें।