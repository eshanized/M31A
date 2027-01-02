---
title: একটি কাস্টম প্রোভাইডার কনফিগার করুন
description: এনভায়রনমেন্ট ভেরিয়েবল এবং ফ্ল্যাগ দিয়ে M31A-কে OpenAI-সামঞ্জস্যপূর্ণ এন্ডপয়েন্টে পয়েন্ট করুন, তারপর মডেলগুলো এবং একটি বাস্তব রিকোয়েস্ট ভেরিফাই করুন।
---

M31A-তে আটটি built-in first-class provider রয়েছে: NVIDIA NIM
(`nvidia-nim`), Groq (`groq`), OpenRouter (`openrouter`), TokenRouter
(`tokenrouter`), OrcaRouter (`orcarouter`), RapidRouter (`rapidrouter`), Cloudflare Workers AI
(`cloudflare-workers-ai`) এবং FreeAI (`freeai`)। M31A custom OpenAI-compatible endpoint-ও সমর্থন
করে, যেমন local vLLM server বা corporate gateway।

Built-in provider-গুলোর নিজস্ব default এবং credential handling রয়েছে। Custom
endpoint-এর জন্য `M31A_PROVIDER_*` environment variable অথবা সংরক্ষিত
provider definition ব্যবহার করুন। এই tutorial-এ source code না বদলে একটি
custom endpoint কনফিগার করা হবে।
## পূর্বশর্ত

- `/chat/completions` (এবং আদর্শভাবে `/models`) এক্সপোজকারী একটি OpenAI-সামঞ্জস্যপূর্ণ এন্ডপয়েন্ট।
- সেই এন্ডপয়েন্টের জন্য একটি API কী, যদি প্রয়োজন হয়।
- M31A ইনস্টল; [প্রমাণীকরণ](/bn/getting-started/authentication) দেখুন।

## ১. প্রোভাইডার সিলেকশন বুঝুন

`packages/core/src/providers/registry.ts` প্রেসিডেন্স ডিফাইন করে:

১. `--provider` বা `M31A_PROVIDER` থেকে একটি স্পষ্ট প্রোভাইডার আইডি;
২. সেটিংস থেকে একটি সংরক্ষিত সিলেকশন;
৩. বিল্ট-ইন `nvidia-nim` ডিফল্ট।

একটি অজানা স্পষ্ট আইডি একটি এরর, NIM-এ সাইলেন্ট ফলব্যাক নয়। এটি টাইপোগুলোকে ভুল প্রোভাইডারকে ট্রাফিক পাঠাতে বাধা দেয়।

`packages/cli/src/config/config.ts`-এ `resolveProviderSelection()` যখন সিলেক্টেড আইডি `nvidia-nim` নয় এবং `M31A_PROVIDER_BASE_URL` সেট থাকে, এনভায়রনমেন্ট ভেরিয়েবল থেকে পুরোপুরি একটি প্রোভাইডার ডেফিনিশন তৈরি করে।

## ২. এনভায়রনমেন্ট দিয়ে কনফিগার করুন

```bash
export M31A_PROVIDER=local
export M31A_PROVIDER_BASE_URL=http://localhost:8000/v1
export M31A_PROVIDER_API_KEY=local-secret
export M31A_PROVIDER_MODEL=my-org/my-model
export M31A_PROVIDER_HEADERS='{"X-Tenant":"engineering"}'
```

ফিল্ড ম্যাপিং:

| ভেরিয়েবল | প্রোভাইডার ফিল্ড |
| --- | --- |
| `M31A_PROVIDER` | নির্বাচিত প্রোভাইডার আইডি। |
| `M31A_PROVIDER_BASE_URL` | `baseUrl`; ট্রেইলিং স্ল্যাশ ট্রিম করা হয়। |
| `M31A_PROVIDER_API_KEY` | `apiKey`; `Authorization: Bearer ...` হিসেবে পাঠানো হয়। |
| `M31A_PROVIDER_MODEL` | ডিফল্ট মডেল আইডি। |
| `M31A_PROVIDER_HEADERS` | এক্সট্রা হেডার자들의 JSON অবজেক্ট। |

ম্যালফর্মড হেডার JSON স্টার্টআপ অ্যাবর্ট করার বদলে উপেক্ষা করা হয়। বেস URL অবশ্যই `http:` বা `https:` হবে; অন্যান্য স্কিম রিজেক্ট হয়। প্রোভাইডার আইডি लोয়ারকেসে নরমালাইজ করা হয়।

## ৩. অথবা একটি ফ্ল্যাগ দিয়ে নির্বাচন করুন

```bash
m31a --provider local -p "Say hello" -o json
```

`--provider` একটি ইনভোকেশনের জন্য যেকোনো সংরক্ষিত সিলেকশনকে ওভাররাইড করে। আপনি যদি একটি स्थায়ী সিলেকশন পছন্দ করেন, রেজলভার সেটিংস থেকে `provider` বা `model.provider` এবং একটি `providers` ম্যাপ পড়ে, কিন্তু সে কীগুলো অ্যাডিটিভ এবং জেনারেটেড সেটিংস স্কিমার অংশ নয়। এনভায়রনমেন্ট ভেরিয়েবলগুলো সবচেয়ে পোর্টেবল অপশন।

