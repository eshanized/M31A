---
title: মডেল রেজোলিউশন
description: এলিয়াস, মডেল ডেফিনিশন, আইডি রেজোলিউশন, ফলব্যাক চেইন, এবং থিংকিং এফফর্ট কীভাবে একটি মডেল রিকোয়েস্টকে NIM কল বানায়।
---

যখন M31A "মডেল" বলে, তখন তার মানে হতে পারে ইউজার-ফেসিং এলিয়াস, একটি কনফিগারেশন এলিয়াস, একটি কংক্রিট NIM মডেল আইডি, বা একটি ফলব্যাক চেইনে অবস্থান। রেজোলিউশন সিস্টেম সেগুলোকে আলাদা রাখে।

প্রধান সোর্স ফাইল:

| ফাইল | দায়িত্ব |
| --- | --- |
| `packages/core/src/services/modelConfigService.ts` | এলিয়াস চেইন, ওভাররাইড, আইডি রেজোলিউশন, চেইন। |
| `packages/core/src/config/defaultModelConfigs.ts` | বিল্ট-ইন এলিয়াস, ডেফিনিশন, রেজোলিউশন, চেইন। |
| `packages/core/src/config/models.ts` | শর্ট এলিয়াস এবং ডিফল্ট NIM মডেল। |
| `packages/core/src/availability/policyHelpers.ts` | ফলব্যাক চেইন সিলেকশন এবং স্লাইসিং। |
| `packages/core/src/core/nvidiaNimProtocolHelpers.ts` | থিংকিং এফফর্ট থেকে প্রোভাইডার-স্পেসিফিক ফিল্ড। |

## ১. দুটি ধরনের এলিয়াস

দুই লেয়ার আছে যারা দুটোই কিছুকে এলিয়াস বলে:

**শর্ট এলিয়াস** `packages/core/src/config/models.ts`-এ `auto`, `pro`, `flash`, এবং `flash-lite`। সেগুলোর সবই বর্তমানে ডিফল্ট মডেল `nvidia/nemotron-3-ultra-550b-a55b`-এ রেজলভ হয়। `resolveModel()` একটি অজানা বা খালি স্ট্রিংকে একই ডিফল্টে ম্যাপ করে, এবং স্ল্যাশ ধারণকারী যেকোনো মডেল আইডিকে পাস-থ্রু করে। `experimental.dynamicModelConfiguration` সক্রিয় হলে, `resolveModel()` `modelConfigService.resolveModelId()`-কে ডেলিগেট করে।

**কনফিগারেশন এলিয়াস** `modelConfigs.aliases`-এ নামকৃত প্রিসেট যারা `extends` দিয়ে প্যারেন্ট থেকে ইনহেরিট করতে পারে। `ModelConfigService` রুট থেকে লিফ পর্যন্ত চেইন বানায় এবং চলাকালীন কনফিগ মার্জ করে, যাতে চাইল্ড প্যারেন্টকে ওভাররাইড করতে পারে।

বিল্ট-ইন উদাহরণ:

| এলিয়াস | এক্সটেনডস | উল্লেখযোগ্য কনফিগ |
| --- | --- | --- |
| `base` | — | `temperature: 0`, `topP: 1` |
| `chat-base` | `base` | থটস অন, ৮১৯২ থিংকিং বাজেট, `temperature: 1`, `topP: 0.95`, `topK: 64` |
| `flash-base` | `base` | ডিফল্ট মডেল আইডি পিন করে |
| `classifier` | `base` | `flash-lite`, ছোট আউটপুট এবং থিংকিং বাজেট |
| `prompt-completion` | `base` | `flash-lite`, শূন্য থিংকিং বাজেট |
| `summarizer-default` | `base` | `flash-lite`, ২০০০ আউটপুট টোকেন |
| `chat-compression-default` | — | ডিফল্ট মডেল আইডি পিন করে |

`customAliases` বিল্ট-ইন এলিয়াসের ওপর মার্জ হয়, এবং অন্যান্য রানটাইম সাবসিস্টেম প্রোগ্রামেটিকলি অতিরিক্ত এলিয়াস রেজিস্টার করতে পারে। এলিয়াস চেইন ১০০ এন্ট্রি পর্যন্ত ডেপথ-লিমিটেড।

## ২. ওভাররাইড

