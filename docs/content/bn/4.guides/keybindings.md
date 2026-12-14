---
title: কীবাইন্ডিং
description: ডিফল্ট M31A কীবোর্ড শর্টকাট এবং সেগুলোকে ওভাররাইড করার উপায়।
---

M31A-এর শর্টকাট `packages/cli/src/ui/key/keyBindings.ts`-এ ডিফাইন করা আছে এবং এগারোটি ক্যাটগরিতে গ্রুপ করা আছে। UI-তে ইন-অ্যাপ শর্টকাট লিস্টের জন্য `?` চাপুন, অথবা `/shortcuts` চালান।

নিচের টেবিলগুলো `packages/cli/src/ui/key/keyBindings.ts`-এর default keybinding registry থেকে তৈরি। UI-তে শর্টকাট তালিকার জন্য `?` চাপুন, অথবা `/shortcuts` চালান।

## মৌলিক নিয়ন্ত্রণ

| কমান্ড | কাজ | কী |
| --- | --- | --- |
| `basic.confirm` | বর্তমান নির্বাচন বা পছন্দ নিশ্চিত করুন। | `Enter` |
| `basic.cancel` | ডায়ালগ বন্ধ করুন বা বর্তমান ফোকাস বাতিল করুন। | `Esc`<br />`Ctrl+[` |
| `basic.quit` | বর্তমান অনুরোধ বাতিল করুন অথবা ইনপুট খালি থাকলে CLI থেকে বের হন। | `Ctrl+C` |
| `basic.exit` | ইনপুট বাফার খালি থাকলে CLI থেকে বের হন। | `Ctrl+D` |

## কার্সর চলাচল

| কমান্ড | কাজ | কী |
| --- | --- | --- |
| `cursor.home` | কার্সরকে লাইনের শুরুতে নিন। | `Ctrl+A`<br />`Home` |
| `cursor.end` | কার্সরকে লাইনের শেষে নিন। | `Ctrl+E`<br />`End` |
| `cursor.up` | কার্সরকে এক লাইন ওপরে নিন। | `Up` |
| `cursor.down` | কার্সরকে এক লাইন নিচে নিন। | `Down` |
| `cursor.left` | কার্সরকে এক অক্ষর বামে নিন। | `Left` |
| `cursor.right` | কার্সরকে এক অক্ষর ডানে নিন। | `Right`<br />`Ctrl+F` |
| `cursor.wordLeft` | কার্সরকে এক শব্দ বামে নিন। | `Ctrl+Left`<br />`Alt+Left`<br />`Alt+B` |
| `cursor.wordRight` | কার্সরকে এক শব্দ ডানে নিন। | `Ctrl+Right`<br />`Alt+Right`<br />`Alt+F` |

## সম্পাদনা

| কমান্ড | কাজ | কী |
| --- | --- | --- |
| `edit.deleteRightAll` | কার্সার থেকে লাইনের শেষ পর্যন্ত মুছে দিন। | `Ctrl+K` |
| `edit.deleteLeftAll` | কার্সার থেকে লাইনের শুরু পর্যন্ত মুছে দিন। | `Ctrl+U` |
| `edit.clear` | ইনপুট ক্ষেত্রের সব লেখা মুছে দিন। | `Ctrl+C` |
| `edit.deleteWordLeft` | আগের শব্দটি মুছে দিন। | `Ctrl+Backspace`<br />`Alt+Backspace`<br />`Ctrl+W` |
| `edit.deleteWordRight` | পরের শব্দটি মুছে দিন। | `Ctrl+Delete`<br />`Alt+Delete`<br />`Alt+D` |
| `edit.deleteLeft` | বাম পাশের অক্ষরটি মুছে দিন। | `Backspace`<br />`Ctrl+H` |
| `edit.deleteRight` | ডান পাশের অক্ষরটি মুছে দিন। | `Delete`<br />`Ctrl+D` |
| `edit.undo` | সর্বশেষ লেখা পরিবর্তনটি ফিরিয়ে নিন। | `Ctrl+Z`<br />`Alt+Z`<br />`Cmd/Win+Z` |
| `edit.redo` | ফিরিয়ে নেওয়া পরিবর্তনটি আবার প্রয়োগ করুন। | `Ctrl+Shift+Z`<br />`Shift+Cmd/Win+Z`<br />`Alt+Shift+Z` |

## স্ক্রোলিং

| কমান্ড | কাজ | কী |
| --- | --- | --- |
| `scroll.up` | কনটেন্ট ওপরে স্ক্রোল করুন। | `Shift+Up` |
| `scroll.down` | কনটেন্ট নিচে স্ক্রোল করুন। | `Shift+Down` |
| `scroll.home` | কনটেন্টের একেবারে ওপরে স্ক্রোল করুন। | `Ctrl+Home`<br />`Shift+Home` |
| `scroll.end` | কনটেন্টের একেবারে নিচে স্ক্রোল করুন। | `Ctrl+End`<br />`Shift+End` |
| `scroll.pageUp` | এক পৃষ্ঠা ওপরে স্ক্রোল করুন। | `Page Up` |
| `scroll.pageDown` | এক পৃষ্ঠা নিচে স্ক্রোল করুন। | `Page Down` |

