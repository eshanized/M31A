---
title: एक्सटेंशन मैनिफेस्ट
description: m31a-extension.json फील्ड्स, योगदान डायरेक्टरीज़, इंस्टॉल मेटाडेटा, और वेरिएबल हाइड्रेशन।
---

एक एक्सटेंशन `~/.m31a/extensions/<name>/` के तहत इंस्टॉल की गई एक डायरेक्टरी है जिसमें **`m31a-extension.json`** नामक एक मैनिफेस्ट होता है। लोडर `packages/cli/src/config/extension.ts` और `extension-manager.ts` हैं।

## मिनिमल मैनिफेस्ट

```json
{
  "name": "my-extension",
  "version": "1.0.0"
}
```

`name` और `version` दोनों आवश्यक हैं।

## मैनिफेस्ट फील्ड्स

| फील्ड | टाइप | उद्देश्य |
| --- | --- | --- |
| `name` | स्ट्रिंग | आवश्यक; लोड पर वैलिडेटेड। |
| `version` | स्ट्रिंग | आवश्यक। |
| `mcpServers` | ऑब्जेक्ट | एक्सटेंशन द्वारा योगदान की गई नामित MCP सर्वर परिभाषाएं। |
| `contextFileName` | स्ट्रिंग या सरणी | अतिरिक्त कॉन्टेक्स्ट फाइलें। |
| `excludeTools` | सरणी | एक्सटेंशन सक्रिय होने पर छुपाए गए टूल्स। |
| `settings` | सरणी | `${...}` वेरिएबल्स के साथ यूजर-कॉन्फिगरेबल सेटिंग्स। |
| `themes` | सरणी | कस्टम थीम परिभाषाएं। |
| `plan.directory` | स्ट्रिंग | प्लान आर्टिफैक्ट डायरेक्टरी; रिलेटिव होनी चाहिए और इसमें `..` नहीं हो सकता। |
| `migratedTo` | स्ट्रिंग | माइग्रेशन मार्कर। |

एक सेटिंग एंट्री में `name`, `description`, `envVar`, और वैकल्पिक `sensitive` होता है। संवेदनशील मान OS कीचेन में जाते हैं; अन्य मान एक्सटेंशन की `.env` फाइल में जाते हैं। वर्कस्पेस मान यूजर मानों पर प्राथमिकता लेते हैं।

मैनिफेस्ट में `${...}` वेरिएबल्स `extensionPath`, `workspacePath`, पथ सेपरेटर, और `/` से हाइड्रेटेड होते हैं।

## योगदान डायरेक्टरीज़

ये एक्सटेंशन फोल्डर से खोजी जाती हैं बजाय मैनिफेस्ट में घोषित होने के:

| पथ | योगदान |
| --- | --- |
| `skills/` | `SKILL.md` के साथ एजेंट स्किल्स। |
| `agents/` | एजेंट परिभाषाएं। |
| `hooks/hooks.json` | हुक परिभाषाएं `{ "hooks": { "<Event>": [...] } }` के रूप में आकार में, केवल जब `hooksConfig.enabled` true हो तब लोड होती हैं। |
| `commands/*.toml` | कस्टम स्लैश कमांड्स। |
| `policies/*.toml` | पॉलिसी नियम। एक्सटेंशन नियम `allow` या YOLO नहीं दे सकते। |

थीम्स मैनिफेस्ट के `themes` सरणी में घोषित होती हैं।

## इंस्टॉल मेटाडेटा

इंस्टॉल्ड एक्सटेंशन में `.m31a-extension-install.json` होता है:

```json
{
  "source": "https://github.com/owner/repo.git",
  "type": "git",
  "ref": "main",
  "autoUpdate": true
}
```

`type` `git`, `local`, `link`, या `github-release` है; GitHub रिलीज इंस्टॉल `releaseTag` भी स्टोर करते हैं। सोर्स विकल्पों में `allowPreRelease` शामिल है। एक लॉक फाइल `<extensionsDir>/<name>.lock` के रूप में `proper-lockfile` के माध्यम से बनाई जाती है।

## एक्सटेंशन मैनेज करना

```bash
m31a extensions install <source>
m31a extensions list
m31a extensions link <path>
m31a extensions validate <path>
m31a extensions update [name]
m31a extensions disable <name>
m31a extensions enable <name>
```

एक इनवोकेशन के लिए कौन से एक्सटेंशन लोड हों, इसे सीमित करने के लिए `m31a -e <list>` उपयोग करें और उन्हें लिस्ट करने के लिए `-l`। TUI में, `/extensions` CLI ऑपरेशन्स के अलावा `explore`, `reload`, और `config` प्रदान करता है।

## सुरक्षा

- हुक और MCP परिभाषाओं की समीक्षा एक्जीक्यूटेबल कोड की तरह करें।
- `security.blockGitExtensions` Git-आधारित इंस्टॉल्स ब्लॉक करता है; `security.allowedExtensions` रेगुलर एक्सप्रेशन द्वारा स्रोतों को प्रतिबंधित करता है।
- `admin.extensions` के तहत एडमिन सेटिंग्स संगठन पॉलिसी लागू कर सकती हैं।

## अगले चरण

[एक्सटेंशन](../guides/extensions.md) और `packages/cli/src/commands/extensions/examples/` के तहत बंडल्ड उदाहरण देखें।