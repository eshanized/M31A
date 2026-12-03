---
title: Retry और rate limits
description: M31A के retry budget, backoff schedule, provider reset headers और विफलता के बाद के उपाय समझें।
---

M31A चुनी हुई transient failures पर अनुरोध दोबारा आज़माता है। Shared retry policy में attempt limit, progressive delay, jitter, provider-specific rate-limit headers और per-provider concurrency limit हैं। Retry सफलता की गारंटी नहीं है; invalid credentials, unsupported model या malformed request ठीक करें।

## डिफ़ॉल्ट retry budget

पहले प्रयास के बाद default रूप से 10 retries होती हैं: कुल अधिकतम 11 attempts। Main chat model setting \`general.maxAttempts\` है; default और maximum 11 हैं।

| Retry | अगले प्रयास से पहले base wait |
| ---: | ---: |
| 1 | 10 सेकंड |
| 2 | 30 सेकंड |
| 3 | 60 सेकंड |
| 4 | 120 सेकंड |
| 5 | 240 सेकंड |
| 6–10 | अधिकतम 300 सेकंड (5 मिनट) |

ये base delays हैं, सटीक wall-clock वादा नहीं। कई clients एक साथ retry न करें, इसलिए M31A ±20% तक symmetric jitter लगाता है। हर wait अधिकतम पांच मिनट है।

Main chat model का attempt count कम करने के लिए:

\`\`\`json
{
  "general": {
    "maxAttempts": 5
  }
}
\`\`\`

मान 11 से अधिक नहीं हो सकता। कम मान retry में लगने वाला अधिकतम समय घटाता है; provider quota नहीं बदलता।

## Provider reset time

पहचाना गया retry या rate-limit reset header मिलने पर M31A default schedule के बजाय provider का wait उपयोग कर सकता है। पहचाने गए headers में \`Retry-After\`, \`Retry-After-Ms\`, \`RateLimit-Reset\` और provider-specific \`X-RateLimit-Reset\` शामिल हैं। Anthropic reset headers भी पहचाने जाते हैं।

Built-in policy NVIDIA NIM, OpenAI Chat Completions और Responses, Anthropic तथा WebFetch को कवर करती है। Anthropic HTTP 529 को भी retry योग्य मानता है। Header उपलब्ध हो तो provider response wait तय करता है।

## Retry समाप्त होने पर

1. अंतिम error और HTTP status पढ़ें। Quota/rate-limit error, invalid key या unknown model से अलग है।
2. 429 या quota response पर provider account की request और token limits जांचें और reset window तक प्रतीक्षा करें।
3. Connection failure या timeout पर DNS, proxy, firewall और provider availability जांचें।
4. सुनिश्चित करें कि model आपके provider account के लिए उपलब्ध है।
5. उसी provider पर बार-बार limit आए तो parallel requests और लंबी automation कम करें।
6. Quota window बंद होने पर उसी request को बार-बार restart न करें।

M31A per-provider concurrent retry work सीमित करता है, ताकि retry storm न बने।

Retry policy rate limits, चुने server errors, timeouts और network errors जैसी transient failures के लिए है। स्थायी configuration error को retry करने के बजाय ठीक करें। 429 response reset time दे तो अनुमान लगाने के बजाय वही उपयोग करें; header न हो तो M31A backoff policy अपनाता है।

समस्या report में provider/model (API key नहीं), HTTP status, अंतिम error, failure time, reset time और उसी provider के अन्य requests की स्थिति दें। Authorization headers, cookies या raw credentials साझा न करें।

संबंधित: [प्रमाणीकरण](../getting-started/authentication.md), [कॉन्फ़िगरेशन](./configuration.md), [समस्या निवारण](./troubleshooting.md), [सेटिंग्स](../reference/settings.md)।