## ইতিহাস ও অনুসন্ধান

| কমান্ড | কাজ | কী |
| --- | --- | --- |
| `history.previous` | ইতিহাসের আগের এন্ট্রি দেখান। | `Ctrl+P` |
| `history.next` | ইতিহাসের পরের এন্ট্রি দেখান। | `Ctrl+N` |
| `history.search.start` | ইতিহাসে reverse search শুরু করুন। | `Ctrl+R` |
| `history.search.submit` | নির্বাচিত reverse-search ফলাফল জমা দিন। | `Enter` |
| `history.search.accept` | Reverse search চলাকালে একটি সাজেশন গ্রহণ করুন। | `Tab` |

## নেভিগেশন

| কমান্ড | কাজ | কী |
| --- | --- | --- |
| `nav.up` | তালিকায় নির্বাচন এক ধাপ ওপরে নিন। | `Up` |
| `nav.down` | তালিকায় নির্বাচন এক ধাপ নিচে নিন। | `Down` |
| `nav.dialog.up` | ডায়ালগের বিকল্পগুলোর মধ্যে ওপরে যান। | `Up`<br />`K` |
| `nav.dialog.down` | ডায়ালগের বিকল্পগুলোর মধ্যে নিচে যান। | `Down`<br />`J` |
| `nav.dialog.next` | ডায়ালগে পরের আইটেম বা প্রশ্নে যান। | `Tab` |
| `nav.dialog.previous` | ডায়ালগে আগের আইটেম বা প্রশ্নে যান। | `Shift+Tab` |

## সাজেশন ও কমপ্লিশন

| কমান্ড | কাজ | কী |
| --- | --- | --- |
| `suggest.accept` | ইনলাইন সাজেশন গ্রহণ করুন। | `Tab`<br />`Enter` |
| `suggest.focusPrevious` | আগের completion বিকল্পে যান। | `Up`<br />`Ctrl+P` |
| `suggest.focusNext` | পরের completion বিকল্পে যান। | `Down`<br />`Ctrl+N` |
| `suggest.expand` | ইনলাইন সাজেশন প্রসারিত করুন। | `Right` |
| `suggest.collapse` | ইনলাইন সাজেশন গুটিয়ে নিন। | `Left` |

## টেক্সট ইনপুট

| কমান্ড | কাজ | কী |
| --- | --- | --- |
| `input.submit` | বর্তমান prompt জমা দিন। | `Enter` |
| `input.queueMessage` | বর্তমান কাজ শেষ হলে চালানোর জন্য prompt queue-তে রাখুন। | `Tab` |
| `input.queuePrompt` | Agent চলার সময় Ctrl+Enter দিয়ে বর্তমান prompt queue-তে রাখুন। | `Ctrl+Enter` |
| `input.steer` | Ctrl+S দিয়ে চলমান turn-এ বর্তমান ইনপুট পাঠিয়ে সেটির দিকনির্দেশ দিন। | `Ctrl+S` |
| `input.newline` | Prompt জমা না দিয়ে নতুন লাইন যোগ করুন। | `Ctrl+Enter`<br />`Cmd/Win+Enter`<br />`Alt+Enter`<br />`Shift+Enter`<br />`Ctrl+J` |
| `input.openExternalEditor` | বর্তমান prompt বা plan external editor-এ খুলুন। | `Ctrl+G`<br />`Ctrl+Shift+G` |
| `input.deprecatedOpenExternalEditor` | External editor খোলার deprecated কমান্ড। | `Ctrl+X` |
| `input.paste` | Clipboard থেকে পেস্ট করুন। | `Ctrl+V`<br />`Cmd/Win+V`<br />`Alt+V` |

## অ্যাপ নিয়ন্ত্রণ

