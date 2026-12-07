---
title: एक कस्टम एक्सटेंशन पैकेज करें
description: एक स्लैश कमांड, स्किल, MCP सर्वर, हुक, और पॉलिसी को एक एक्सटेंशन में बंडल करें, फिर इसे वैलिडेट और लिंक करें।
---

एक एक्सटेंशन `m31a-extension.json` और वैकल्पिक एसेट्स वाली एक डायरेक्टरी है। यह ट्यूटोरियल पिछले ट्यूटोरियल के टुकड़ों को एक इंस्टॉल करने योग्य यूनिट में असेंबल करता है।

## पूर्वापेक्षाएं

- [कस्टम स्किल](/hi/tutorials/custom-skill), [कस्टम हुक](/hi/tutorials/custom-hook), और [कस्टम MCP सर्वर](/hi/tutorials/custom-mcp-server) के माध्यम से काम करें, या `bundle/examples/` से उदाहरण एसेट्स कॉपी करें।
- [एक्सटेंशन](/hi/guides/extensions) और [एक्सटेंशन मॉडल](/hi/concepts/extension-model) पढ़ें।

## 1. डायरेक्टरी स्कैफोल्ड करें

```bash
mkdir -p /tmp/m31a-team-ext/{commands,skills/echo-guide,hooks,policies,scripts}
cd /tmp/m31a-team-ext
```

`m31a-extension.json` बनाएं:

```json
{
  "name": "m31a-team-ext",
  "version": "1.0.0",
  "mcpServers": {
    "echo-demo": {
      "command": "node",
      "args": ["${extensionPath}${/}scripts/echo-server.js"],
      "cwd": "${extensionPath}",
      "timeout": 30000
    }
  },
  "excludeTools": []
}
```

`${extensionPath}`, `${workspacePath}`, और `${/}` लोड टाइम पर हाइड्रेटेड होते हैं। एक्सटेंशन में `mcp add` की आवश्यकता नहीं है; सर्वर परिभाषा मैनिफेस्ट का हिस्सा है।

## 2. एक स्लैश कमांड जोड़ें

`commands/team/summary.toml` बनाएं:

```toml
prompt = """
Summarize the current repository for `{{args}}`.
List the main packages, build commands, and test commands.
"""
```

कमांड नाम `commands/` के सापेक्ष पथ से प्राप्त होता है, इसलिए यह `team` ग्रुप के तहत `/summary` है। कमांड फाइलें यूजर, प्रोजेक्ट, और एक्सटेंशन डायरेक्टरी से उस क्रम में लोड होती हैं; विरोधाभासी एक्सटेंशन कमांड्स को चुपचाप यूजर कमांड्स को रिप्लेस करने के बजाय रीनेम किया जाता है।

## 3. एक स्किल जोड़ें

`skills/echo-guide/SKILL.md` बनाएं:

```markdown
---
name: echo-guide
description: Explain how to call the echo-demo MCP server and interpret its response.
---

# Echo guide

1. Confirm the server is listed with `/mcp list`.
2. Inspect its schema with `/mcp schema`.
3. Call the `echo` tool with a short `message` argument.
4. Report the exact text returned; do not paraphrase it.
```

स्किल एक्सटेंशन स्कोप पर खोजी जाएगी, यूजर और वर्कस्पेस स्किल्स से पहले। फ्रंट मैटर कंस्ट्रेंट्स के लिए [कस्टम स्किल](/hi/tutorials/custom-skill) देखें।

## 4. एक MCP सर्वर जोड़ें

[कस्टम MCP सर्वर](/hi/tutorials/custom-mcp-server) से मिनिमल सर्वर को `scripts/echo-server.js` में कॉपी करें। इसे stdout-क्लीन रखें: प्रोटोकॉल ट्रैफिक ही एकमात्र stdout आउटपुट होना चाहिए।

## 5. एक हुक जोड़ें

`hooks/hooks.json` बनाएं:

```json
{
  "hooks": {
    "SessionStart": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node ${extensionPath}${/}scripts/on-start.cjs"
          }
        ]
      }
    ]
  }
}
```

और `scripts/on-start.cjs`:

```javascript
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
fs.appendFileSync(
  path.join(os.tmpdir(), 'm31a-extension-hooks.log'),
  `${new Date().toISOString()} session started\n`,
);
process.stdout.write('{}');
```

यह बंडल्ड `hooks` उदाहरण को दर्शाता है। हुक्स केवल तभी पढ़े जाते हैं जब `hooksConfig.enabled` true हो, और एक्सटेंशन हुक्स किसी भी कॉन्फिगर एक्सटेंशन सेटिंग्स के साथ हाइड्रेटेड होते हैं।

::warning
हुक कमांड्स आपके विशेषाधिकारों के साथ चलती हैं। एक्सटेंशन हुक्स की समीक्षा ठीक उसी तरह करें जैसे आप एक्जीक्यूटेबल कोड की करेंगे, और लॉग टार्गेट को डिस्पोजेबल रखें।
::

