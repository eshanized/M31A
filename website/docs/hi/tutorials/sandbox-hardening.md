---
title: एक अविश्वसनीय रिपॉजिटरी को हार्डन करें
description: एजेंट को अपरिचित कोड पर काम करने देने से पहले फोल्डर ट्रस्ट, अप्रूवल मोड, पॉलिसीज, कंटेनर या Seatbelt, और प्रॉक्सी नेटवर्किंग को लेयर करें।
---

यह ट्यूटोरियल एक ऐसे रिपॉजिटरी के लिए एक डिफेंसिव कॉन्फिगरेशन सेट करता है जिस पर आप भरोसा नहीं करते। यह [सैंडबॉक्सिंग और ट्रस्ट](../guides/sandboxing.md) और [पॉलिसी मूल्यांकन](../concepts/policy-evaluation.md) में वर्णित लेयर्स को जोड़ता है।

कोई भी सिंगल कंट्रोल पर्याप्त नहीं है: ट्रस्ट तय करता है कि कौन सा कॉन्टेक्स्ट लोड होता है, पॉलिसीज तय करती हैं कि कौन से कॉल अनुमत हैं, और एक सैंडबॉक्स सीमित करता है कि एक अनुमत कॉल क्या पहुंच सकता है।

## 1. सबसे छोटे सरफेस से शुरू करें

रिपॉजिटरी को एक डिस्पोजेबल डायरेक्टरी में क्लोन करें और प्लान मोड में शुरू करें:

```bash
git clone https://example.com/untrusted.git /tmp/untrusted-review
cd /tmp/untrusted-review
m31a --approval-mode plan
```

प्लान मोड डिफॉल्ट पॉलिसीज के माध्यम से राइट्स और शेल टूल्स को डिनाय करता है, जबकि `read_file`, `glob`, और `grep_search` जैसे रीड-ओनली टूल्स उपलब्ध रहते हैं। एक `plan-mode-command-guard` सेफ्टी चेकर एक बैकस्टॉप है जो कमांड सेपरेटर्स, रीडायरेक्ट्स, सब्स्टीट्यूशन, और ज्ञात म्यूटेटिंग बाइनरी को रिजेक्ट करता है भले ही भविष्य का कोई नियम प्लान मोड में शेल एक्जीक्यूशन की अनुमति दे।

फोल्डर को अभी स्थायी रूप से ट्रस्ट न करें। जब आपको प्रोजेक्ट कॉन्टेक्स्ट की आवश्यकता हो तो केवल वर्तमान सेशन के लिए `--skip-trust` उपयोग करें।

## 2. ट्रस्ट को स्पष्ट रखें

```json
{
  "security": {
    "folderTrust": {"enabled": true},
    "disableYoloMode": true,
    "disableAlwaysAllow": true,
    "enableConseca": false
  },
  "admin": {"secureModeEnabled": true}
}
```

- `security.folderTrust.enabled` ट्रस्ट गेट को सक्रिय रखता है।
- `security.disableYoloMode` `--yolo` और `--approval-mode yolo` को ब्लॉक करता है।
- `security.disableAlwaysAllow` "हमेशा अनुमति दें" विकल्पों को हटा देता है।
- `admin.secureModeEnabled` दोनों को संगठन-व्यापी लागू करता है।

CI में, `M31A_TRUST_WORKSPACE=true` एक स्पष्ट ओवरराइड है; अपरिचित कोड के साथ इंटरैक्टिव काम के लिए इसे सेट न करें।

## 3. डिनाय नियम जोड़ें

`<project>/.m31a/policies/hardening.toml` बनाएं:

```toml
[[rule]]
toolName = "run_shell_command"
argsPattern = ".*(curl|wget|ssh|nc|bash -c).*"
decision = "deny"
priority = 500
denyMessage = "Network and interpreter commands are blocked in this repository."

[[rule]]
toolName = ["read_file", "grep_search", "glob"]
argsPattern = ".*(\\.env|id_rsa|\\.aws/credentials|gha-creds-.*\\.json).*"
decision = "deny"
priority = 500
denyMessage = "Credential files are out of scope."

[[safety_checker]]
toolName = ["write_file", "replace", "apply_patch"]
priority = 600
[safety_checker.checker]
type = "in-process"
name = "allowed-path"
required_context = ["environment"]
```

