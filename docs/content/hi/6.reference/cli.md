---
title: CLI रेफरेंस
description: M31A कमांड-लाइन फ्लैग्स, सबकमांड्स, और वैलिडेशन नियमों का पूरा रेफरेंस।
---

M31A का CLI yargs के साथ बनाया गया है। पार्सर `packages/cli/src/config/config.ts` में परिभाषित है।

## सारांश

```text
m31a [options] [query..]
m31a <subcommand> [options]
```

`m31a` को बिना सबकमांड के चलाने पर इंटरैक्टिव TUI खुलती है। एक पोजिशनल क्वेरी TUI को एक प्रारंभिक प्रॉम्प्ट के साथ खोलती है; नॉन-इंटरैक्टिव एक्जीक्यूशन के लिए `-p/--prompt` उपयोग करें।

## ग्लोबल विकल्प

| विकल्प | एलायस | विवरण |
| --- | --- | --- |
| `--version` | `-v` | M31A वर्जन प्रिंट करें और बाहर निकलें। |
| `--help` | `-h` | मदद दिखाएं और बाहर निकलें। |
| `--debug` | `-d` | डिबग कंसोल खोलें (`F12` से भी उपलब्ध)। |

## मॉडल और प्रोवाइडर

| विकल्प | एलायस | विवरण |
| --- | --- | --- |
| `--model <name>` | `-m` | एक मॉडल स्लग, एलायस, या कॉन्फिगर्ड मॉडल चुनें। |
| `--provider <id>` | — | `nvidia-nim`, `groq`, `openrouter`, `tokenrouter`, `orcarouter`, `cloudflare-workers-ai`, या कॉन्फ़िगर किया गया custom provider चुनें (डिफॉल्ट `nvidia-nim`)। |
| `--list-models` | — | उपलब्ध मॉडल्स लिस्ट करें और बाहर निकलें। |

## एक्जीक्यूशन मोड

| विकल्प | एलायस | विवरण |
| --- | --- | --- |
| `--prompt <text>` | `-p` | दिए गए प्रॉम्प्ट के साथ नॉन-इंटरैक्टिवली (हेडलेस) चलाएं। |
| `--prompt-interactive <text>` | `-i` | एक प्रॉम्प्ट एक्जीक्यूट करें, फिर इंटरैक्टिव मोड में जारी रखें। |
| `--acp` | — | एजेंट क्लाइंट प्रोटोकॉल सर्वर शुरू करें। |
| `--experimental-acp` | — | `--acp` के लिए डिप्रिकेटेड एलायस। |

## सुरक्षा और पॉलिसी

| विकल्प | एलायस | विवरण |
| --- | --- | --- |
| `--approval-mode <mode>` | — | `default`, `auto_edit`, `yolo`, या `plan`। |
| `--yolo` | `-y` | सभी एक्शन ऑटो-अप्रूव करें (`--approval-mode yolo` के बराबर)। |
| `--sandbox` | `-s` | सैंडबॉक्स में चलाएं। |
| `--skip-trust` | — | वर्तमान वर्कस्पेस को इस सेशन के लिए ट्रस्ट करें। |
| `--policy <path>` | — | अतिरिक्त पॉलिसी फाइल या डायरेक्टरी; रिपीटेबल/कॉमा-सेपरेटेड। |
| `--admin-policy <path>` | — | अतिरिक्त एडमिन पॉलिसी फाइल या डायरेक्टरी। |
| `--allowed-mcp-server-names <list>` | — | प्रतिबंधित करें कि कौन से MCP सर्वर लोड हो सकते हैं। |
| `--allowed-tools <list>` | — | डिप्रिकेटेड; पॉलिसी इंजन उपयोग करें। |

## वर्कस्पेस और सेशन्स

| विकल्प | एलायस | विवरण |
| --- | --- | --- |
| `--worktree [name]` | `-w` | एक नई git वर्कट्री में शुरू करें (`experimental.worktrees` आवश्यक)। |
| `--include-directories <list>` | — | वर्कस्पेस कॉन्टेक्स्ट में डायरेक्टरीज़ जोड़ें। |
| `--resume [value]` | `-r` | `latest` या सेशन इंडेक्स रिज्यूम करें; बेयर फ्लैग का मतलब `latest`। |
| `--session-file <path>` | — | JSON फाइल से सेशन लोड करें। |
| `--session-id <id>` | — | एक कस्टम UUID-जैसे id के साथ सेशन शुरू करें। |
| `--list-sessions` | — | इस प्रोजेक्ट के लिए सेशन्स लिस्ट करें और बाहर निकलें। |
| `--delete-session <index>` | — | इंडेक्स द्वारा सेशन डिलीट करें। |

## एक्सटेंशन और आउटपुट

| विकल्प | एलायस | विवरण |
| --- | --- | --- |
| `--extensions <list>` | `-e` | सीमित करें कि कौन से एक्सटेंशन लोड हों। |
| `--list-extensions` | `-l` | एक्सटेंशन लिस्ट करें और बाहर निकलें। |
| `--output-format <format>` | `-o` | `text`, `json`, या `stream-json`। |
| `--screen-reader` | — | प्लेन-टेक्स्ट, स्क्रीन-रीडर-फ्रेंडली आउटपुट। |
| `--raw-output` | — | आउटपुट सैनिटाइज़ेशन अक्षम करें (सुरक्षा चेतावनी)। |
| `--accept-raw-output-risk` | — | `--raw-output` वार्निंग दबाएं। |

