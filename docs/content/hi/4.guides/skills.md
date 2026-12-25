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

स्किल्स दो स्रोतों से खोजी जाती हैं, क्रम में:
1. **यूजर** — आपके प्रति-यूजर M31A डायरेक्टरी में स्किल्स,
2. **वर्कस्पेस** — वर्तमान प्रोजेक्ट में स्किल्स।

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

TUI में, `/skills list|activity|link|disable|enable|reload` उपयोग करें। कमांड स्किल्स फीचर सेटिंग द्वारा गेटेड है। `/skills activity` इस सेशन की स्किल उपलब्धता और एक्टिवेशन हिस्ट्री दिखाता है, जो कॉन्फ़िगरेबल `skill-activity` साइडबार सेक्शन में भी दिखती है।

## सेटिंग्स

```json
{
  "skills": {"enabled": true, "disabled": []},
  "admin": {"skills": {}}
}
```

`skills.enabled` डिफॉल्ट `true` है। `skills.disabled` उन स्किल नामों को सूचीबद्ध करता है जो लोड नहीं होने चाहिए। एडमिन सेटिंग्स प्रतिबंधित कर सकती हैं कि कौन सी स्किल्स अनुमत हैं।

## बिल्ट-इन स्किल्स

कोर पैकेज `packages/core/src/skills/builtin/` के तहत 20 बिल्ट-इन स्किल्स शिप करता है, जिनमें `skill-creator`, वेब-डेवलपमेंट पैक (`frontend-design`, `frontend-foundations`, `nextjs`, `react-patterns`, `vue-nuxt`, `svelte-sveltekit`, `angular`, `astro-vite`, `styling-systems`, `web-accessibility`, `web-performance`, `browser-testing`), और बैकएंड/API (`backend-api`), Python (`python-development`), डेटाबेस (`database-design`), DevOps (`devops-delivery`), मोबाइल (`mobile-development`), डॉक्यूमेंटेशन (`documentation-writing`), और टेस्टिंग (`testing-quality`) पैक शामिल हैं। उदाहरण स्किल्स `bundle/examples/skills/` के तहत भी बंडल्ड हैं।

`m31a skills list` और `/skills list` डिफ़ॉल्ट रूप से बिल्ट-इन स्किल्स अलग ग्रुप में दिखाते हैं। डिटेक्टेड प्रोजेक्ट प्रोफाइल से मेल खाने वाली टैग्ड स्किल्स `[Matches project]` के रूप में चिह्नित होती हैं। `ProjectProfileService` (`packages/core/src/project-profile/`) मैनिफेस्ट और लॉकफाइलों से सीमित, रीड-ओनली स्टैक डिटेक्शन करता है (कोड चलाए बिना, सिमलिंक फॉलो किए बिना या `.env*` पढ़े बिना) और वर्तमान टास्क के साथ मिलकर यह तय करता है कि कौन सी टैग्ड स्किल्स मॉडल को विज्ञापित की जाएं। स्किल्स फ्रंटमैटर में वैकल्पिक `applicability` टैग सूची से इस मैचिंग में शामिल हो सकती हैं; अनटैग्ड स्किल्स हमेशा विज्ञापित होती हैं।

## सर्वोत्तम प्रथाएं

- `description` को सटीक रखें — यह वही है जो मॉडल यह तय करने के लिए उपयोग करता है कि स्किल कब सक्रिय करनी है।
- पूरी प्रक्रिया को मार्कडाउन बॉडी में रखें, फ्रंट मैटर में नहीं।
- स्किल कॉन्टेंट को भरोसेमंद प्रोजेक्ट कोड मानें; इसे इनेबल करने से पहले समीक्षा करें।

## अगले चरण

