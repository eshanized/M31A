---
title: Sidebar-এ OpenRouter quota
description: M31A-তে OpenRouter-এর free-model দৈনিক allowance, key spending তথ্য, পর্যবেক্ষিত requests per minute এবং rate-limit status বুঝুন।
---

M31A workspace sidebar-এ OpenRouter quota এবং key-usage তথ্য দেখাতে পারে।
এই display-তে OpenRouter থেকে পাওয়া account data এবং বর্তমান M31A process-এর
নিজস্ব request counter একত্রে থাকে। এই মানগুলোর scope আলাদা; এগুলোকে
account-wide একটিমাত্র rate measurement হিসেবে বিবেচনা করবেন না।

## Sidebar item চালু করুন

কনফিগারযোগ্য sidebar item-এর নাম `openrouter-quota`। এটি default sidebar
order-এ অন্তর্ভুক্ত। Settings-এ `ui.sidebar.items`-এর মধ্যে item-টি যোগ
করে স্পষ্টভাবে চালু করতে পারেন:

```json
{
  "ui": {
    "sidebar": {
      "items": [
        "workspace",
        "model-name",
        "openrouter-quota",
        "context-used"
      ]
    }
  }
}
```

OpenRouter active provider হলে quota display দেখানো হয়। অন্য provider-এর
জন্য এটি দেখানো হয় না।

## মানগুলোর অর্থ

| Display | উৎস ও scope |
| --- | --- |
| Daily free-model quota | OpenRouter-এর current-key API response। API বৈধ মান দিলে ব্যবহৃত request, allowance এবং বাকি request দেখায়। |
| Key spending | API যে key-level usage ও spending-limit field ফেরত দেয়। |
| Daily, weekly ও monthly usage | বর্তমান OpenRouter key-এর জন্য API-প্রদত্ত period total। |
| BYOK usage | OpenRouter ফেরত দিলে Bring Your Own Key usage field। |
| M31A observed RPM | এই M31A process-এর rolling 60-second window-এ গণনা করা request; free-model reference value 20 RPM-এর বিপরীতে দেখানো হয়। |
| Server 429 | M31A-তে দেখা সর্বশেষ OpenRouter rate-limit response; server remaining ও limit দিলে তা দেখায়। |

**M31A observed RPM শুধু এই process-এর হিসাব।** এই চলমান M31A process
যত request পাঠায়, শুধু সেগুলোই গণনা করা হয়। আপনার OpenRouter account, API
key, অন্য terminal বা অন্য application-এর সব request এটি মাপে না।
`20 RPM` হলো display-তে ব্যবহৃত free-model reference threshold; এটি
account-wide usage নয়।

Daily allowance OpenRouter-এর current-key response থেকে আসে। M31A
প্রায় প্রতি মিনিটে key data refresh করে। Daily countdown পরবর্তী UTC
দিনের শুরু ধরে গণনা করে।

## তথ্যের প্রাপ্যতা ও stale data

নিচের অবস্থায় quota value-এর বদলে status দেখা যেতে পারে:

- **OpenRouter key নেই:** OpenRouter API key কনফিগার না করা পর্যন্ত M31A
  key usage query করতে পারে না।
- **Custom endpoint:** M31A এই তথ্যের জন্য OpenRouter-এর official
  `https://openrouter.ai/api/v1` endpoint query করে। Custom
  OpenAI-compatible endpoint এই OpenRouter-নির্দিষ্ট quota view দেয় না।
- **Quota unavailable:** API response-এ প্রয়োজনীয় field নেই, response
  invalid, অথবা usable snapshot পাওয়ার আগেই request ব্যর্থ হয়েছে।
- **Stale:** usable data পাওয়ার পরে refresh ব্যর্থ হয়েছে। আগের snapshot
  দেখানো থাকে এবং stale হিসেবে চিহ্নিত হয়; বানানো zero value দেখানো হয় না।

কিছু key field ঐচ্ছিক। OpenRouter কোনো field না দিলে M31A সেটিকে zero
না দেখিয়ে unavailable হিসেবে ধরে। API থেকে পাওয়া `null` spending limit
মানে কোনো spending limit configured নেই; API field একেবারেই না ফেরানোর
অর্থ থেকে এটি আলাদা।

## Rate-limit response

OpenRouter rate-limit response দিলে M31A server-এর তথ্য রেকর্ড করে এবং
key snapshot refresh করে। Sidebar-এ observed RPM counter-এর পাশে server
`429` status দেখা যেতে পারে। সফল refresh পুরোনো, সমাধান হওয়া rate-limit
status সরায়; refresh সফল না হওয়া পর্যন্ত নতুন rate-limit response দৃশ্যমান
থাকে।

Quota বা rate-limit error বর্তমান request থামাতে পারে। অন্য উপলব্ধ
OpenRouter model বেছে নিতে `/model` ব্যবহার করুন, অথবা provider-এর
জানানো retry window শেষ হলে আবার চেষ্টা করুন। Sidebar শুধু তথ্য দেখায়;
এটি provider allowance বাড়ায় না বা provider-side limit এড়িয়ে যায় না।

## সমস্যা সমাধান

| লক্ষণ | কী যাচাই করবেন |
| --- | --- |
| Quota item দেখা যায় না | OpenRouter active provider কি না এবং `ui.sidebar.items`-এ `openrouter-quota` আছে কি না যাচাই করুন। |
| Key বা usage data নেই | `/auth` বা `OPENROUTER_API_KEY` দিয়ে OpenRouter API key কনফিগার করুন। |
| Custom endpoint message | OpenRouter quota endpoint শুধু official OpenRouter API base URL-এর জন্য query হয়। |
| Stale বা unavailable value | OpenRouter-এ network access যাচাই করুন এবং পরবর্তী refresh পর্যন্ত অপেক্ষা করুন। অনুপস্থিত API field unavailable-ই থাকবে। |
| Server 429 দেখা যায় | Provider-এর rate-limit response ও retry guidance অনুসরণ করুন; প্রয়োজনে `/model` দিয়ে অন্য model নিন। |

আরও জানতে [Authentication](/bn/getting-started/authentication),
[Settings](/bn/reference/settings) এবং
[Environment variables](/bn/reference/environment-variables) দেখুন।
