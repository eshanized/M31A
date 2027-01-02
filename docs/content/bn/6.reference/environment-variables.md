---
title: এনভায়রনমেন্ট ভেরিয়েবল
description: M31A প্রমাণীকরণ, স্যান্ডবক্সিং, IDE ইন্টিগ্রেশন, টেলিমেট্রি, এবং আউটপুটকে প্রভাবিত করা এনভায়রনমেন্ট ভেরিয়েবল।
---

M31A এনভায়রনমেন্ট ভেরিয়েবল সরাসরি এবং `.env` ফাইলর মাধ্যমে পড়ে। নিচের তালিকা সোর্সে পাওয়া ইউজার-ফেসিং ভেরিয়েবলগুলোর একটি কিউরেটেড সেট; অতিরিক্ত ইন্টারন্যাল এবং টেস্ট-ওনলি ভেরিয়েবল বিদ্যমান। প্রজেক্ট `.env` ফাইলগুলো `advanced.ignoreLocalEnv` দিয়ে উপেক্ষা করা যেতে পারে।

## প্রমাণীকরণ এবং মডেল

| ভেরিয়েবল | উদ্দেশ্য |
| --- | --- |
| `NVIDIA_API_KEY` | NVIDIA NIM API কী। ডিফল্ট `nvidia-nim` প্রমাণীকরণের জন্য আবশ্যক। |
| `NVIDIA_NIM_BASE_URL` | `nvidia-nim` প্রোভাইডারের বেস URL ওভাররাইড করুন। |
| `NVIDIA_NIM_MODEL` | `nvidia-nim`-এর ডিফল্ট মডেল ওভাররাইড করুন। |
| `GROQ_API_KEY` | `groq` প্রোভাইডারের জন্য Groq API কী। |
| `GROQ_BASE_URL` | `groq` প্রোভাইডারের বেস URL ওভাররাইড করুন। |
| `GROQ_MODEL` | `--provider groq` নির্বাচিত হলে ডিফল্ট মডেল ওভাররাইড করুন। |
| `OPENROUTER_API_KEY` | `openrouter` প্রোভাইডারের জন্য OpenRouter API কী। |
| `OPENROUTER_BASE_URL` | `openrouter` প্রোভাইডারের বেস URL ওভাররাইড করুন। |
| `OPENROUTER_MODEL` | `--provider openrouter` নির্বাচিত হলে ডিফল্ট মডেল ওভাররাইড করুন। |
| `TOKENROUTER_API_KEY` | TokenRouter API কী। |
| `TOKENROUTER_BASE_URL` | TokenRouter বেস URL; ডিফল্ট `https://api.tokenrouter.com/v1`। |
| `TOKENROUTER_MODEL` | TokenRouter-এর প্রাথমিক মডেল আইডি। |
| `ORCAROUTER_API_KEY` | `orcarouter` প্রোভাইডারের জন্য OrcaRouter API কী। |
| `ORCAROUTER_BASE_URL` | OrcaRouter বেস URL ওভাররাইড (ডিফল্ট `https://api.orcarouter.ai/v1`)। |
| `ORCAROUTER_MODEL` | OrcaRouter ডিফল্ট মডেল ওভাররাইড (ডিফল্ট `orcarouter/auto`)। |
| `RAPIDROUTER_API_KEY` | `rapidrouter` প্রোভাইডারের জন্য RapidRouter API কী। |
| `RAPIDROUTER_BASE_URL` | RapidRouter বেস URL ওভাররাইড (ডিফল্ট `https://rapidrouter.ai/api/v1`)। |
| `RAPIDROUTER_MODEL` | RapidRouter ডিফল্ট মডেল ওভাররাইড (ডিফল্ট `rapidrouter/auto`)। |
| `FREEAI_API_KEY` | `freeai` প্রোভাইডারের জন্য FreeAI API কী। |
| `FREEAI_BASE_URL` | FreeAI বেস URL ওভাররাইড (ডিফল্ট `https://www.freeai.com/api/v1`)। |
| `FREEAI_MODEL` | FreeAI ডিফল্ট মডেল ওভাররাইড (ডিফল্ট `auto/coding:free`)। |
| `CLOUDFLARE_API_TOKEN` | Workers AI inference এবং model discovery-এর জন্য Cloudflare API token। |
| `CLOUDFLARE_ACCOUNT_ID` | ৩২-অক্ষরের hexadecimal Cloudflare Account ID; account-scoped endpoint তৈরি করতে ব্যবহৃত হয়। |
| `CLOUDFLARE_MODEL` | Cloudflare Workers AI মডেল ওভাররাইড (ডিফল্ট `@cf/zai-org/glm-4.7-flash`)। |
| `M31A_AUTH_OVERRIDE` | রিলঞ্চের সময় ব্যবহৃত ইন্টারন্যাল অথ-টাইপ হ্যান্ডঅফ। |
| `M31A_DEFAULT_AUTH_TYPE` | ডিফল্ট প্রমাণীকরণ টাইপ। |
| `M31A_PROVIDER` | প্রোভাইডার আইডি ওভাররাইড। |
| `M31A_PROVIDER_API_KEY` | কাস্টম প্রোভাইডারের জন্য API কী। |
| `M31A_PROVIDER_BASE_URL` | কাস্টম প্রোভাইডারের জন্য বেস URL। |
| `M31A_PROVIDER_HEADERS` | কাস্টম প্রোভাইডারের জন্য এক্সট্রা হেডার। |
| `M31A_PROVIDER_MODEL` | কাস্টম প্রোভাইডারের জন্য মডেল আইডি। |
| `M31A_CUSTOM_HEADERS` | JSON-এনকোডেড কাস্টম রিকোয়েস্ট হেডার। |
| `M31A_API_HEADERS_TIMEOUT_MS` | API রিকোয়েস্টের জন্য হেডার টাইমআউট। |
| `M31A_MODEL` | কিছু ইন্টারন্যাল পথ দ্বারা ব্যবহৃত মডেল ওভাররাইড। |

