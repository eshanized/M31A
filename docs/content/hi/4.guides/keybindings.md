---
title: कीबाइंडिंग्स
description: डिफॉल्ट M31A कीबोर्ड शॉर्टकट्स और उन्हें ओवरराइड कैसे करें।
---

M31A के शॉर्टकट्स `packages/cli/src/ui/key/keyBindings.ts` में परिभाषित हैं और ग्यारह श्रेणियों में समूहित हैं। UI में इन-ऐप शॉर्टकट सूची के लिए `?` दबाएं, या `/shortcuts` चलाएं।

नीचे दी गई तालिकाएँ `packages/cli/src/ui/key/keyBindings.ts` के default keybinding registry से बनाई गई हैं। UI में shortcut सूची के लिए `?` दबाएँ या `/shortcuts` चलाएँ।

## बुनियादी नियंत्रण

| कमांड | कार्य | कुंजियाँ |
| --- | --- | --- |
| `basic.confirm` | मौजूदा चयन या विकल्प की पुष्टि करें। | `Enter` |
| `basic.cancel` | डायलॉग बंद करें या मौजूदा फ़ोकस रद्द करें। | `Esc`<br />`Ctrl+[` |
| `basic.quit` | मौजूदा अनुरोध रद्द करें या इनपुट खाली होने पर CLI से बाहर निकलें। | `Ctrl+C` |
| `basic.exit` | इनपुट बफ़र खाली होने पर CLI से बाहर निकलें। | `Ctrl+D` |

## कर्सर मूवमेंट

| कमांड | कार्य | कुंजियाँ |
| --- | --- | --- |
| `cursor.home` | कर्सर को पंक्ति की शुरुआत में ले जाएँ। | `Ctrl+A`<br />`Home` |
| `cursor.end` | कर्सर को पंक्ति के अंत में ले जाएँ। | `Ctrl+E`<br />`End` |
| `cursor.up` | कर्सर को एक पंक्ति ऊपर ले जाएँ। | `Up` |
| `cursor.down` | कर्सर को एक पंक्ति नीचे ले जाएँ। | `Down` |
| `cursor.left` | कर्सर को एक अक्षर बाएँ ले जाएँ। | `Left` |
| `cursor.right` | कर्सर को एक अक्षर दाएँ ले जाएँ। | `Right`<br />`Ctrl+F` |
| `cursor.wordLeft` | कर्सर को एक शब्द बाएँ ले जाएँ। | `Ctrl+Left`<br />`Alt+Left`<br />`Alt+B` |
| `cursor.wordRight` | कर्सर को एक शब्द दाएँ ले जाएँ। | `Ctrl+Right`<br />`Alt+Right`<br />`Alt+F` |

## संपादन

| कमांड | कार्य | कुंजियाँ |
| --- | --- | --- |
| `edit.deleteRightAll` | कर्सर से पंक्ति के अंत तक का टेक्स्ट हटाएँ। | `Ctrl+K` |
| `edit.deleteLeftAll` | कर्सर से पंक्ति की शुरुआत तक का टेक्स्ट हटाएँ। | `Ctrl+U` |
| `edit.clear` | इनपुट फ़ील्ड का पूरा टेक्स्ट साफ़ करें। | `Ctrl+C` |
| `edit.deleteWordLeft` | पिछला शब्द हटाएँ। | `Ctrl+Backspace`<br />`Alt+Backspace`<br />`Ctrl+W` |
| `edit.deleteWordRight` | अगला शब्द हटाएँ। | `Ctrl+Delete`<br />`Alt+Delete`<br />`Alt+D` |
| `edit.deleteLeft` | बाईं ओर का अक्षर हटाएँ। | `Backspace`<br />`Ctrl+H` |
| `edit.deleteRight` | दाईं ओर का अक्षर हटाएँ। | `Delete`<br />`Ctrl+D` |
| `edit.undo` | टेक्स्ट का पिछला बदलाव वापस लें। | `Ctrl+Z`<br />`Alt+Z`<br />`Cmd/Win+Z` |
| `edit.redo` | वापस लिया गया बदलाव फिर से लागू करें। | `Ctrl+Shift+Z`<br />`Shift+Cmd/Win+Z`<br />`Alt+Shift+Z` |

## स्क्रॉलिंग