## ৪. NIM-স্পেসিফিক ওভাররাইড

যদি আপনার এন্ডপয়েন্ট এখনও NVIDIA NIM কিন্তু কোথাও অন্যเด হোস্টেড, আপনি বিল্ট-ইন প্রোভাইডার রাখতে পারেন এবং এর ডিফল্টগুলো পরিবর্তন করতে পারেন:

```bash
export NVIDIA_NIM_BASE_URL=https://nim.example.com/v1
export NVIDIA_NIM_MODEL=nvidia/your-hosted-model
export NVIDIA_API_KEY=nvapi-...
```

এই ভেরিয়েবলগুলো `packages/core/src/core/nvidiaNimContentGenerator.ts` দ্বারা কনসিউম করা হয়।

## ৫. এন্ডপয়েন্ট ভেরিফাই করুন

জেনেরেটর মডেল লিস্টের জন্য `/models` কোয়েরি করে। চালান:

```bash
m31a --list-models
m31a models list --output-format json
```

দুইটি `my-org/my-model` অন্তর্ভুক্ত করা উচিত। যদি এন্ডপয়েন্ট `/models` ইমপ্লিমেন্ট না করে, লিস্ট কমান্ড শুধু কনফিগার্ড ডিফল্ট দেখাতে পারে; একটি বাস্তব রিকোয়েস্ট সার্বোচ্চ চেক।

তারপর একটি ওয়ান-শট প্রম্পট পাঠান:

```bash
m31a --provider local \
  -m my-org/my-model \
  -p "Reply with exactly: provider ok" \
  -o json > provider-check.json
node -e "const r=require('./provider-check.json'); if(r.error){console.error(r.error);process.exit(1)} console.log(r.response)"
```

## ৬. রিকোয়েস্ট শেপ চেক করুন

জেনারেটেড রিকোয়েস্ট OpenAI চ্যাট-কম্পলিশন কনভেনশন মেনে চলে:

```json
{
  "model": "my-org/my-model",
  "messages": [
    {"role": "system", "content": "..."},
    {"role": "user", "content": "..."}
  ],
  "stream": true,
  "stream_options": {"include_usage": true},
  "max_tokens": 4096
}
```

টুল ডেফিনিশনগুলো OpenAI `function` এন্ট্রিতে `tool_choice: "auto"`-সহ অনুবাদ করা হয়। আপনার গেটওয়ে যদি `stream_options` রিজেক্ট করে, এটি ফিল্ড অ্যাক্সেপ্ট করার জন্য সেট আপ করুন বা একটি কম্প্যাটিবিলিটি শিম দিন; জেনেরেটর স্ট্রিমিং কলের জন্য সবসময় এটি অন্তর্ভুক্ত করে।

## ৭. কাস্টম আইডির জন্য মডেল কনফিগ

যেহেতু M31A-র আপনার মডেলের জন্য কোনো বিল্ট-ইন মেটাডেটা নেই, আপনি যদি চান যে এটি মডেল ডায়ালগে দেখায় তবে একটি ডেফিনিশন এবং রেজোলিউশন যোগ করুন:

```json
{
  "modelConfigs": {
    "modelDefinitions": {
      "my-org/my-model": {
        "displayName": "My Model",
        "tier": "custom",
        "family": "custom",
        "isVisible": true,
        "features": {"thinking": false}
      }
    },
    "modelIdResolutions": {
      "my-org/my-model": {"default": "my-org/my-model"}
    }
  }
}
```

এলিয়াস চেইন এবং ফলব্যাক আচরণের জন্য [মডেল রেজোলিউশন](/bn/concepts/model-resolution) দেখুন। স্ল্যাশ ধারণকারী মডেল আইডি অপরিবর্তিত পাস-থ্রু হয়।

## ৮. সমস্যা সমাধান

| লক্ষণ | সমাধান |
| --- | --- |
| `Unknown provider id` | আইডি অবশ্যই `M31A_PROVIDER` বা `--provider`-এর সাথে মেলতে হবে। |
| চ্যাট কম্পলিশনে 404 | নিশ্চিত করুন বেস URL-এ API ভার্সন পথ অন্তর্ভুক্ত আছে। |
| 401 | API কী এবং হেডার কনফিগারেশন চেক করুন। |
| খালি মডেল লিস্ট | এন্ডপয়েন্ট `/models` ইমপ্লিমেন্ট করতে পারে না; প্রম্পট দিয়ে টেস্ট করুন। |
| টুল-কল এরর | গেটওয়ে অবশ্যই OpenAI-স্টাইল ফাংশন টুলস সাপোর্ট করতে হবে। |

## পরবর্তী ধাপ

- কী স্টোরেজের জন্য [প্রমাণীকরণ](/bn/getting-started/authentication) পড়ুন।
- [মডেল রেজোলিউশন](/bn/concepts/model-resolution) পড়ুন।
- পুরো তালিকার জন্য [এনভায়রনমেন্ট ভেরিয়েবল](/bn/reference/environment-variables) পড়ুন।