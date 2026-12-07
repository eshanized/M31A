---
title: একটি অবিশ্বস্ত রিপোজিটরি হাঁড়ান
description: এজেন্টকে অপরিচিত কোডে কাজ করার অনুমতি দেওয়ার আগে ফোল্ডার ট্রাস্ট, আপ্রুবাল মোড, পলিসি, কনটেইনার বা Seatbelt, এবং প্রোক্সি নেটওয়ার্কিং লেয়ার করুন।
---

এই টিউটোরিয়াল একটি এমন রিপোজিটরির জন্য একটি ডিফেনসিভ কনফিগারেশন সেট করে जिसপে আপনি আস্থা করেন না। এটি [স্যান্ডবক্সিং এবং ট্রাস্ট](/bn/guides/sandboxing) এবং [পলিসি ইভ্যালুয়েশন](/bn/concepts/policy-evaluation)-এ বর্ণিত লেয়ারগুলোকে কম্বাইন করে।

কোনো একক কন্ট্রোল পর্যাপ্ত নয়: ট্রাস্ট নির্ধারণ করে কনটেক্স্ট কী লোড হবে, পলিসি নির্ধারণ করে কোন কল অনুমোদিত, এবং একটি স্যান্ডবক্স সীমাবদ্ধ করে যে একটি অনুমোদিত কল কীতে পৌঁছাতে পারে।

## ১. সবচেয়ে ছোট সারফেস দিয়ে শুরু করুন

রিপোজিটরিটি একটি ডিস্পোজেবল ডিরেক্টরিতে ক্লোন করুন এবং প্ল্যান মোডে শুরু করুন:

```bash
git clone https://example.com/untrusted.git /tmp/untrusted-review
cd /tmp/untrusted-review
m31a --approval-mode plan
```

প্ল্যান মোড ডিফল্ট পলিসি দিয়ে রাইট এবং শেল টুলস ডিনি করে, যখন `read_file`, `glob`, এবং `grep_search` যেন রিড-ওনলি টুলস উপলব্ধ থাকে। একটি `plan-mode-command-guard` সেফটি চেকার একটি ব্যাকস্টপ যা কমান্ড সেপারেটর, রিডাইরেক্ট, সাবস্টিটিউশন, এবং পরিচিত মিউটেটিং বাইনারি রিজেক্ট করে এমনকি যদি ভবিষ্যতে কোনো রুল প্ল্যান মোডে শেল এক্সিকিউশন অনুমতি দেয়।

ফোল্ডারকে এখনো স্থায়ীভাবে ট্রাস্ট করবেন না। আপনি যখন প্রজেক্ট কনটেক্স্টের প্রয়োজন হবে তभी বর্তমান সেশনের জন্য `--skip-trust` ব্যবহার করুন।

## ২. ট্রাস্ট স্পষ্ট রাখুন

```json
{
  "security": {
    "folderTrust": {"enabled": true},
    "disableYoloMode": true,
    "disableAlwaysAllow": true,
    "enableConseca": false
  },
  "admin": {"secureModeEnabled": true}
}
```

- `security.folderTrust.enabled` ট্রাস্ট গেট সক্রিয় রাখে।
- `security.disableYoloMode` `--yolo` এবং `--approval-mode yolo` ব্লক করে।
- `security.disableAlwaysAllow` "সর্বদা অনুমতি দাও" অপশনগুলো সরিয়ে দেয়।
- `admin.secureModeEnabled` উভয়কে সংগঠন-ব্যাপী প্রয়োগ করে।

CI-তে, `M31A_TRUST_WORKSPACE=true` একটি স্পষ্ট ওভাররাইড; অপরিচিত কোডের সাথে ইন্টারঅ্যাক্টিভ কাজের জন্য এটি সেট করবেন না।

## ৩. ডিনি রুল যোগ করুন

`<project>/.m31a/policies/hardening.toml` তৈরি করুন:

```toml
[[rule]]
toolName = "run_shell_command"
argsPattern = ".*(curl|wget|ssh|nc|bash -c).*"
decision = "deny"
priority = 500
denyMessage = "Network and interpreter commands are blocked in this repository."

[[rule]]
toolName = ["read_file", "grep_search", "glob"]
argsPattern = ".*(\\.env|id_rsa|\\.aws/credentials|gha-creds-.*\\.json).*"
decision = "deny"
priority = 500
denyMessage = "Credential files are out of scope."

[[safety_checker]]
toolName = ["write_file", "replace", "apply_patch"]
priority = 600
[safety_checker.checker]
type = "in-process"
name = "allowed-path"
required_context = ["environment"]
```

