---
title: सैंडबॉक्सिंग और ट्रस्ट
description: वर्कस्पेस ट्रस्ट, macOS Seatbelt प्रोफाइल्स, कंटेनर सैंडबॉक्स, और प्रॉक्सीड नेटवर्किंग।
---

M31A एजेंट गतिविधि को नियंत्रित रखने के लिए लेयर्ड कंट्रोल्स का उपयोग करता है: **वर्कस्पेस ट्रस्ट**, **अप्रूवल मोड्स और पॉलिसीज** (देखें [अप्रूवल मोड्स](/hi/guides/approval-modes)), और वैकल्पिक **प्रोसेस सैंडबॉक्सिंग**।

## वर्कस्पेस ट्रस्ट

फाइल और शेल टूल्स के स्वतंत्र रूप से कार्य करने से पहले एक फोल्डर भरोसेमंद होना चाहिए। पहले रन पर, M31A ट्रस्ट के लिए प्रॉम्प्ट करता है। इसे नियंत्रित करें:

- `--skip-trust` — केवल वर्तमान सेशन के लिए ट्रस्ट,
- `/permissions trust` — इंटरैक्टिवली ट्रस्ट करें,
- `security.folderTrust.enabled` — ग्लोबल टॉगल (डिफॉल्ट `true`),
- `M31A_TRUST_WORKSPACE=true` — नॉन-इंटरैक्टिव/CI ओवरराइड।

## macOS Seatbelt

macOS पर, M31A `SEATBELT_PROFILE` द्वारा चुने गए प्रोफाइल के साथ `sandbox-exec` उपयोग करता है:

| प्रोफाइल ग्रुप | रीड्स | राइट्स |
| --- | --- | --- |
| `permissive-*` | ब्रॉड | प्रोजेक्ट फोल्डर |
| `restrictive-*` | प्रतिबंधित | प्रोजेक्ट फोल्डर |
| `strict-*` | वर्किंग डायरेक्टरी | वर्किंग डायरेक्टरी |

प्रत्येक ग्रुप में `-open` (आउटबाउंड नेटवर्क अनुमत) और `-proxied` (प्रॉक्सी के माध्यम से नेटवर्क) वेरिएंट्स, प्लस क्लोज्ड एलायस होते हैं। बिल्ट-इन परिभाषाएं संबंधित `.sb` फाइल्स के साथ `packages/cli/src/utils/sandboxBuiltinProfiles.ts` में रहती हैं। एक कस्टम प्रोफाइल सेट करने के लिए `.m31a/sandbox-macos-<profile>.sb` बनाएं और `SEATBELT_PROFILE=<profile>` सेट करें।

## कंटेनर सैंडबॉक्सिंग

macOS और Linux पर, कंटेनर सैंडबॉक्स सक्षम करें:

```bash
export M31A_SANDBOX=true       # ऑटो-डिटेक्ट docker या podman
export M31A_SANDBOX=docker     # Docker बाध्य करें
export M31A_SANDBOX=podman     # Podman बाध्य करें
```

`M31A_SANDBOX` एक कमांड नाम भी स्वीकार करता है। `sandboxConfig.ts` `docker`, `podman`, `sandbox-exec`, `runsc`, `lxc`, और `windows-native` को पहचानता है। macOS Seatbelt को ऑटो-डिटेक्ट करता है; Docker और Podman को स्पष्ट ऑप्ट-इन की आवश्यकता होती है।

`npm run build:all` से एक बार इमेज बनाएं। इमेज `ghcr.io/eshanized/m31a-sandbox:2.7.1` है। प्रोजेक्ट डायरेक्टरी और सिस्टम टेम्प डायरेक्टरी रीड-राइट माउंटेड हैं, और बनाई गई फाइलें आपके होस्ट यूजर/ग्रुप को मैप होती हैं। कंटेनर स्वचालित रूप से शुरू और हटाया जाता है।

अतिरिक्त कस्टमाइज़ेशन:

| वेरिएबल | उद्देश्य |
| --- | --- |
| `SANDBOX_MOUNTS` | एक्स्ट्रा माउंट्स। |
| `SANDBOX_PORTS` | एक्सपोज्ड पोर्ट्स। |
| `SANDBOX_ENV` | एक्स्ट्रा एनवायरनमेंट वेरिएबल्स। |
| `M31A_SANDBOX_IMAGE` | सैंडबॉक्स इमेज ओवरराइड करें। |
| `BUILD_SANDBOX=1` | कस्टम सैंडबॉक्स रीबिल्ड करें। |