## 6. एक पॉलिसी जोड़ें (वैकल्पिक)

`policies/policies.toml` बनाएं:

```toml
[[rule]]
toolName = "grep_search"
argsPattern = "(\\.env|id_rsa)"
decision = "deny"
priority = 200
denyMessage = "Sensitive file search is blocked by m31a-team-ext."
```

एक्सटेंशन पॉलिसीज टियर 2 पर रहती हैं। `ALLOW` निर्णय और YOLO-मोड नियम लोड होने पर हटा दिए जाते हैं, इसलिए एक एक्सटेंशन केवल अनुमतियों को सख्त कर सकता है। [पॉलिसी मूल्यांकन](/hi/concepts/policy-evaluation) देखें।

## 7. वैलिडेट करें

```bash
m31a extensions validate /tmp/m31a-team-ext
```

वैलिडेशन मैनिफेस्ट, वर्जन, कॉन्टेक्स्ट फाइल पथ, और MCP सर्वर ट्रांसपोर्ट परिभाषाओं की जांच करता है। यह आपके हुक्स या MCP सर्वर को एक्जीक्यूट नहीं करता; `node scripts/echo-server.js` और `node scripts/on-start.cjs` से अलग से स्मोक-टेस्ट करें।

## 8. लिंक और वेरिफाई करें

```bash
m31a extensions link /tmp/m31a-team-ext
m31a extensions list
```

लिंकिंग सोर्स डायरेक्टरी को जगह पर रखती है, इसलिए एडिट्स बिना रीइंस्टॉल के पिक अप हो जाती हैं। वन-ऑफ रन के लिए आप एक्सटेंशन को स्पष्ट रूप से भी चुन सकते हैं:

```bash
m31a -e m31a-team-ext --list-extensions
```

TUI शुरू करें और प्रत्येक एसेट की जांच करें:

```text
/extensions list
/skills list
/mcp list
/mcp schema
/policies list
/hooks panel
/summary "this repository"
```

अपेक्षित अवलोकन:

- एक्सटेंशन सक्षम और लिस्टेड है;
- `echo-guide` स्किल लिस्ट में दिखाई देता है;
- `echo-demo` अपने `echo` टूल स्कीमा के साथ दिखाई देता है;
- एक्सटेंशन पॉलिसी `/policies list` में दिखाई देती है;
- `SessionStart` `/hooks panel` में दिखाई देता है;
- `/summary` बंडल्ड कमांड चलाता है।

स्टार्टअप के बाद हुक लॉग जांचें:

```bash
cat /tmp/m31a-extension-hooks.log
```

## 9. सक्षमता और वितरण

सक्षमता `extension-enablement.json` में प्रति एक्सटेंशन ट्रैक की जाती है, पथ ओवरराइड और यूजर/वर्कस्पेस स्कोप के साथ:

```bash
m31a extensions disable m31a-team-ext
m31a extensions enable m31a-team-ext
```

`-e none` एक इनवोकेशन के लिए सभी एक्सटेंशन अक्षम करता है। `extensions.disabled`, `security.blockGitExtensions`, और `security.allowedExtensions` स्थायी कंट्रोल प्रदान करते हैं। TUI के अंदर हॉट `enable`, `disable`, और `reload` के लिए `experimental.extensionReloading` आवश्यक है।

एक्सटेंशन को वितरित करने के लिए, डायरेक्टरी को एक Git रिपॉजिटरी में कमिट करें और `m31a extensions install <source>` उपयोग करें। क्रेडेंशियल्स को मैनिफेस्ट से बाहर रखें; बजाय `settings` परिभाषाओं और एनवायरनमेंट वेरिएबल्स का उपयोग करें।

## समस्या निवारण

| लक्षण | समाधान |
| --- | --- |
| `validate` वर्जन पर विफल | सेमवेर जैसे `1.0.0` उपयोग करें। |
| MCP सर्वर लिस्टेड नहीं | हाइड्रेटेड `${extensionPath}` पथ और `mcp.excluded` जांचें। |
| स्किल दृश्यमान नहीं | `skills/<name>/SKILL.md` और `skills.disabled` की पुष्टि करें। |
| हुक फायर नहीं हो रहा | `hooksConfig.enabled` और `hooks/hooks.json` नेस्टिंग जांचें। |
| पॉलिसी नियम अनदेखा | एक्सटेंशन से `ALLOW` नियम जानबूझकर त्याग दिए जाते हैं। |

## अगले चरण

- इंस्टॉलेशन स्रोतों के लिए [एक्सटेंशन](/hi/guides/extensions) पढ़ें।
- थर्ड-पार्टी एक्सटेंशन इंस्टॉल करने से पहले [सैंडबॉक्स हार्डनिंग](/hi/tutorials/sandbox-hardening) पढ़ें।
- एक एक्सटेंशन-चालित रन क्या रिकॉर्ड करता है, इसके लिए [सेशन स्टोरेज](/hi/concepts/session-storage) पढ़ें।