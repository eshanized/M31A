---
title: Impact और Native LSP के साथ कोड इंटेलिजेंस
description: सुरक्षित रिफैक्टरिंग के लिए संपादन से पहले M31A Impact डिपेंडेंसी ग्राफ़ को नेटिव LSP सिंबल रिज़ॉल्यूशन और रीनेम प्रीव्यू के साथ जोड़ें।
---

यह ट्यूटोरियल दिखाता है कि साझा कोड को संपादित करने से पहले **M31A Impact**
(नियतात्मक स्टैटिक डिपेंडेंसी ग्राफ़, git-डिफ ब्लास्ट रेडियस और LCOV कवरेज) और
**Native LSP** (लाइव लैंग्वेज-सर्वर डेफ़िनिशन, डायग्नोस्टिक्स और रीनेम प्रीव्यू) को
कैसे संयोजित करें।

## पूर्व-आवश्यकताएं

- किसी TypeScript, JavaScript, या Python रिपॉजिटरी में M31A `0.2.5` इंस्टॉल हो।
- आपके `PATH` पर एक stdio लैंग्वेज सर्वर (जैसे TypeScript/JavaScript के लिए
  `typescript-language-server` या Python के लिए `pyright-langserver`)। M31A कभी
  भी लैंग्वेज सर्वर को स्वतः इंस्टॉल नहीं करता; [Native LSP](/hi/guides/lsp) देखें।

## चरण 1: Impact इंडेक्स सिंक और जांचें

अपनी रिपॉजिटरी में एक इंटरैक्टिव सेशन शुरू करें और Impact कवरेज जांचें:

```text
/impact status
/impact index
```

M31A SHA-256 कंटेंट हैश का उपयोग करके समर्थित फाइलों को इंक्रीमेंटली इंडेक्स करता
है और अनुमान लगाने के बजाय किसी भी असमर्थित फाइल एक्सटेंशन या डायनामिक निर्माण का
स्पष्ट खुलासा करता है।

## चरण 2: संपादन से पहले ब्लास्ट रेडियस मापें

किसी साझा मॉड्यूल या सिंबल का सिग्नेचर बदलने से पहले जांचें कि उस पर कौन निर्भर है:

```text
/impact file packages/core/src/tools/tools.ts --compact
/impact symbol ImpactService --max-results 20
```

यह पता लगाने के लिए कि एक फाइल दूसरी फाइल पर क्यों निर्भर है:

```text
/impact explain packages/cli/src/ui/commands/impactCommand.ts packages/core/src/impact/service.ts
```

यदि वर्कस्पेस में `coverage/lcov.info` मौजूद है, तो M31A Impact स्वचालित रूप से
प्रभावित फाइलों और सिंबल्स पर लाइन कवरेज मैप करता है और अमापित कोड (`null`) को
`0%` कवरेज से स्पष्ट रूप से अलग रखता है।

## चरण 3: प्लान मोड में Native LSP के साथ जोड़ें

प्लान मोड (`Shift+Tab`) में स्विच करें और एजेंट से `lsp` का उपयोग करके बिना कोई
फाइल बदले सटीक सिंबल स्थान, कंपाइलर डायग्नोस्टिक्स और नॉन-डिस्ट्रक्टिव रीनेम
प्रीव्यू सत्यापित करने को कहें:

```text
Find all references to ImpactService, check current workspace diagnostics, and
preview renaming getStatus to fetchStatus using lsp without modifying any files.
```

चूंकि `impact_analysis` और `lsp` दोनों ही प्लान मोड में अनुमत रीड-ओनली
(`Kind.Search`) टूल्स हैं:

- `operation: "references"` के साथ `lsp` लाइव लैंग्वेज सर्वर से 1-आधारित
  वर्कस्पेस-सापेक्ष स्थान लौटाता है।
- `operation: "diagnostics"` लाइव टाइप त्रुटियाँ दिखाता है।
- `operation: "rename_preview"` डिस्क को छुए बिना एक `WorkspaceEdit` प्रीव्यू
  लौटाता है।

## चरण 4: बदलावों के बाद git डिफ इम्पैक्ट जांचें

`default` या `auto_edit` मोड में वापस स्विच करने और अपना रिफैक्टर लागू करने के
बाद, अपने अनकमिटेड या स्टेज्ड परिवर्तनों का ब्लास्ट रेडियस सत्यापित करें:

```text
/impact diff
/impact diff --staged --json
```

## अगले चरण

- भाषा कवरेज, LCOV इंटीग्रेशन और सीमाओं के लिए
  [Impact Analysis](/hi/guides/impact-analysis) पढ़ें।
- कस्टम सर्वर कॉन्फ़िगरेशन और सुरक्षा सीमाओं के लिए
  [Native LSP](/hi/guides/lsp) पढ़ें।