प्रोजेक्ट सेटिंग्स डायरेक्टरी में पूरी तरह से कस्टम सैंडबॉक्स के लिए `.m31a/sandbox.Dockerfile` और/या `.m31a/sandbox.bashrc` बनाएं।

## Windows-native सैंडबॉक्सिंग

Windows पर commands को native `M31aSandbox.exe` helper के माध्यम से चलाने के लिए `M31A_SANDBOX=windows-native` सेट करें। Packaged npm और SEA builds में prebuilt helper sandbox module के पास भेजा जाता है; source builds उपलब्ध C# compiler (`csc.exe`) से इसे bundled C# source से compile करते हैं। यदि helper उपलब्ध न हो और compile न हो सके, तो M31A fail-closed होकर command को unsandboxed चलाने से मना करता है, sandboxing को चुपचाप छोड़ने के बजाय।

## प्रॉक्सीड नेटवर्किंग

`M31A_SANDBOX_PROXY_COMMAND` को एक कमांड पर सेट करें जो `:::8877` पर सुनने वाला प्रॉक्सी शुरू करता है। M31A प्रॉक्सी को सैंडबॉक्स के साथ शुरू और बंद करता है। यह कंटेनर सैंडबॉक्स और `*-proxied` Seatbelt प्रोफाइल्स के साथ काम करता है।

## टूल-लेवल सैंडबॉक्सिंग

`security.toolSandboxing` पूरे CLI प्रोसेस के बजाय व्यक्तिगत टूल्स को आइसोलेट करता है। `tools.sandbox`, `tools.sandboxAllowedPaths`, और `tools.sandboxNetworkAccess` लेगेसी प्रोसेस-लेवल मैकेनिज्म कॉन्फिगर करते हैं। `security.enableConseca` एक एक्सपेरिमेंटल कॉन्टेक्स्ट-अवेयर सिक्योरिटी चेकर सक्षम करता है।

## फ़ाइल डिस्कवरी समर्थन और सीमाएं

M31A केवल कॉन्फ़िगर किए गए टूल नामों के बजाय सक्रिय फ़ाइलसिस्टम बैकएंड की प्रभावी क्षमताओं के आधार पर `glob`, `list_directory` और `grep_search` दिखाता है, और सैंडबॉक्स- या ACP-प्रबंधित पथों के लिए कभी चुपचाप होस्ट फ़ाइलसिस्टम पर फ़ॉलबैक नहीं करता:

- **सामान्य लोकल फ़ाइलसिस्टम:** `glob`, `list_directory` और `grep_search` का समर्थन करता है।
- **Linux (`bwrap`) और macOS (Seatbelt) सैंडबॉक्स:** आंतरिक `__glob` वर्चुअल कमांड के माध्यम से रीड-ओनली सैंडबॉक्स-नेटिव `glob` समर्थन करते हैं (अधिकतम गहराई `64`, एंट्री `10,000`, आउटपुट `8 MiB`, डिफ़ॉल्ट टाइमआउट `30s`)। Node SEA बाइनरी के भीतर स्टैंडअलोन `node` बाइनरी की गारंटी न होने के कारण `__glob` अक्षम रहता है।
- **Windows-native सैंडबॉक्स (`M31aSandbox.exe`), `LocalSandboxManager`, और `NoopSandboxManager`:** `glob: false` रिपोर्ट करते हैं; `glob` मॉडल से छिपाया जाता है और सीधे कॉल करने पर `UNSUPPORTED_BACKEND_CAPABILITY` (`ENOTSUP`) लौटाता है।
- **डायरेक्टरी लिस्टिंग (`list_directory`):** जब सैंडबॉक्स बैकएंड `stat`/`readdir` उपलब्ध नहीं कराता तो `list_directory` को रोका जाता है।

## सिफारिशें

- अविश्वसनीय रिपॉजिटरीज़ में `default` अप्रूवल मोड रखें।
- अपरिचित कोड से शेल कमांड चलाते समय कंटेनर सैंडबॉक्सिंग पसंद करें।
- रीड-ओनली विश्लेषण के लिए `plan` मोड उपयोग करें।
- कभी भी API कीज़ को `.m31a/settings.json` फाइल्स में न रखें जिन्हें आप कमिट करते हैं।

## अगले चरण

[अप्रूवल मोड्स](/hi/guides/approval-modes) और [एनवायरनमेंट वेरिएबल्स](/hi/reference/environment-variables) देखें।