वर्कस्पेस नियम टियर 3 पर होते हैं, इसलिए वे बिल्ट-इन टियर 1 नियमों को ओवरराइड करते हैं। यह पुष्टि करने के लिए `/policies list` उपयोग करें कि वे लोडेड हैं। याद रखें कि आर्ग्युमेंट पैटर्न सेफ, लीनियर-टाइम रेगुलर एक्सप्रेशन के रूप में कंपाइल होने चाहिए; कैटास्ट्रोफिक बैकट्रैकिंग कंस्ट्रक्ट्स का उपयोग न करें।

एक सिंगल इनवोकेशन के लिए, आप एक फाइल भी पास कर सकते हैं:

```bash
m31a --policy ./hardening.toml
```

## 4. टूल्स और एक्सटेंशन को प्रतिबंधित करें

```json
{
  "tools": {
    "core": ["read_file", "glob", "grep_search", "list_directory"],
    "exclude": ["google_web_search", "web_fetch"]
  },
  "mcp": {"allowed": [], "excluded": ["*"]},
  "skills": {"enabled": false},
  "extensions": {"disabled": ["*"]},
  "security": {
    "blockGitExtensions": true,
    "allowedExtensions": [],
    "toolSandboxing": true,
    "environmentVariableRedaction": {
      "enabled": true,
      "blocked": ["NVIDIA_API_KEY", "AWS_SECRET_ACCESS_KEY"]
    }
  },
  "advanced": {"ignoreLocalEnv": true}
}
```

प्रभाव:

- `tools.core` बिल्ट-इन सेट को प्रतिबंधित करता है और थोड़ी कम प्राथमिकता पर कैच-ऑल डिनाय जोड़ता है।
- `mcp.excluded` हर MCP सर्वर को डिनाय करता है; `--allowed-mcp-server-names` इसे एक रन के लिए और संकीर्ण कर सकता है।
- स्किल्स और एक्सटेंशन अक्षम करने से रिपॉजिटरी के साथ बंडल एक्जीक्यूटेबल कंटेंट हट जाता है।
- `security.toolSandboxing` पूरी प्रोसेस के बजाय व्यक्तिगत टूल्स को आइसोलेट करता है।
- एनवायरनमेंट रिडैक्शन और `advanced.ignoreLocalEnv` सीक्रेट्स को कॉन्टेक्स्ट से बाहर रखते हैं।

## 5. प्रोसेस आइसोलेशन जोड़ें

### कंटेनर सैंडबॉक्स (macOS और Linux)

```bash
export M31A_SANDBOX=docker      # या podman, या ऑटो-डिटेक्ट के लिए true
```

चेकआउट से `npm run build:all` के साथ एक बार इमेज बनाएं। डिफॉल्ट इमेज `ghcr.io/eshanized/m31a-sandbox:0.2.0` है; `M31A_SANDBOX_IMAGE` से ओवरराइड करें। प्रोजेक्ट डायरेक्टरी और सिस्टम टेम्प डायरेक्टरी रीड-राइट माउंटेड हैं, और बनाई गई फाइलें आपके होस्ट यूजर को मैप होती हैं।

अतिरिक्त कंट्रोल:

| वेरिएबल | उद्देश्य |
| --- | --- |
| `SANDBOX_MOUNTS` | एक्स्ट्रा माउंट्स। |
| `SANDBOX_PORTS` | एक्सपोज्ड पोर्ट्स। |
| `SANDBOX_ENV` | एक्स्ट्रा एनवायरनमेंट वेरिएबल्स। |
| `M31A_SANDBOX_PROXY_COMMAND` | `:::8877` पर सुनने वाला प्रॉक्सी कमांड। |

### macOS Seatbelt

```bash
export SEATBELT_PROFILE=restrictive-closed
```

प्रोफाइल्स `permissive-*`, `restrictive-*`, और `strict-*` ग्रुप्स में आते हैं, प्रत्येक के `-open`, `-proxied`, और क्लोज्ड वेरिएंट्स के साथ। बिल्ट-इन परिभाषाएं `packages/cli/src/utils/sandboxBuiltinProfiles.ts` में रहती हैं। कस्टम प्रोफाइल के लिए `.m31a/sandbox-macos-<profile>.sb` बनाएं और `SEATBELT_PROFILE=<profile>` सेट करें।

