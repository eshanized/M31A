---
title: मॉडल कॉन्टेक्स्ट प्रोटोकॉल (MCP)
description: MCP सर्वर्स का उपयोग करके एक्सटर्नल टूल्स, रिसोर्सेज, और प्रॉम्प्ट्स को M31A से कनेक्ट करें।
---

M31A [मॉडल कॉन्टेक्स्ट प्रोटोकॉल](https://modelcontextprotocol.io/) को लागू करता है ताकि एक्सटर्नल सर्वर्स एजेंट को टूल्स, रिसोर्सेज, और प्रॉम्प्ट्स योगदान कर सकें। क्लाइंट लाइफसाइकिल मैनेजमेंट `packages/core/src/tools/mcp-client-manager.ts` में रहता है।

## CLI से सर्वर जोड़ें

```bash
m31a mcp add myserver npx -y @example/mcp-server
m31a mcp add myserver https://example.com/mcp
m31a mcp list
m31a mcp enable myserver
m31a mcp disable myserver
m31a mcp remove myserver
```

`mcp add` या तो आर्ग्युमेंट्स के साथ एक कमांड या एक URL स्वीकार करता है। कनेक्शन stdio या HTTP ट्रांसपोर्ट का उपयोग कर सकते हैं; कंप्लायंस ट्रांसपोर्ट लेयर कार्यान्वयन में व्यवहार को सामान्य बनाता है।

## सेटिंग्स में सर्वर कॉन्फिगर करें

```json
{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"],
      "timeout": 30000
    }
  },
  "mcp": {
    "allowed": ["filesystem"],
    "excluded": []
  }
}
```

सर्वर परिभाषाएं एक्सटेंशन से भी आ सकती हैं। `mcp.serverCommand` एक डिफॉल्ट लॉन्च कमांड सेट करता है, जबकि `mcp.allowed` और `mcp.excluded` फ़िल्टर करते हैं कि कौन से सर्वर सक्रिय हैं।

## इन-ऐप मैनेजमेंट

सबकमांड्स के साथ `/mcp` उपयोग करें:

- `/mcp auth` — सर्वर प्रमाणित करें (OAuth फ्लो सपोर्टेड),
- `/mcp list` (एलायस `ls`, `nodesc`) — सर्वर और स्टेटस दिखाएं,
- `/mcp desc` (`description`) — सर्वर विवरण दिखाएं,
- `/mcp schema` — टूल स्कीमा इंस्पेक्ट करें,
- `/mcp reload` — पुनः कनेक्ट करें,
- `/mcp enable` / `/mcp disable` — सर्वर टॉगल करें।

MCP सर्वर्स के टूल्स सर्वर-नाम प्रीफिक्स के साथ दिखाई देते हैं। रिसोर्सेज `list_mcp_resources` और `read_mcp_resource` के माध्यम से एक्सपोज़ होते हैं। सर्वर्स के प्रॉम्प्ट्स `McpPromptLoader` द्वारा स्लैश कमांड्स के रूप में लोड होते हैं।

## प्रमाणीकरण

OAuth और टोकन हैंडलिंग `packages/core/src/mcp/` में लागू है: `auth-provider.ts`, `oauth-provider.ts`, `oauth-token-storage.ts`, और `stored-token-provider.ts`। टोकन्स लोकली स्टोर होते हैं, वर्कस्पेस फाइल्स में नहीं।

## सुरक्षा कंट्रोल्स

- `--allowed-mcp-server-names` एक सिंगल इनवोकेशन के लिए सर्वर्स को प्रतिबंधित करता है।
- `mcp.allowed` और `mcp.excluded` स्थायी फ़िल्टरिंग प्रदान करते हैं।
- `admin.mcp` के तहत एडमिन सेटिंग्स संगठन पॉलिसी लागू कर सकती हैं।
- केवल उन्हीं MCP सर्वर्स पर भरोसा करें जिन्हें आप नियंत्रित करते हैं; सर्वर्स कोड एक्जीक्यूट कर सकते हैं और मॉडल को टूल परिभाषाएं योगदान कर सकते हैं।

## समस्या निवारण

| लक्षण | समाधान |
| --- | --- |
| सर्वर लिस्टेड नहीं | `mcp list`, इनेबलमेंट स्टेट, और अलाउलिस्ट जांचें। |
| कनेक्शन विफल | वेरिफाई करें कि कमांड `PATH` पर है और URL पहुंच योग्य है। |
| टूल नाम अस्पष्ट | `/mcp schema` या `/tools desc` उपयोग करें। |
| OAuth लूप | `/mcp auth` पुनः चलाएं और स्टेल स्टोर्ड टोकन्स क्लियर करें। |

## अगले चरण

अन्य एक्सटेंशन पॉइंट्स के लिए [स्किल्स](/hi/guides/skills) और [हुक्स](/hi/guides/hooks) देखें।