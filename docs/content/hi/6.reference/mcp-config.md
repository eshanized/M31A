---
title: MCP सर्वर कॉन्फिगरेशन
description: सटीक MCP सर्वर फील्ड्स, ट्रांसपोर्ट्स, टाइमआउट्स, OAuth, और कॉन्फिगरेशन प्रीसिडेंस।
---

MCP सर्वर परिभाषाएं सेटिंग्स में `mcpServers` ऑब्जेक्ट में और एक्सटेंशन मैनिफेस्ट में रहती हैं। रनटाइम टाइप्स `packages/core/src/config/config.ts` में हैं; क्लाइंट लॉजिक `mcp-client.ts` में है।

## सर्वर फील्ड्स

| फील्ड | उद्देश्य |
| --- | --- |
| `command` | stdio ट्रांसपोर्ट के लिए एक्जीक्यूटेबल। |
| `args` | stdio के लिए आर्ग्युमेंट सरणी। |
| `env` | सर्वर के लिए एनवायरनमेंट वेरिएबल्स। |
| `cwd` | stdio के लिए वर्किंग डायरेक्टरी। |
| `url` | HTTP/SSE एंडपॉइंट। |
| `httpUrl` | डिप्रिकेटेड HTTP/SSE एंडपॉइंट। |
| `type` | कोर में `sse` या `http` ट्रांसपोर्ट हिंट; सेटिंग्स स्कीमा `stdio` भी दस्तावेज़ करती है। |
| `headers` | रिमोट सर्वर्स के लिए HTTP हेडर्स। |
| `tcp` | WebSocket टार्गेट। |
| `timeout` | मिलीसेकंड में ऑपरेशन टाइमआउट। |
| `trust` | सर्वर विश्वसनीय है या नहीं। |
| `description` | मानव-पठनीय विवरण। |
| `includeTools` / `excludeTools` | टूल फिल्टर्स। |
| `oauth` | OAuth कॉन्फिगरेशन ऑब्जेक्ट। |
| `authProviderType`, `targetAudience`, `targetServiceAccount` | एडवांस्ड ऑथ फील्ड्स। |

## उदाहरण

```json
{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"],
      "timeout": 30000
    },
    "remote": {
      "url": "https://example.com/mcp",
      "type": "http",
      "headers": {"X-Example": "value"}
    }
  }
}
```

## ट्रांसपोर्ट्स और डिफॉल्ट्स

- `httpUrl` मौजूद होने पर प्राथमिकता लेता है (डिप्रिकेटेड; यदि `httpUrl` और `url` दोनों सेट हैं तो वार्निंग उत्सर्जित होती है)।
- `type: http` या `type: sse` के साथ `url` उस ट्रांसपोर्ट को चुनता है; बिना टाइप के `url` स्ट्रीमेबल HTTP उपयोग करता है और HTTP 404 पर SSE पर फॉलबैक करता है।
- stdio के लिए एक भरोसेमंद फोल्डर आवश्यक है। एनवायरनमेंट मान सैनिटाइज़ होते हैं और `${...}` रेफरेंसेस सैनिटाइज़्ड एनवायरनमेंट से एक्सपैंड होते हैं।
- कनेक्ट, कॉल, और लिस्ट ऑपरेशन के लिए डिफॉल्ट टाइमआउट **10 मिनट** है।
- OAuth स्पष्ट `authorizationUrl` और `tokenUrl`, या `WWW-Authenticate` और OAuth मेटाडेटा के माध्यम से डिस्कवरी सपोर्ट करता है।

## मर्ज और प्रीसिडेंस

- सेटिंग्स `mcpServers` स्कोप्स में शैलो-मर्ज्ड ऑब्जेक्ट है।
- एडमिन अलाउलिस्ट सर्वर्स फ़िल्टर करते हैं और `serverCommand` क्लियर करते हैं; एडमिन-आवश्यक सर्वर्स बाद में इंजेक्ट होते हैं।
- जब एक एक्सटेंशन और यूजर कॉन्फिगरेशन एक ही सर्वर को परिभाषित करते हैं, तो यूजर कॉन्फिगरेशन ओवरराइड होता है।
- `includeTools` परिभाषाओं में इंटरसेक्टेड होता है; `excludeTools` यूनियन होता है; `env` ऑब्जेक्ट्स मर्ज होते हैं।
- एक ही सर्वर नाम परिभाषित करने वाले दो एक्सटेंशन अस्पष्टता से बचने के लिए स्किप किए जाते हैं।
- सेशन इनेबलमेंट फाइलें और `mcp.allowed` / `mcp.excluded` सर्वर को डिसेबल कर सकते हैं। `--allowed-mcp-server-names` एक इनवोकेशन के लिए सर्वर्स को प्रतिबंधित करता है।

## मैनेजमेंट

```bash
m31a mcp add <name> <commandOrUrl> [args...]
m31a mcp list
m31a mcp enable <name>
m31a mcp disable <name>
m31a mcp remove <name>
```

TUI में: `/mcp auth`, `list`, `desc`, `schema`, `reload`, `enable`, `disable`।

## अगले चरण

[MCP](/hi/guides/mcp), [MCP ट्यूटोरियल](/hi/tutorials/custom-mcp-server), और [पॉलिसी फॉर्मेट](/hi/reference/policy-format) देखें।