ওয়ার্কস্পেস রুল টিয়ার ৩-এ থাকে, তাই সেগুলো বিল্ট-ইন টিয়ার ১ রুলকে ওভাররাইড করে। সেগুলো লোডেড কিনা কনফার্ম করতে `/policies list` ব্যবহার করুন। মনে রাখবেন যে আর্গুমেন্ট প্যাটার্ন সেফ, লিনিয়ার-টাইম রেগুলার এক্সপ্রেশন হিসেবে কম্পাইল হওয়া উচিত; ক্যাটাস্ট্রোফিক ব্যাকট্র্যাকিং কনস্ট্রাক্ট ব্যবহার করবেন না।

একক ইনভোকেশনের জন্য, আপনি একটি ফাইলও পাস করতে পারেন:

```bash
m31a --policy ./hardening.toml
```

## ৪. টুলস এবং এক্সটেনশন সীমাবদ্ধ করুন

```json
{
  "tools": {
    "core": ["read_file", "glob", "grep_search", "list_directory"],
    "exclude": ["web_search", "web_fetch"]
  },
  "mcp": {"allowed": [], "excluded": ["*"]},
  "skills": {"enabled": false},
  "extensions": {"disabled": ["*"]},
  "security": {
    "blockGitExtensions": true,
    "allowedExtensions": [],
    "toolSandboxing": true,
    "environmentVariableRedaction": {
      "enabled": true,
      "blocked": ["NVIDIA_API_KEY", "AWS_SECRET_ACCESS_KEY"]
    }
  },
  "advanced": {"ignoreLocalEnv": true}
}
```

প্রভাব:

- `tools.core` বিল্ট-ইন সেটকে সীমাবদ্ধ করে এবং কিছুটা কম প্রায়োরিটিতে ক্যাচ-অল ডিনি যোগ করে।
- `mcp.excluded` প্রতিটি MCP সার্ভারকে ডিনি করে; `--allowed-mcp-server-names` একটি রানের জন্য এটিকে আরও সংকীর্ণ করতে পারে।
- স্কিল এবং এক্সটেনশন ডিজেবল করলে রিপোজিটরির সাথে বান্ডলড এক্সিকিউটেবল কনটেন্ট সরিয়ে যায়।
- `security.toolSandboxing` পুরো প্রসেসের বদলে পৃথক টুলসকে আইসোলেট করে।
- এনভায়রনমেন্ট রিড্যাকশন এবং `advanced.ignoreLocalEnv` সিক্রেটকে কনটেক্স্টের বাহিরে রাখে।

## ৫. প্রসেস আইসোলেশন যোগ করুন

### কনটেইনার স্যান্ডবক্স (macOS এবং Linux)

```bash
export M31A_SANDBOX=docker      # অথবা podman, অথবা অটো-ডিটেক্টের জন্য true
```

চেকআউট থেকে `npm run build:all` দিয়ে একবার ইমেজ বানান। ডিফল্ট ইমেজ `ghcr.io/eshanized/m31a-sandbox:0.2.4`; `M31A_SANDBOX_IMAGE` দিয়ে ওভাররাইড করুন। প্রজেক্ট ডিরেক্টরি এবং সিস্টেম টেম্প ডিরেক্টরি রিড-রাইট মাউন্টেড, এবং তৈরি ফাইলগুলো আপনার হোস্ট ইউজারের সাথে ম্যাপ করা হয়।

অতিরিক্ত কন্ট্রোল:

| ভেরিয়েবল | উদ্দেশ্য |
| --- | --- |
| `SANDBOX_MOUNTS` | এক্সট্রা মাউন্টস। |
| `SANDBOX_PORTS` | এক্সপোজড পোর্টস। |
| `SANDBOX_ENV` | এক্সট্রা এনভায়রনমেন্ট ভেরিয়েবল। |
| `M31A_SANDBOX_PROXY_COMMAND` | `:::8877`-এ শোনা একটি প্রোক্সি কমান্ড। |

### macOS Seatbelt

```bash
export SEATBELT_PROFILE=restrictive-closed
```

প্রোফাইল `permissive-*`, `restrictive-*`, এবং `strict-*` গ্রুপে আনা হয়, প্রতিটির `-open`, `-proxied`, এবং ক্লোজড ভারিয়েন্টসহ। বিল্ট-ইন ডেফিনিশন `packages/cli/src/utils/sandboxBuiltinProfiles.ts`-এ থাকে। কাস্টম প্রোফাইলের জন্য `.m31a/sandbox-macos-<profile>.sb` তৈরি করুন এবং `SEATBELT_PROFILE=<profile>` সেট করুন।

### প্রোক্সিড নেটওয়ার্কিং