ওভাররাইড একটি `ModelConfigKey`-এর সাথে ম্যাচ করে: `model`, অপশনাল `overrideScope` (উদাহরণস্বরূপ একটি সাবএজেন্ট নাম), এবং `isRetry`। প্রতিটি ওভাররাইড এলিয়াস হায়ারার্কিতে যেখানে সে ম্যাচ করে তার উপর ভিত্তি করে একটি লেভেল অ্যাসাইন করে, তারপর লেভেল, স্পেসিফিসিটি, এবং ডিক্লেরেশন অর্ডারের ক্রমে প্রয়োগ করে। প্রতিটি ফিল্ডকে সমানভাবে বিবেচনা করা হয়, তাই একটি অধিক স্পেসিফিক ওভাররাইড টার্গেট মডেলকেও পরিবর্তন করতে পারে।

বিল্ট-ইন ওভাররাইড হলো:

```text
match: { model: "chat-base", isRetry: true }
=> temperature: 1
```

আপনার নিজস্ব যোগ করতে সেটিংসে `modelConfigs.overrides` এবং `modelConfigs.customOverrides` সেট করুন। এটি একটি অ্যাডভান্সড ফিচার; `/model list` এবং একটি হেডলেস প্রোব দিয়ে ভেরিফাই করার পরেই অটোমেশনে এটিতে আস্থা রাখুন।

## ৩. মডেল ডেফিনিশন

`modelDefinitions` মেটাডেটা, রুটিং লজিক নয়। প্রতিটি এন্ট্রি `displayName`, `tier` (`pro`, `flash`, `flash-lite`, `custom`, `auto`), `family`, `isPreview`, `isVisible`, `dialogDescription`, এবং `features` যেন `thinking` এবং `multimodalToolUse` ডিক্লেয়ার করতে পারে।

`ModelConfigService.getAvailableModelOptions()` এই এন্ট্রিগুলো ব্যবহার করে, রেজোলিউশন কনটেক্স্ট (যেন `hasAccessToPreview`) দিয়ে ফিল্টার করে, TUI এবং ACP মডেল লিস্ট পপুলেট করতে। `pro` এবং `flash` যেন হিডেন এলিয়াস রেজিস্ট্রিতে বিদ্যমান কিন্তু আলাদা চয়েস হিসেবে দেখায় না।

## ৪. আইডি রেজোলিউশন

`modelIdResolutions` একটি অনুরোধিত নামকে একটি কংক্রিট আইডির সাথে ম্যাপ করে:

```json
{
  "modelConfigs": {
    "modelIdResolutions": {
      "auto": {
        "default": "nvidia/nemotron-3-ultra-550b-a55b",
        "contexts": [
          {
            "condition": {"requestedModels": ["my-favorite"]},
            "target": "my-provider/my-model"
          }
        ]
      }
    }
  }
}
```

`resolveModelId()` ক্রমে `contexts` ওয়াক করে এবং প্রথম `target` রিটার্ন করে যার কন্ডিশন ম্যাচ করে; অন্যথায় এটি `default` রিটার্ন করে। যদি অনুরোধিত নামের কোনো রেজোলিউশন এন্ট্রি না থাকে, এটি অপরিবর্তিত রিটার্ন করা হয়। `classifierIdResolutions` ক্লাসিফায়ার টিয়ারের জন্য একইভাবে কাজ করে এবং অনুপস্থিত থাকলে রেগুলার মডেল রেজোলিউশনে ফলব্যাক করে। কন্ডিশন `useCustomTools`, `hasAccessToPreview`, এবং `requestedModels` যেন ফ্ল্যাগ টেস্ট করতে পারে।

সকল বিল্ট-ইন শর্ট এলিয়াস বর্তমানে সিঙ্গল ডিফল্ট NIM মডেলে রেজলভ হয়, তাই রেজোলিউশন কাস্টোমাইজ করার প্র্যাকটিক্যাল কারণ হচ্ছে একটি কাস্টম প্রোভাইডার বা একটি ভিন্ন হোস্টেড মডেল।

## ৫. ফলব্যাক চেইন

`modelChains` একটি চেইন নামকে `ModelPolicy` এন্ট্রির একটি অর্ডারড লিস্টের সাথে ম্যাপ করে। প্রতিটি এন্ট্রি একটি মডেল, `isLastResort`, অপশনাল `maxAttempts`, প্রতি ব্যর্থতা টাইপে `actions` (`prompt` বা `silent`), এবং প্রতি ব্যর্থতা টাইপে `stateTransitions` ডিক্লেয়ার করে।

বিল্ট-ইন চেইন:

| চেইন | আচরণ |
| --- | --- |
| `default` | একটি লাস্ট-রিজোর্ট মডেল; প্রতিটি ব্যর্থতা টাইপে প্রম্পট। |
| `auto-default` | একটি লাস্ট-রিজোর্ট মডেল `maxAttempts: 3`সহ; `sticky_retry`সহ ট্রানজিয়েন্ট ব্যর্থতাতে সাইলেন্ট। |
| `lite` | একটি লাস্ট-রিজোর্ট মডেল; সব ব্যর্থতা টাইপে সাইলেন্ট। |