## স্যান্ডবক্সিং

| ভেরিয়েবল | উদ্দেশ্য |
| --- | --- |
| `M31A_SANDBOX` | `true`, `docker`, `podman`, বা একটি স্যান্ডবক্স কমান্ড। |
| `M31A_SANDBOX_PROXY_COMMAND` | `:::8877`-এ প্রোক্সি শুরু করার কমান্ড। |
| `M31A_SANDBOX_IMAGE` | স্যান্ডবক্স কনটেইনার ইমেজ ওভাররাইড করুন। |
| `M31A_SANDBOX_IMAGE_TAG` | স্যান্ডবক্স ইমেজ ট্যাগ ওভাররাইড করুন। |
| `SEATBELT_PROFILE` | macOS Seatbelt প্রোফাইল (ডিফল্ট `permissive-open`।) |
| `SANDBOX_MOUNTS` | অতিরিক্ত কনটেইনার মাউন্ট। |
| `SANDBOX_PORTS` | অতিরিক্ত এক্সপোজড পোর্ট। |
| `SANDBOX_ENV` | কনটেইনারের জন্য অতিরিক্ত এনভায়রনমেন্ট ভেরিয়েবল। |
| `SANDBOX_FLAGS` | কনটেইনার রানটাইমে পাঠানো অতিরিক্ত CLI ফ্ল্যাগ। |
| `SANDBOX_SET_UID_GID` | কনটেইনার ইউজার/গ্রুপ আইডি হোস্ট ইউজারের সাথে ম্যাপ করুন (`true`/`false`)। |
| `BUILD_SANDBOX` | কাস্টম স্যান্ডবক্স রি-বিল্ড করতে `1` সেট করুন। |
| `BUILD_SANDBOX_FLAGS` | স্যান্ডবক্স বিল্ডের জন্য এক্সট্রা ফ্ল্যাগ। |

## ওয়ার্কস্পেস এবং ট্রাস্ট