### प्रॉक्सीड नेटवर्किंग

`M31A_SANDBOX_PROXY_COMMAND` को एक कमांड पर सेट करें जो पोर्ट `8877` पर प्रॉक्सी शुरू करता है। M31A इसे सैंडबॉक्स के साथ शुरू और बंद करता है। गंतव्यों को अलाउलिस्ट करने के लिए अपने नियंत्रण वाले प्रॉक्सी का उपयोग करें; `-proxied` Seatbelt प्रोफाइल्स और कंटेनर सैंडबॉक्स दोनों इसका समर्थन करते हैं।

## 6. वेरिफिकेशन चेकलिस्ट

कोई भी बदलाव स्वीकार करने से पहले यह चलाएं:

```bash
# TUI के अंदर मोड और प्रभावी नियमों की पुष्टि करें:
# /policies list
# /tools list
# /mcp list

# पुष्टि करें कि कुछ भी सैंडबॉक्स से बाहर नहीं निकला:
git status --short
git diff --stat

# पुष्टि करें कि सैंडबॉक्स सक्रिय है:
echo "$M31A_SANDBOX $SEATBELT_PROFILE"
```

फिर एजेंट से एक सुरक्षित रूप से ब्लॉक्ड एक्शन करने के लिए कहें, उदाहरण के लिए एक नेटवर्क फेच या प्रोजेक्ट के बाहर एक राइट। इसे पॉलिसी डिनायल या कन्फर्मेशन प्रॉम्प्ट प्राप्त होना चाहिए, कभी साइलेंट सक्सेस नहीं।

## 7. अनुशंसित वर्कफ्लो

1. कोई ट्रस्ट और कोई एक्सटेंशन के साथ `plan` मोड में रिव्यू करें।
2. यदि एडिट्स की आवश्यकता है, तो कंटेनर सैंडबॉक्स और `default` मोड उपयोग करें।
3. संकीर्ण कमांड प्रीफिक्स के साथ विशिष्ट टूल्स अनुमति दें; व्यापक "हमेशा अनुमति दें" से बचें।
4. सीक्रेट्स को होस्ट एनवायरनमेंट में रखें, सेटिंग्स और `M31A.md` से बाहर।
5. अविश्वसनीय कोड केवल डिस्पोजेबल क्लोन या वर्कट्री में चलाएं।
6. रिव्यू पूरा होने पर अस्थायी पॉलिसीज और ट्रस्ट एंट्रीज हटाएं।

::: warning
कंटेनर और Seatbelt ब्लास्ट रेडियस कम करते हैं; वे मैलिशियस कोड को सुरक्षित नहीं बनाते। हुक्स, MCP सर्वर, और एक्सटेंशन स्क्रिप्ट्स आपके विशेषाधिकारों के साथ एक्जीक्यूट होती हैं जब तक कि सैंडबॉक्स उन्हें सीमित न करे।
:::

## समस्या निवारण

| लक्षण | समाधान |
| --- | --- |
| बहुत सारे कन्फर्मेशन | YOLO पर स्विच करने के बजाय कमांड प्रीफिक्स द्वारा एक अलाउ नियम संकीर्ण करें। |
| जरूरी टूल गायब | `tools.core` और `tools.exclude` जांचें। |
| नेटवर्क कॉल डिनायड | एक प्रॉक्सीड प्रोफाइल और एक स्पष्ट प्रॉक्सी अलाउलिस्ट उपयोग करें। |
| सैंडबॉक्स सक्रिय नहीं | `M31A_SANDBOX` के लिए Docker/Podman आवश्यक; macOS Seatbelt ऑटो-डिटेक्ट करता है। |
| नियम लागू नहीं | `/policies list` से टियर प्रीसिडेंस जांचें। |

## अगले चरण

- हर वेरिएबल और प्रोफाइल के लिए [सैंडबॉक्सिंग](../guides/sandboxing.md) पढ़ें।
- प्रीसिडेंस के लिए [पॉलिसी मूल्यांकन](../concepts/policy-evaluation.md) पढ़ें।
- रीड-ओनली वर्कफ्लो के लिए [डिफ रिव्यू करें](./code-review.md) पढ़ें।