`applyModelSelection()` একটি চেইন বেছে নেয়:

- ডাইনামিক পথে, `flash-lite` রিকোয়েস্ট `lite` ব্যবহার করে; অটো-প্রিফার্ড বা অটো-কনফিগার্ড মডেল কনফিগার্ড এলিয়াসের নামে বা `auto-default` নামের চেইন ব্যবহার করে; অন্যথায় এটি সিঙ্গল-মডেল চেইনে ফলব্যাক করে।
- `resolveChain()` ব্যবহার করার আগে `modelIdResolutions` দিয়ে প্রতিটি এন্ট্রির মডেল আইডি রেজলভ করে।
- `applyDynamicSlicing()` চেইনকে ঘুরিয়ে দেয় যাতে বর্তমানে রেজলভড মডেল প্রথমে থাকে। অটো এবং সেম-ফ্যামিলি সিলেকশন র‍্যাপ আরাউন্ড করে; একটি মডেল جو চেইনতে নেই সেটি শুধু সেই মডেলসহ একটি সিঙ্গল-মডেল চেইন প্রোডিউস করে।
- প্লান মোডে, চেইন অ্যাকশন সাইলেন্ট অ্যাকশনে রিপ্লেস হয়।

`experimental.dynamicModelConfiguration` ডিফল্টলি অফ, তাই লিগ্যাসি হার্ড-কোডেড চেইন সিলেকশন ব্যবহার করা হয় যদি না আপনি অপ্ট-ইন করেন।

## ৬. থিংকিং এফফর্ট

`model.thinkingEffort` `default`, `off`, `minimal`, `low`, `medium`, এবং `high` অ্যাক্সেপ্ট করে। মেন মডেল রোলে, `M31aChat` একটি নন-ডিফল্ট মানকে `thinkingConfig`-এ রূপান্তর করে:

- `off` `includeThoughts: false` এবং শূন্য বাজেট সেট করে।
- `minimal`, `low`, `medium`, এবং `high` থিংকিং লেভেলে ম্যাপ হয়। রিজনিং বাজেট সমর্থন করে এমন মডেল পরিবারের জন্য মানগুলো যথাক্রমে ৪০৯৬, ৪০৯৬, সর্বোচ্চ ১৬৩৮৪, এবং পরিবারের সর্বোচ্চ বাজেট (Nemotron Ultra মডেলের জন্য ৩২৭৬৮)।

`resolveNimThinkingBodyPatch()` তারপর সেই কনফিগকে প্রতি মডেল ফ্যামিলি প্রোভাইডার ফিল্ডে অনুবাদ করে: `reasoning_effort`, `reasoning_budget`, বা `chat_template_kwargs` যেন DeepSeek এবং Kimi-এর জন্য `thinking: true`। NIM জেনেরেটর এগুলোকে `max_tokens`-সহ রিকোয়েস্ট বডিতে যোগ করে।

## ৭. রেজোলিউশন ভেরিফাই করা

```bash
m31a --list-models
m31a models list --output-format json
m31a models list --provider tokenrouter --output-format json
m31a -p "Reply with one word" --model nvidia/nemotron-3-ultra-550b-a55b -o json
```

TUI-তে, `/model list` এবং `/model set <name>` এক্টিভ মডেল ইনস্পেক্ট ও পরিবর্তন করে। `TOKENROUTER_MODEL` TokenRouter-এর এবং `ORCAROUTER_MODEL` OrcaRouter-এর প্রাথমিক মডেল নির্বাচন করে (ডিফল্ট `orcarouter/auto`, যা NIM `auto` এলিয়াস নয়); `M31A_MODEL` এবং `NVIDIA_NIM_MODEL` অন্য ইন্টারন্যাল পথে ওভাররাইড করতে পারে। প্রোভাইডার বেছে নিতে `--provider tokenrouter` এবং মডেল বেছে নিতে `--model` ব্যবহার করুন। কাস্টম এন্ডপয়েন্টের জন্য, [কাস্টম প্রোভাইডার](/bn/tutorials/custom-provider) দেখুন।

## পরবর্তী ধাপ

- রেজোলিউশন কোথায় হয় তার জন্য [এজেন্ট লুপ](/bn/concepts/agent-loop) পড়ুন।
- `modelConfigs` কী-র জন্য [সেটিংস রেফারেন্স](/bn/reference/settings) পড়ুন।
- একটি কংক্রিট সেটআপের জন্য [কাস্টম প্রোভাইডার](/bn/tutorials/custom-provider) পড়ুন।