| কমান্ড | কাজ | কী |
| --- | --- | --- |
| `app.showErrorDetails` | বিস্তারিত error তথ্যের জন্য debug console টগল করুন। | `F12` |
| `app.showFullTodos` | সম্পূর্ণ TODO তালিকা টগল করুন। | `Ctrl+T` |
| `app.toggleMarkdown` | Markdown rendering টগল করুন। | `Alt+M` |
| `app.toggleMcpStatus` | Sidebar-এর MCP status section দেখান বা লুকান। | `Alt+Shift+M` |
| `app.toggleCopyMode` | Copy mode টগল করুন (alternate buffer mode-এ)। | `F9` |
| `app.toggleMouseMode` | Mouse mode (scrolling ও clicking) টগল করুন। | `Ctrl+S` |
| `app.toggleYolo` | Tool call-এর জন্য YOLO (auto-approval) mode টগল করুন। | `Ctrl+Y` |
| `app.toggleSidebar` | Workspace sidebar-এর দৃশ্যমানতা টগল করুন। | `Alt+S`<br />`F10` |
| `app.cycleApprovalMode` | Approval mode ঘুরিয়ে নির্বাচন করুন: default, auto_edit এবং plan। Agent ব্যস্ত থাকলে plan mode বাদ যায়। | `Shift+Tab` |
| `app.showMoreLines` | Alternate buffer mode বন্ধ থাকলে content block প্রসারিত বা গুটিয়ে নিন। | `Ctrl+O` |
| `app.expandPaste` | কার্সার placeholder-এর ওপর থাকলে paste placeholder প্রসারিত বা গুটিয়ে নিন। | `Ctrl+O` |
| `app.focusShellInput` | M31A থেকে active shell-এ focus সরান। | `Tab` |
| `app.unfocusShellInput` | Shell থেকে focus আবার M31A-তে ফেরান। | `Shift+Tab` |
| `app.clearScreen` | Terminal screen পরিষ্কার করে UI আবার আঁকুন। | `Ctrl+L` |
| `app.restart` | অ্যাপ্লিকেশন পুনরায় চালু করুন। | `R`<br />`Shift+R` |
| `app.suspend` | CLI suspend করে background-এ পাঠান। | `Ctrl+Z` |
| `app.showShellUnfocusWarning` | Shell input থেকে focus সরানোর চেষ্টা করলে সতর্কতা দেখান। | `Tab` |
| `app.voiceModePTT` | Voice Mode-এ কথা বলার জন্য চেপে ধরে রাখুন। | `Space` |

## ব্যাকগ্রাউন্ড শেল নিয়ন্ত্রণ

| কমান্ড | কাজ | কী |
| --- | --- | --- |
| `background.escape` | Background shell তালিকা বন্ধ করুন। | `Esc` |
| `background.select` | Background shell তালিকায় নির্বাচন নিশ্চিত করুন। | `Enter` |
| `background.toggle` | বর্তমান background shell-এর দৃশ্যমানতা টগল করুন। | `Ctrl+B` |
| `background.toggleList` | Background shell তালিকা টগল করুন। | `Ctrl+L` |
| `background.kill` | সক্রিয় background shell বন্ধ করুন। | `Ctrl+K` |
| `background.unfocus` | Background shell থেকে focus M31A-তে ফিরিয়ে আনুন। | `Shift+Tab` |
| `background.unfocusList` | Background shell তালিকা থেকে focus M31A-তে ফিরিয়ে আনুন। | `Tab` |
| `background.unfocusWarning` | Background shell থেকে focus সরানোর চেষ্টা করলে সতর্কতা দেখান। | `Tab` |
| `app.dumpFrame` | বর্তমান frame snapshot হিসেবে dump করুন। | `F8` |
| `app.startRecording` | Session recording শুরু করুন। | `F6` |
| `app.stopRecording` | Session recording বন্ধ করুন। | `F7` |
| `app.openCommandPalette` | Fuzzy command palette খুলুন। | `Ctrl+Shift+P`<br />`Alt+P` |
| `app.leaderKey` | Leader key chord prefix সক্রিয় করুন। | `Alt+X` |

## এক্সটেনশন নিয়ন্ত্রণ

| কমান্ড | কাজ | কী |
| --- | --- | --- |
| `extension.update` | উপলব্ধ থাকলে বর্তমান extension আপডেট করুন। | `I` |
| `extension.link` | বর্তমান extension-কে local path-এর সঙ্গে link করুন। | `L` |

## কীবাইন্ডিং কাস্টোমাইজ করা

`~/.m31a/keybindings.json` তৈরি করুন (পথ `Storage.getUserKeybindingsPath()`-এ রিপোর্ট করা হয়)। এন্ট্রি ডিফল্টের ওপর মার্জ হয়। প্রতিটি এন্ট্রি একটি কমান্ড আইডি, একটি `key` বা `keys` অ্যারে নাম দেয়, এবং विरাসতে প্রাপ্ত ডিফল্ট সরাতে একটি কমান্ডকে **নিগেট** করতে পারে:

```json
[
  {"command": "app.cycleApprovalMode", "key": "ctrl+shift+a"},
  {"command": "-basic.confirm", "key": "enter"},
  {"command": "app.openCommandPalette", "keys": ["ctrl+p", "alt+p"]}
]
```

অবৈধ কমান্ড বা বাইন্ডিং লোড টাইমে রিপোর্ট করা হয়। Vim মোড সেটিংসে `general.vimMode` বা `/vim` দিয়ে সক্রিয় করা যায়।

## পরবর্তী ধাপ

এই কীগুলো যেসব কমান্ড ট্রিগার করে সেগুলোর জন্য [স্ল্যাশ কমান্ড](/bn/guides/slash-commands) দেখুন।