छिपे हुए टेस्टिंग फ्लैग्स (`--fake-responses`, `--fake-responses-non-strict`, `--record-responses`, `--isCommand`) सामान्य उपयोग के लिए नहीं हैं।

## वैलिडेशन नियम

पार्सर उन कॉम्बिनेशन्स को रिजेक्ट करता है जो अस्पष्ट या असुरक्षित हैं:

- `--resume`, `--session-id`, और `--session-file` परस्पर अनन्य हैं।
- एक पोजिशनल प्रॉम्प्ट को `--prompt` के साथ नहीं जोड़ा जा सकता।
- `--prompt` को `--prompt-interactive` के साथ नहीं जोड़ा जा सकता।
- `--yolo` को `--approval-mode` के साथ नहीं जोड़ा जा सकता; `--approval-mode=yolo` उपयोग करें।
- `--output-format` `text`, `json`, या `stream-json` होना चाहिए।
- `--worktree` के लिए `experimental.worktrees` सक्षम होना आवश्यक है।

## सबकमांड्स

### `m31a mcp`

```text
m31a mcp add <name> <commandOrUrl> [args...]
m31a mcp remove <name>
m31a mcp list
m31a mcp enable <name>
m31a mcp disable <name>
```

### `m31a extensions`

एलायस: `m31a extension`。

```text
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

### `m31a skills`

एलायस: `m31a skill`।

```text
m31a skills list [--all]
m31a skills enable <name>
m31a skills disable <name> [--scope]
m31a skills install <source> [--scope] [--path]
m31a skills link <path>
m31a skills uninstall <name> [--scope]
```

### `m31a hooks`

```text
m31a hooks migrate
```

### `m31a models`

```text
m31a models
m31a models providers [-o text|json]
m31a models list [--provider <id>] [--all] [--refresh] [-o text|json]
m31a models refresh [--provider <id>] [--all] [-o text|json]
```

### `m31a space`

M31A Engineering Workspace (`.m31a/.space/`) और लाइफसाइकिल स्टेट प्रबंधित करें:

```text
m31a space status [--json]
m31a space init [--depth lightweight|standard|comprehensive] [--goal <text>] [--json]
m31a space discover [--depth lightweight|standard|comprehensive] [--json]
m31a space consistency [--json]
m31a space stale [--json]
m31a space plan-review <planPath> [--wp <id>] [--json]
m31a space verify [--name <label>] [--task <id>] [--wp <id>] [--milestone <id>] [--json] -- <command> [args...]
m31a space accept <milestone|work_package|task> <targetId> <accepted|rejected|changes_requested|partially_accepted|not_applicable> --reviewer <name> --rationale <text> [--unmet <criterion>...] [--json]
```

[Engineering Workspace](/hi/guides/engineering-workspace) देखें।

### `m31a hub`

```text
m31a hub [status|start|stop|ensure]
```

डिफॉल्ट एक्शन: `status`।

### `m31a schedule`

```text
m31a schedule create <name> <cron> <prompt...>
m31a schedule list
m31a schedule delete <id>
m31a schedule trigger <id>
m31a schedule tick
```

डिफॉल्ट एक्शन: `list`।

### `m31a connect`

```text
m31a connect list
m31a connect start <connector>
m31a connect stop <connector>
m31a connect send <connector> <channel> <text...>
```

डिफॉल्ट एक्शन: `list`।

### `m31a remote`

```text
m31a remote setup [--mode serverless|relay] [--public-url <url>] [--cloud-url <url>] [--bot-token <tok>] [--tgcloud-dir <dir>] [--yes]
m31a remote start [--foreground] [--host <addr>] [--port <port>] [--cloud] [--cloud-url <url>]
m31a remote connect [--cloud-url <url>] [--ttl <sec>] [--host <addr>] [--port <port>]
m31a remote stop
m31a remote status [--json]
m31a remote pair [--ttl <sec>] [--list] [--revoke [userId|all]]
m31a remote workspaces [list|add [id] <path> [--name <name>]|remove <id>]
m31a remote config [show|set ...|set-bot-token [--bot-token <tok>]|clear-bot-token|rotate-secret|show-secret]
m31a remote doctor
```

डिफॉल्ट एक्शन: `status`। [Telegram Remote Assistant](/hi/integrations/telegram-remote-assistant) देखें।

## उदाहरण

```bash
m31a
m31a -m nvidia/nemotron-3-ultra-550b-a55b
m31a --approval-mode auto_edit
m31a --include-directories ../lib,../shared
m31a --worktree
m31a --resume latest
m31a -p "इस कोडबेस की आर्किटेक्चर समझाएं" -o json
```

## अगले चरण

- इन-ऐप कमांड्स के लिए [स्लैश कमांड्स](/hi/guides/slash-commands)।
- स्थायी कॉन्फिगरेशन के लिए [सेटिंग्स](/hi/reference/settings)।