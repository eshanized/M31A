---
title: एजेंट स्किल्स
description: 'पुन: प्रयोज्य निर्देशों और वर्कफ्लोज़ को खोजने योग्य एजेंट स्किल्स के रूप में पैकेज करें।'
---

एजेंट स्किल्स `SKILL.md` फाइल वाली डायरेक्टरीज़ हैं जिनमें YAML फ्रंट मैटर होता है। M31A उन्हें खोजता है, उनके नाम और विवरण मॉडल को प्रस्तुत करता है, और `activate_skill` टूल के माध्यम से मांग पर पूरी निर्देशों को लोड करता है।

## स्किल फाइल फॉर्मेट

```markdown
---
name: code-review
description: Review a diff for correctness, security, and style, then summarize findings.
---

# Code review

1. Inspect the diff with read-only tools.
2. Check error handling and boundary conditions.
3. Report findings ordered by severity.
```

`skillLoader.ts` फ्रंट मैटर से `name` और `description` पार्स करता है। `skillManager.ts` डिस्कवरी, इनेबलमेंट, और एडमिनिस्ट्रेटिव गेटिंग हैंडल करता है।

## डिस्कवरी प्रीसिडेंस

स्किल्स तीन स्रोतों से खोजी जाती हैं, क्रम में:

1. **एक्सटेंशन** — इंस्टॉल्ड एक्सटेंशन के साथ बंडल्ड स्किल्स,
2. **यूजर** — आपके प्रति-यूजर M31A डायरेक्टरी में स्किल्स,
3. **वर्कस्पेस** — वर्तमान प्रोजेक्ट में स्किल्स।

बाद के स्कोप नाम से पहले वालों को ओवरराइड कर सकते हैं।

## CLI मैनेजमेंट

```bash
m31a skills list [--all]
m31a skills enable <name>
m31a skills disable <name> [--scope]
m31a skills install <source> [--scope] [--path]
m31a skills link <path>
m31a skills uninstall <name> [--scope]
```

TUI में, `/skills list|link|disable|enable|reload` उपयोग करें। कमांड स्किल्स फीचर सेटिंग द्वारा गेटेड है।

## सेटिंग्स

```json
{
  "skills": {"enabled": true, "disabled": []},
  "admin": {"skills": {}}
}
```

`skills.enabled` डिफॉल्ट `true` है। `skills.disabled` उन स्किल नामों को सूचीबद्ध करता है जो लोड नहीं होने चाहिए। एडमिन सेटिंग्स प्रतिबंधित कर सकती हैं कि कौन सी स्किल्स अनुमत हैं।

## बिल्ट-इन स्किल्स

कोर पैकेज `packages/core/src/skills/builtin/` के तहत बिल्ट-इन स्किल्स शिप करता है, जिसमें `skill-creator` और `antigravity-support` शामिल हैं। उदाहरण स्किल्स `bundle/examples/skills/` के तहत भी बंडल्ड हैं।

## सर्वोत्तम प्रथाएं

- `description` को सटीक रखें — यह वही है जो मॉडल यह तय करने के लिए उपयोग करता है कि स्किल कब सक्रिय करनी है।
- पूरी प्रक्रिया को मार्कडाउन बॉडी में रखें, फ्रंट मैटर में नहीं।
- स्किल कॉन्टेंट को भरोसेमंद प्रोजेक्ट कोड मानें; इसे इनेबल करने से पहले समीक्षा करें।

## अगले चरण

अन्य एसेट्स के साथ स्किल्स वितरित करने के लिए [एक्सटेंशन](./extensions.md) देखें।