| ভেরিয়েবল | উদ্দেশ্য |
| --- | --- |
| `M31A_HOME` | প্রতি-ইউজার কনফিগারেশন হোম ওভাররাইড করুন। |
| `M31A_CONFIG_DIR` | কনফিগারেশন ডিরেক্টরি ওভাররাইড করুন। |
| `M31A_TRUST_WORKSPACE` | ওয়ার্কস্পেস ট্রাস্ট স্টেট বাধ্য করার জন্য `true` বা `false`। |
| `M31A_RESTRICTED_MODE` | আনট্রাস্টেড/রেস্ট্রিক্টেড ওয়ার্কস্পেস মোড বাধ্য করতে `true` সেট করুন। |
| `M31A_SYSTEM_MD` | অতিরিক্ত সিস্টেম কনটেক্স্ট কনটেন্ট। |
| `M31A_WRITE_SYSTEM_MD` | ডিস্কে সিস্টেম কনটেক্স্ট লেখাকে কন্ট্রোল করে। |
| `M31A_PLANS_DIR` | হুকসে প্ল্যান আর্টিফ্যাক্টের জন্য ব্যবহৃত ডিরেক্টরি। |
| `M31A_AUTO_FORMAT` | `false` সেট থাকলে অটোমেটিক ফরম্যাটিং ডিজেবল করুন। |
| `M31A_FORCE_FILE_STORAGE` | OS কীচেইনের বদলে ফাইল-ভিত্তিক সিক্রেট স্টোরেজ বাধ্য করুন। |
| `M31A_SYSTEM_DEFAULTS_PATH` | সিস্টেম ডিফল্টস JSON ফাইলের পাথ ওভাররাইড করুন। |
| `M31A_SYSTEM_SETTINGS_PATH` | সিস্টেম সেটিংস JSON ফাইলের পাথ ওভাররাইড করুন। |
| `M31A_TRUSTED_FOLDERS_PATH` | ট্রাস্টেড ফোল্ডারস JSON ফাইলের পাথ ওভাররাইড করুন। |

## হাব এবং রিমোট গেটওয়ে

| ভেরিয়েবল | উদ্দেশ্য |
| --- | --- |
| `M31A_HUB_DATA_DIR` | হাব ডেমন এবং শিডিউলের জন্য ডেটা ডিরেক্টরি। |
| `M31A_REMOTE_DATA_DIR` | M31A Remote Gateway স্টেটের (`config.json`, `auth.json`, `sessions.json`, `tasks.json`) ডেটা ডিরেক্টরি। |
| `M31A_REMOTE_CLOUD_URL` | `m31a remote connect` / `m31a remote start --cloud`-এর ডিফল্ট সেলফ-হোস্টেড M31A Remote Cloud রিলে URL। |

## ওয়েব ও DevTools

| ভেরিয়েবল | উদ্দেশ্য |
| --- | --- |
| `M31A_WEB_FETCH_MAX_BYTES` | `web_fetch`-এর ডিকোডেড রেসপন্স বডির সর্বোচ্চ আকার (ডিফল্ট `10485760`, সীমা 1 KiB–50 MiB)। |
| `M31A_LIGHTPANDA_BINARY` | JS-রেন্ডারড `web_fetch`-এর জন্য Lightpanda এক্সিকিউটেবল পাথ ওভাররাইড করুন। |
| `M31A_DEVTOOLS_PORT` | `@m31a/devtools` ইনস্পেক্টর পোর্ট ওভাররাইড করুন। |
| `M31A_DEVTOOLS_INCLUDE_LOCALHOST` | `@m31a/devtools`-এ localhost ট্র্যাফিক ক্যাপচার অনুমোদন করুন। |

## টেলিমেট্রি এবং অবজারভেবিলিটি

