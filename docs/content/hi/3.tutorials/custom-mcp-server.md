---
title: एक कस्टम MCP सर्वर बनाएं
description: एक टूल के साथ एक मिनिमल stdio MCP सर्वर बनाएं, इसे M31A से कनेक्ट करें, और TUI में इसके स्कीमा का निरीक्षण करें।
---

एक MCP सर्वर M31A में टूल्स, रिसोर्सेज, और प्रॉम्प्ट्स योगदान कर सकता है। यह ट्यूटोरियल सबसे छोटा उपयोगी सर्वर बनाता है: एक टूल जो एक मैसेज को इको करता है। क्लाइंट लाइफसाइकिल `packages/core/src/tools/mcp-client-manager.ts` में रहती है।

## पूर्वापेक्षाएं

- Node.js 20 या नया और npm।
- M31A इंस्टॉल और प्रमाणित।
- सर्वर कोड के लिए एक थ्रोअवे डायरेक्टरी।

## 1. प्रोजेक्ट बनाएं

```bash
mkdir -p /tmp/m31a-mcp-demo && cd /tmp/m31a-mcp-demo
npm init -y
npm install @modelcontextprotocol/sdk zod
```

`package.json` में `"type": "module"` सेट करें ताकि सर्वर टॉप-लेवल `await` उपयोग कर सके, जैसा `bundle/examples/mcp-server/example.js` में बंडल्ड उदाहरण करता है।

## 2. सर्वर लिखें

`server.js` बनाएं:

```javascript
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const server = new McpServer({
  name: 'echo-server',
  version: '1.0.0',
});

server.registerTool(
  'echo',
  {
    description: 'कॉलर को एक छोटा मैसेज वापस इको करें।',
    inputSchema: {
      message: z.string().describe('इको करने के लिए टेक्स्ट'),
    },
  },
  async ({ message }) => ({
    content: [{ type: 'text', text: `Echo: ${message}` }],
  }),
);

const transport = new StdioServerTransport();
await server.connect(transport);
```

महत्वपूर्ण विवरण:

- `inputSchema` बंडल्ड उदाहरण में दिखाए गए `shape` स्टाइल का उपयोग करता है: `z.object({...}).shape`, जो ऊपर उपयोग किए गए प्लेन ऑब्जेक्ट के बराबर है।
- प्रोटोकॉल ट्रैफिक केवल stdout पर लिखें; लॉग्स के लिए stderr उपयोग करें। stdout पर एक भटका हुआ `console.log` JSON-RPC स्ट्रीम को करप्ट कर देगा।
- प्रोसेस तब तक जीवित रहता है जब तक M31A ट्रांसपोर्ट को बंद नहीं करता।

## 3. सर्वर को सीधे स्मोक-टेस्ट करें

```bash
node server.js
```

प्रोसेस चुपचाप इंतजार करना चाहिए। `Ctrl+C` से रोकें। एक चुप stdio सर्वर अपेक्षित है; कोई इंटरैक्टिव प्रॉम्प्ट नहीं है।

## 4. इसे M31A के साथ रजिस्टर करें

```bash
m31a mcp add echo-demo node /tmp/m31a-mcp-demo/server.js --scope user
m31a mcp list
```

`mcp add` एक कमांड प्लस आर्ग्युमेंट्स या एक URL स्वीकार करता है। उपयोगी विकल्पों में `--transport stdio|sse|http`, `--env KEY=value`, `--header`, `--timeout`, `--description`, `--trust`, `--include-tools`, और `--exclude-tools` शामिल हैं। `--scope` डिफॉल्ट `project` है; रिपॉजिटरीज में सर्वर को उपलब्ध कराने के लिए `user` उपयोग करें।

आप सेटिंग्स को सीधे भी एडिट कर सकते हैं:

```json
{
  "mcpServers": {
    "echo-demo": {
      "command": "node",
      "args": ["/tmp/m31a-mcp-demo/server.js"],
      "cwd": "/tmp/m31a-mcp-demo",
      "timeout": 30000
    }
  },
  "mcp": {"allowed": ["echo-demo"], "excluded": []}
}
```