`M31A_SANDBOX_PROXY_COMMAND`-কে একটি কমান্ডে সেট করুন যা পোর্ট `8877`-এ প্রোক্সি শুরু করে। M31A এটি স্যান্ডবক্সের সাথে শুরু এবং বন্ধ করে। গন্তব্যগুলো অ্যালোওলিস্ট করতে আপনার নিয়ন্ত্রণাধীন প্রোক্সি ব্যবহার করুন; `-proxied` Seatbelt প্রোফাইল এবং কনটেইনার স্যান্ডবক্স দুটোই এটিকে সাপোর্ট করে।

## ৬. ভেরিফিকেশন চেকলিস্ট

কোনো পরিবর্তন গ্রহণ করার আগে এটি চালান:

```bash
# TUI-র ভিতরে মোড এবং ইফেক্টিভ রুল কনফার্ম করুন:
# /policies list
# /tools list
# /mcp list

# কনফার্ম করুন কিছুই স্যান্ডবক্স থেকে বের হয়নি:
git status --short
git diff --stat

# কনফার্ম করুন স্যান্ডবক্স সক্রিয়:
echo "$M31A_SANDBOX $SEATBELT_PROFILE"
```

তারপর এজেন্টকে একটি নিরাপদে ব্লকড অ্যাকশন করতে বলুন, উদাহরণস্বরূপ একটি নেটওয়ার্ক ফেচ বা প্রজেক্টের বাইরে একটি রাইট। এটিকে একটি পলিসি ডেনায়াল বা একটি কনফার্মেশন প্রম্পট পেতে হবে, কখনো সাইলেন্ট সাক্সেস নয়।

## ৭. সুপারিশ করা ওয়ার্কফ্লো

১. কোনো ট্রাস্ট এবং কোনো এক্সটেনশন ছাড়া `plan` মোডে রিভিউ করুন।
২. যদি এডিট প্রয়োজন হয়, কনটেইনার স্যান্ডবক্স এবং `default` মোড ব্যবহার করুন।
৩. সংকীর্ণ কমান্ড প্রিফিক্সসহ নির্দিষ্ট টুলস অনুমতি দিন; ব্যাপক "সর্বদা অনুমতি দাও" এড়াতে হয়।
৪. সিক্রেটগুলো হোস্ট এনভায়রনমেন্টে রাখুন, সেটিংস এবং `M31A.md` থেকে বাহিরে।
৫. অবিশ্বস্ত কোড শুধু ডিস্পোজেবল ক্লোন বা ওয়ার্কট্রিতে চালান।
৬. রিভিউ 끝나লে অস্থায়ী পলিসি এবং ট্রাস্ট এন্ট্রি সরান।

::warning
কনটেইনার এবং Seatbelt ব্লাস্ট রেডিয়াস কমাতে পারে; তারা ম্যালিশিয়াস কোডকে নিরাপদ করে না। হুক, MCP সার্ভার, এবং এক্সটেনশন স্ক্রিপ্ট আপনার প্রিবিলেজের সাথে এক্সিকিউট হয় যতক্ষণ না স্যান্ডবক্স সেগুলোকে সীমাবদ্ধ করে।
::

## সমস্যা সমাধান

| লক্ষণ | সমাধান |
| --- | --- |
| খুব সारे কনফার্মেশন | YOLO-এ স্যুইচ করার বদলে কমান্ড প্রিফিক্স দিয়ে একটি অ্যালো রুল সংকীর্ণ করুন। |
| প্রয়োজনীয় টুল অনুপস্থিত | `tools.core` এবং `tools.exclude` চেক করুন। |
| নেটওয়ার্ক কল ডিনি | একটি প্রোক্সিড প্রোফাইল এবং একটি স্পষ্ট প্রোক্সি অ্যালোওলিস্ট ব্যবহার করুন। |
| স্যান্ডবক্স সক্রিয় নয় | `M31A_SANDBOX` Docker/Podman চায়; macOS Seatbelt অটো-ডিটেক্ট করে। |
| রুল প্রয়োগ হয়নি | `/policies list` দিয়ে টিয়ার প্রেসিডেন্স চেক করুন। |

## পরবর্তী ধাপ

- প্রতিটি ভেরিয়েবল এবং প্রোফাইলের জন্য [স্যান্ডবক্সিং](/bn/guides/sandboxing) পড়ুন।
- প্রেসিডেন্সের জন্য [পলিসি ইভ্যালুয়েশন](/bn/concepts/policy-evaluation) পড়ুন।
- রিড-ওনলি ওয়ার্কফ্লোর জন্য [ডিফ রিভিউ করুন](/bn/tutorials/code-review) পড়ুন।