| ভেরিয়েবল | উদ্দেশ্য |
| --- | --- |
| `M31A_TELEMETRY_ENABLED` | টেলিমেট্রি এনাবল করুন। |
| `M31A_TELEMETRY_OUTFILE` | টেলিমেট্রি ফাইলে লিখুন। |
| `M31A_TELEMETRY_TARGET` | টেলিমেট্রি টার্গেট। |
| `M31A_TELEMETRY_OTLP_ENDPOINT` | OTLP এন্ডপয়েন্ট। |
| `M31A_TELEMETRY_OTLP_HEADERS` | OTLP হেডার। |
| `M31A_TELEMETRY_OTLP_PROTOCOL` | OTLP প্রোটোকল। |
| `M31A_TELEMETRY_TRACES_ENABLED` | ট্রেস এনাবল করুন। |
| `M31A_TELEMETRY_LOG_PROMPTS` | প্রম্পট কনটেন্ট লগ করুন (সেনসিটিভ ডেটার সাথে এড়ান)। |
| `M31A_DEBUG` | ডিবাগ লগিং এনাবল করুন। |
| `M31A_DEBUG_LOG_FILE` | ডিবাগ লগ এই ফাইলে লিখুন। |
| `M31A_ACTIVITY_LOG` | অ্যাক্টিভিটি লগ আউটপুট টার্গেট। |
| `M31A_ACTIVITY_LOG_TARGET` | অ্যাক্টিভিটি লগ ডেস্টিনেশন। |
| `M31A_CONTEXT_TRACE_DIR` | কনটেক্স্ট ট্রেসিং ডিবাগ আউটপুট লেখার ডিরেক্টরি। |
| `M31A_STRICT_TELEMETRY_LIMITS` | কঠোর টেলিমেট্রি পেলোড/অ্যাট্রিবিউট সীমা প্রয়োগ করুন। |
| `M31A_MEMORY_MONITOR_INTERVAL` | মেমরি মনিটরিং টেলিমেট্রির ইন্টারভাল। |
| `M31A_EVENT_LOOP_MONITOR_ENABLED` | ইভেন্ট-লুপ ল্যাগ মনিটরিং টেলিমেট্রি সক্রিয় করুন। |
| `M31A_TRANSPARENCY_OUT_DIR` | `npm run transparency:generate`-এর আউটপুট ডিরেক্টরি ওভাররাইড করুন (ডিফল্ট `dist/transparency`)। |

## টার্মিনাল এবং রেন্ডারিং

| ভেরিয়েবল | উদ্দেশ্য |
| --- | --- |
| `NO_COLOR` | কালার আউটপুট ডিজেবল করুন। |
| `FORCE_COLOR` | কালার আউটপুট বাধ্য করুন। |
| `TERM` / `COLORTERM` | টার্মিনাল ক্যাপাবিলিটি ডিটেকশন। |
| `M31A_REDUCED_MOTION` | সেট থাকলে UI স্পিনার/অ্যানিমেশন আপডেট কমায়। |
| `M31A_ICON_MODE` | টার্মিনাল আইকন মোড ওভাররাইড করুন (`ascii` বা `nerd-font`); `ui.iconMode`-এর চেয়ে অগ্রাধিকার পায়। |
| `M31A_NO_FONT_INSTALL` | Windows-এ স্বয়ংক্রিয় Cascadia Mono NF ফন্ট ইনস্টলেশন বন্ধ করতে `1` সেট করুন। |
| `M31A_NO_RELAUNCH` | স্বয়ংক্রিয় প্রসেস রিলঞ্চ বন্ধ করুন (হাব, রিমোট গেটওয়ে, শিডিউল ও ACP অ্যাডাপ্টার দ্বারা ব্যবহৃত)। |
| `DEBUG` | জেনারেল ডিবাগ ফ্ল্যাগ; ডিফল্টে প্রজেক্ট কনটেক্স্ট থেকে বাদ। |
| `CI` / `GITHUB_ACTIONS` | CI এনভায়রনমেন্ট ডিটেকশন। |

## প্রেসিডেন্স

এনভায়রনমেন্ট ভেরিয়েবল সাধারণত ফাইল সেটিংসকে ওভাররাইড করে, এবং কমান্ড-লাইন ফ্ল্যাগ এনভায়রনমেন্ট ভেরিয়েবলকে ওভাররাইড করে। উদাহরণস্বরূপ, `--skip-trust` বর্তমান প্রসেসের জন্য `M31A_TRUST_WORKSPACE=true` সেট করে।

## পরবর্তী ধাপ

সম্পর্কিত সেটিংসের জন্য [স্যান্ডবক্সিং](/bn/guides/sandboxing) এবং [কনফিগারেশন](/bn/guides/configuration) দেখুন।