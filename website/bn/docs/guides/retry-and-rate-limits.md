---
title: রিট্রাই ও রেট লিমিট
description: M31A-এর retry budget, backoff schedule, provider reset header এবং ব্যর্থতার পর করণীয় বুঝুন।
---

M31A নির্বাচিত সাময়িক ব্যর্থতার ক্ষেত্রে অনুরোধ পুনরায় চেষ্টা করে। Shared retry policy-তে attempt limit, progressive delay, jitter, provider-নির্দিষ্ট rate-limit header এবং per-provider concurrency limit রয়েছে। Retry সফলতার নিশ্চয়তা নয়; invalid credential, unsupported model বা malformed request ঠিক করতে হবে।

## ডিফল্ট retry budget

প্রাথমিক চেষ্টার পরে ডিফল্টভাবে 10 বার retry হয়: মোট সর্বোচ্চ 11টি attempt। Main chat model-এর সেটিং \`general.maxAttempts\`; ডিফল্ট ও সর্বোচ্চ 11।

| Retry | পরের চেষ্টার আগে base wait |
| ---: | ---: |
| 1 | 10 সেকেন্ড |
| 2 | 30 সেকেন্ড |
| 3 | 60 সেকেন্ড |
| 4 | 120 সেকেন্ড |
| 5 | 240 সেকেন্ড |
| 6–10 | সর্বোচ্চ 300 সেকেন্ড (5 মিনিট) |

এগুলো base delay, wall-clock-এর নিশ্চয়তা নয়। একই সময়ে বহু client retry ঠেকাতে M31A ±20% পর্যন্ত symmetric jitter দেয়। প্রতিটি wait সর্বোচ্চ পাঁচ মিনিট।

Main chat model-এর attempt সংখ্যা কমাতে:

\`\`\`json
{
  "general": {
    "maxAttempts": 5
  }
}
\`\`\`

মানটি 11-এর বেশি হতে পারবে না। কম মান retry-তে সর্বোচ্চ সময় কমায়; provider quota বদলায় না।

## Provider reset time

Response-এ স্বীকৃত retry বা rate-limit reset header থাকলে M31A default schedule-এর বদলে provider-এর অপেক্ষার সময় ব্যবহার করতে পারে। স্বীকৃত header-এর মধ্যে \`Retry-After\`, \`Retry-After-Ms\`, \`RateLimit-Reset\` ও provider-নির্দিষ্ট \`X-RateLimit-Reset\` রয়েছে। Anthropic reset header-ও স্বীকৃত।

Built-in policy NVIDIA NIM, OpenAI Chat Completions ও Responses, Anthropic এবং WebFetch কভার করে। Anthropic HTTP 529-কেও retryযোগ্য ধরে। Header পাওয়া গেলে provider response অপেক্ষার সময় নির্ধারণ করে।

## Retry শেষ হলে

1. শেষ error ও HTTP status পড়ুন। Quota/rate-limit error, invalid key বা unknown model error থেকে আলাদা।
2. 429 বা quota response হলে provider account-এর request ও token limit দেখুন এবং reset window পর্যন্ত অপেক্ষা করুন।
3. Connection failure বা timeout হলে DNS, proxy, firewall ও provider availability পরীক্ষা করুন।
4. নির্বাচিত model আপনার provider account-এ আছে কিনা নিশ্চিত করুন।
5. একই provider-এ বারবার limit এলে parallel request ও দীর্ঘ automation কমান।
6. Quota window বন্ধ থাকা অবস্থায় একই request বারবার restart করবেন না।

M31A per-provider concurrent retry work সীমাবদ্ধ রাখে, যাতে retry storm তৈরি না হয়।

Retry policy rate limit, নির্বাচিত server error, timeout ও network error-এর মতো সাময়িক ব্যর্থতার জন্য। স্থায়ী configuration error retry না করে ঠিক করুন। 429 response reset time দিলে অনুমান না করে সেটি ব্যবহার করুন; header না থাকলে M31A backoff policy অনুসরণ করে।

সমস্যা রিপোর্টে provider/model (API key নয়), HTTP status, শেষ error, ব্যর্থতার সময়, reset time এবং একই provider-এর অন্য request সফল হচ্ছে কিনা জানান। Authorization header, cookie বা raw credential শেয়ার করবেন না।

সম্পর্কিত: [প্রমাণীকরণ](../getting-started/authentication.md), [কনফিগারেশন](./configuration.md), [সমস্যা সমাধান](./troubleshooting.md), [সেটিংস](../reference/settings.md)।