## 5. स्कीमा वेरिफाई करें

TUI शुरू करें और जांचें कि टूल दृश्यमान है:

```text
/mcp list
/mcp schema
```

`/mcp schema` प्रत्येक सर्वर के टूल्स को विवरण और पैरामीटर स्कीमा के साथ प्रिंट करता है। आपको एक आवश्यक `message` स्ट्रिंग फील्ड के साथ एक `echo` टूल दिखाई देना चाहिए। फिर इसे आज़माएं:

```text
echo-demo echo टूल को मैसेज "hello from M31A" के साथ उपयोग करें।
```

MCP टूल्स को सर्वर प्रीफिक्स के साथ नामित किया जाता है, इसलिए टूल आंतरिक रूप से `mcp_echo-demo_echo` के रूप में दिखाई देता है। प्रीफिक्स ही है जिससे पॉलिसी नियम एक विशिष्ट सर्वर को टार्गेट करते हैं।

## 6. कन्फर्मेशन हैंडल करें

डिफॉल्ट रूप से, एक MCP टूल कॉल कन्फर्मेशन की आवश्यकता हो सकती है। आपके पास तीन विकल्प हैं:

- इंटरैक्टिवली अप्रूव करें, और वैकल्पिक रूप से ऑलवेज-अलाउ चुनें।
- सर्वर को `--trust` के साथ रजिस्टर करें (या `mcpServers.echo-demo.trust` सेट करें)।
- सर्वर को `mcp.allowed` के साथ स्थायी रूप से अनुमति दें।

उस सर्वर पर भरोसा न करें जिसे आपने नहीं लिखा या ऑडिट किया: यह मनमाने टूल परिभाषाएं योगदान कर सकता है और आपके विशेषाधिकारों के साथ कोड एक्जीक्यूट कर सकता है। [MCP सुरक्षा कंट्रोल](/hi/guides/mcp) देखें।

## 7. हेडलेस वेरिफिकेशन

```bash
m31a -p "मैसेज CI-check के साथ echo टूल कॉल करें और सटीक टेक्स्ट रिपोर्ट करें" \
  --allowed-mcp-server-names echo-demo -o json
```

`--allowed-mcp-server-names` प्रतिबंधित करता है कि एक इनवोकेशन के लिए कौन से सर्वर लोड होते हैं। हेडलेस मोड में, एक टूल कॉल जिसे कन्फर्मेशन की आवश्यकता होगी, प्रॉम्प्ट करने के बजाय डिनायड हो जाता है, इसलिए स्क्रिप्टेड उपयोग के लिए सर्वर को अलाउलिस्टेड या विश्वसनीय रखें।

## 8. समस्या निवारण

| लक्षण | समाधान |
| --- | --- |
| सर्वर लिस्टेड नहीं | `m31a mcp list` चलाएं; `mcp.excluded` और इनेबलमेंट जांचें। |
| कनेक्शन विफल | पुष्टि करें कि `node` `PATH` पर है और `args` में पथ सही है। |
| टूल नाम अस्पष्ट | `/mcp schema` या `/tools desc` उपयोग करें। |
| प्रोटोकॉल पार्स एरर | सर्वर से stdout लॉगिंग हटाएं। |
| हेडलेस डिनायल | सर्वर पर भरोसा करें या इसे `mcp.allowed` में जोड़ें। |

## अगले चरण

- रिसोर्सेज, प्रॉम्प्ट्स, OAuth, और एडमिन कंट्रोल के लिए [MCP](/hi/guides/mcp) पढ़ें।
- [एक्सटेंशन मॉडल](/hi/concepts/extension-model) पढ़ें यह देखने के लिए कि सर्वर एक्सटेंशन के अंदर कैसे शिप होते हैं।
- [कस्टम एक्सटेंशन](/hi/tutorials/custom-extension) के साथ जारी रखें।