| कमांड | कार्य | कुंजियाँ |
| --- | --- | --- |
| `scroll.up` | कंटेंट को ऊपर स्क्रॉल करें। | `Shift+Up` |
| `scroll.down` | कंटेंट को नीचे स्क्रॉल करें। | `Shift+Down` |
| `scroll.home` | कंटेंट के सबसे ऊपर स्क्रॉल करें। | `Ctrl+Home`<br />`Shift+Home` |
| `scroll.end` | कंटेंट के सबसे नीचे स्क्रॉल करें। | `Ctrl+End`<br />`Shift+End` |
| `scroll.pageUp` | एक पेज ऊपर स्क्रॉल करें। | `Page Up` |
| `scroll.pageDown` | एक पेज नीचे स्क्रॉल करें। | `Page Down` |

## इतिहास और खोज

| कमांड | कार्य | कुंजियाँ |
| --- | --- | --- |
| `history.previous` | हिस्ट्री की पिछली एंट्री दिखाएँ। | `Ctrl+P` |
| `history.next` | हिस्ट्री की अगली एंट्री दिखाएँ। | `Ctrl+N` |
| `history.search.start` | हिस्ट्री में reverse search शुरू करें। | `Ctrl+R` |
| `history.search.submit` | चुना हुआ reverse-search परिणाम सबमिट करें। | `Enter` |
| `history.search.accept` | Reverse search के दौरान सुझाव स्वीकार करें। | `Tab` |

## नेविगेशन

| कमांड | कार्य | कुंजियाँ |
| --- | --- | --- |
| `nav.up` | सूची में चयन को एक स्थान ऊपर ले जाएँ। | `Up` |
| `nav.down` | सूची में चयन को एक स्थान नीचे ले जाएँ। | `Down` |
| `nav.dialog.up` | डायलॉग विकल्पों में ऊपर जाएँ। | `Up`<br />`K` |
| `nav.dialog.down` | डायलॉग विकल्पों में नीचे जाएँ। | `Down`<br />`J` |
| `nav.dialog.next` | डायलॉग में अगले आइटम या प्रश्न पर जाएँ। | `Tab` |
| `nav.dialog.previous` | डायलॉग में पिछले आइटम या प्रश्न पर जाएँ। | `Shift+Tab` |

## सुझाव और पूर्णता

| कमांड | कार्य | कुंजियाँ |
| --- | --- | --- |
| `suggest.accept` | इनलाइन सुझाव स्वीकार करें। | `Tab`<br />`Enter` |
| `suggest.focusPrevious` | पिछले completion विकल्प पर जाएँ। | `Up`<br />`Ctrl+P` |
| `suggest.focusNext` | अगले completion विकल्प पर जाएँ। | `Down`<br />`Ctrl+N` |
| `suggest.expand` | इनलाइन सुझाव को विस्तार दें। | `Right` |
| `suggest.collapse` | इनलाइन सुझाव को संक्षिप्त करें। | `Left` |

## टेक्स्ट इनपुट

| कमांड | कार्य | कुंजियाँ |
| --- | --- | --- |
| `input.submit` | मौजूदा prompt सबमिट करें। | `Enter` |
| `input.queueMessage` | मौजूदा कार्य पूरा होने के बाद चलाने के लिए prompt को queue में रखें। | `Tab` |
| `input.queuePrompt` | Agent के चलते समय Ctrl+Enter से मौजूदा prompt को queue में रखें। | `Ctrl+Enter` |
| `input.steer` | Ctrl+S से मौजूदा इनपुट को चल रहे turn में भेजकर उसकी दिशा तय करें। | `Ctrl+S` |
| `input.newline` | Prompt सबमिट किए बिना नई पंक्ति जोड़ें। | `Ctrl+Enter`<br />`Cmd/Win+Enter`<br />`Alt+Enter`<br />`Shift+Enter`<br />`Ctrl+J` |
| `input.openExternalEditor` | मौजूदा prompt या plan को external editor में खोलें। | `Ctrl+G`<br />`Ctrl+Shift+G` |
| `input.deprecatedOpenExternalEditor` | External editor खोलने का deprecated command। | `Ctrl+X` |
| `input.paste` | Clipboard से पेस्ट करें। | `Ctrl+V`<br />`Cmd/Win+V`<br />`Alt+V` |

## ऐप नियंत्रण

