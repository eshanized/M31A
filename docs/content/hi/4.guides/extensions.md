---
title: एक्सटेंशन
description: M31A एक्सटेंशन इंस्टॉल, लिंक, कॉन्फिगर, और ऑथर करें।
---

एक्सटेंशन कमांड्स, स्किल्स, एजेंट्स, MCP सर्वर्स, हुक्स, पॉलिसीज, और थीम्स को एक पुन: प्रयोज्य यूनिट में बंडल करते हैं। एक्सटेंशन मैनेजमेंट `packages/cli/src/config/extension-manager.ts` में लागू है।

## CLI कमांड्स

```bash
m31a extensions install <source>
m31a extensions uninstall <name>
m31a extensions list
m31a extensions update [name]
m31a extensions disable <name>
m31a extensions enable <name>
m31a extensions link <path>
m31a extensions new <name>
m31a extensions validate <path>
m31a extensions config <name>
```

`extension` `extensions` का एलायस है। एक `-e/--extensions` CLI फ्लैग चुनता है कि एक इनवोकेशन के लिए कौन से एक्सटेंशन लोड करने हैं; `-l/--list-extensions` उन्हें लिस्ट करता है और बाहर निकलता है।

TUI में, `/extensions` `list`, `update`, `disable`, `enable`, `install`, `link`, `uninstall`, `explore`, `reload`, और `config` सपोर्ट करता है।

## इंस्टॉलेशन स्रोत

- Git रिपॉजिटरीज़, क्लोन की गई और एक्सटेंशन लॉकफाइल में ट्रैक की गई।
- `link` के माध्यम से लोकल डायरेक्टरीज़, डेवलपमेंट के दौरान उपयोगी।
- आधिकारिक कैटलॉग (`https://m31a.tonmoyinfrastructure.org/extensions/registry.json`) से रजिस्ट्री एंट्रीज़, जब `experimental.extensionRegistry` सक्षम हो (`/extensions explore` के माध्यम से ब्राउज़ करने योग्य, या `experimental.extensionRegistryURI` / `M31A_EXTENSION_REGISTRY_URI` द्वारा कस्टमाइज़ करने योग्य)।

`security.blockGitExtensions` Git-आधारित इंस्टॉलेशन को पूरी तरह से ब्लॉक करता है, और `security.allowedExtensions` नियमित अभिव्यक्ति द्वारा स्रोतों को प्रतिबंधित करता है।

## बंडल्ड उदाहरण

रिपॉजिटरी में उदाहरण एक्सटेंशन `packages/cli/src/commands/extensions/examples/` और `bundle/examples/` के तहत शामिल हैं:

| उदाहरण | प्रदर्शित करता है |
| --- | --- |
| `custom-commands` | कस्टम स्लैश कमांड्स परिभाषित करना। |
| `exclude-tools` | टूल सेट प्रतिबंधित करना। |
| `hooks` | इवेंट हुक्स। |
| `mcp-server` | MCP सर्वर बंडल करना। |
| `policies` | पॉलिसी नियम। |
| `skills` | बंडल्ड एजेंट स्किल्स। |
| `themes-example` | कस्टम थीम्स। |

## सेटिंग्स

```json
{
  "extensions": {"disabled": []},
  "experimental": {
    "extensionManagement": true,
    "extensionConfig": true,
    "extensionRegistry": true,
    "extensionReloading": false
  },
  "admin": {"extensions": {}}
}
```

CLI को रीस्टार्ट किए बिना एक्सटेंशन लोड और अनलोड करने के लिए `extensionReloading` सक्षम करें। एडमिन सेटिंग्स एक्सटेंशन इंस्टॉलेशन और उपयोग को प्रतिबंधित कर सकती हैं।

## डेवलपमेंट टिप्स

- एक्सटेंशन शेयर करने से पहले `m31a extensions validate <path>` चलाएं।
- डेवलपमेंट के दौरान `link` उपयोग करें ताकि बदलाव बिना रीइंस्टॉल के पिक अप हों।
- क्रेडेंशियल्स को एक्सटेंशन कॉन्फिगरेशन से बाहर रखें; बजाय उनके लिए प्रॉम्प्ट करें।
- एक्सटेंशन हुक और MCP परिभाषाओं की समीक्षा करें जैसे आप एक्जीक्यूटेबल कोड की करेंगे।

## अगले चरण

व्यक्तिगत एक्सटेंशन पॉइंट्स के लिए [MCP](/hi/guides/mcp), [स्किल्स](/hi/guides/skills), और [हुक्स](/hi/guides/hooks) देखें।