| कमांड | कार्य | कुंजियाँ |
| --- | --- | --- |
| `app.showErrorDetails` | विस्तृत error जानकारी के लिए debug console टॉगल करें। | `F12` |
| `app.showFullTodos` | पूरी TODO सूची टॉगल करें। | `Ctrl+T` |
| `app.toggleMarkdown` | Markdown rendering टॉगल करें। | `Alt+M` |
| `app.toggleMcpStatus` | Sidebar में MCP status section दिखाएँ या छिपाएँ। | `Alt+Shift+M` |
| `app.toggleCopyMode` | Alternate buffer mode में copy mode टॉगल करें। | `F9` |
| `app.toggleMouseMode` | Mouse mode (scrolling और clicking) टॉगल करें। | `Ctrl+S` |
| `app.toggleYolo` | Tool calls के लिए YOLO (auto-approval) mode टॉगल करें। | `Ctrl+Y` |
| `app.toggleSidebar` | Workspace sidebar की दृश्यता टॉगल करें। | `Alt+S`<br />`F10` |
| `app.cycleApprovalMode` | Approval modes के बीच बदलें: default, auto_edit और plan। Agent व्यस्त होने पर plan mode छोड़ दिया जाता है। | `Shift+Tab` |
| `app.showMoreLines` | Alternate buffer mode बंद होने पर content blocks को विस्तार दें या संक्षिप्त करें। | `Ctrl+O` |
| `app.expandPaste` | कर्सर placeholder पर होने पर paste placeholder को विस्तार दें या संक्षिप्त करें। | `Ctrl+O` |
| `app.focusShellInput` | M31A से active shell पर focus ले जाएँ। | `Tab` |
| `app.unfocusShellInput` | Shell से focus वापस M31A पर लाएँ। | `Shift+Tab` |
| `app.clearScreen` | Terminal screen साफ़ करके UI फिर से draw करें। | `Ctrl+L` |
| `app.restart` | Application को फिर से शुरू करें। | `R`<br />`Shift+R` |
| `app.suspend` | CLI को suspend करके background में भेजें। | `Ctrl+Z` |
| `app.showShellUnfocusWarning` | Shell input से focus हटाने का प्रयास होने पर चेतावनी दिखाएँ। | `Tab` |
| `app.voiceModePTT` | Voice Mode में बोलने के लिए दबाकर रखें। | `Space` |

## बैकग्राउंड शेल नियंत्रण

| कमांड | कार्य | कुंजियाँ |
| --- | --- | --- |
| `background.escape` | Background shell सूची बंद करें। | `Esc` |
| `background.select` | Background shell सूची में चयन की पुष्टि करें। | `Enter` |
| `background.toggle` | मौजूदा background shell की दृश्यता टॉगल करें। | `Ctrl+B` |
| `background.toggleList` | Background shell सूची टॉगल करें। | `Ctrl+L` |
| `background.kill` | सक्रिय background shell बंद करें। | `Ctrl+K` |
| `background.unfocus` | Background shell से focus M31A पर वापस लाएँ। | `Shift+Tab` |
| `background.unfocusList` | Background shell सूची से focus M31A पर वापस लाएँ। | `Tab` |
| `background.unfocusWarning` | Background shell से focus हटाने का प्रयास होने पर चेतावनी दिखाएँ। | `Tab` |
| `app.dumpFrame` | मौजूदा frame को snapshot के रूप में dump करें। | `F8` |
| `app.startRecording` | Session recording शुरू करें। | `F6` |
| `app.stopRecording` | Session recording रोकें। | `F7` |
| `app.openCommandPalette` | Fuzzy command palette खोलें। | `Ctrl+Shift+P`<br />`Alt+P` |
| `app.leaderKey` | Leader key chord prefix सक्रिय करें। | `Alt+X` |

## एक्सटेंशन नियंत्रण

| कमांड | कार्य | कुंजियाँ |
| --- | --- | --- |
| `extension.update` | उपलब्ध होने पर मौजूदा extension अपडेट करें। | `I` |
| `extension.link` | मौजूदा extension को local path से link करें। | `L` |

## कीबाइंडिंग्स कस्टमाइज़ करना

`~/.m31a/keybindings.json` बनाएं (पथ `Storage.getUserKeybindingsPath()` द्वारा रिपोर्ट किया जाता है)। एंट्रीज़ डिफॉल्ट्स पर मर्ज होती हैं। प्रत्येक एंट्री एक कमांड ID, एक `key` या `keys` सरणी नामित करती है, और विरासत में मिले डिफॉल्ट्स को हटाने के लिए एक कमांड को **नेगेट** कर सकती है:

```json
[
  {"command": "app.cycleApprovalMode", "key": "ctrl+shift+a"},
  {"command": "-basic.confirm", "key": "enter"},
  {"command": "app.openCommandPalette", "keys": ["ctrl+p", "alt+p"]}
]
```

अमान्य कमांड्स या बाइंडिंग्स लोड टाइम पर रिपोर्ट की जाती हैं। Vim मोड को सेटिंग्स में `general.vimMode` या `/vim` से सक्षम किया जा सकता है।

## अगले चरण

इन कीज़ द्वारा ट्रिगर की जाने वाली कमांड्स के लिए [स्लैश कमांड्स](/hi/guides/slash-commands) देखें।