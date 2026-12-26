---
title: স্যান্ডবক্সিং এবং ট্রাস্ট
description: ওয়ার্কস্পেস ট্রাস্ট, macOS Seatbelt প্রোফাইল, কনটেইনার স্যান্ডবক্স, এবং প্রোক্সিড নেটওয়ার্কিং।
---

M31A এজেন্ট কার্যকলাপকে নিয়ন্ত্রণে রাখতে লেয়ারড কন্ট্রোল ব্যবহার করে: **ওয়ার্কস্পেস ট্রাস্ট**, **আপ্রুবাল মোড এবং পলিসি** (দেখুন [আপ্রুবাল মোড](/bn/guides/approval-modes)), এবং ঐচ্ছিক **প্রসেস স্যান্ডবক্সিং**।

## ওয়ার্কস্পেস ট্রাস্ট

ফাইল এবং শেল টুলস بحرية কাজ করার আগে একটি ফোল্ডার বিশ্বস্ত হতে হবে। প্রথম রানে, M31A ট্রাস্টের জন্য প্রম্পট করে। এটিকে কন্ট্রোল করুন:

- `--skip-trust` — শুধু বর্তমান সেশনের জন্য ট্রাস্ট,
- `/permissions trust` — ইন্টারঅ্যাক্টিভলি ট্রাস্ট করুন,
- `security.folderTrust.enabled` — গ্লোবাল টগল (ডিফল্ট `true`),
- `M31A_TRUST_WORKSPACE=true` — নন-ইন্টারঅ্যাক্টিভ/CI ওভাররাইড।

## macOS Seatbelt

macOS-এ, M31A `SEATBELT_PROFILE` দ্বারা নির্বাচিত প্রোফাইলসহ `sandbox-exec` ব্যবহার করে:

| প্রোফাইল গ্রুপ | রিডস | রাইটস |
| --- | --- | --- |
| `permissive-*` | ব্রড | প্রজেক্ট ফোল্ডার |
| `restrictive-*` | সীমাবদ্ধ | প্রজেক্ট ফোল্ডার |
| `strict-*` | ওয়ার্কিং ডিরেক্টরি | ওয়ার্কিং ডিরেক্টরি |

প্রতিটি গ্রুপে `-open` (আউটবাউন্ড নেটওয়ার্ক অনুমত) এবং `-proxied` (প্রোক্সির মাধ্যমে নেটওয়ার্ক) ভারিয়েন্টস, প্লাস ক্লোজড এলিয়াস থাকে। বিল্ট-ইন ডেফিনিশন সংশ্লিষ্ট `.sb` ফাইলসহ `packages/cli/src/utils/sandboxBuiltinProfiles.ts`-এ থাকে। একটি কাস্টম প্রোফাইল সেট করতে `.m31a/sandbox-macos-<profile>.sb` তৈরি করুন এবং `SEATBELT_PROFILE=<profile>` সেট করুন।

## কনটেইনার স্যান্ডবক্সিং

macOS এবং লিনাক্সে, একটি কনটেইনার স্যান্ডবক্স সক্ষম করুন:

```bash
export M31A_SANDBOX=true       # অটো-ডিটেক্ট docker বা podman
export M31A_SANDBOX=docker     # Docker বাধ্য করুন
export M31A_SANDBOX=podman     # Podman বাধ্য করুন
```

`M31A_SANDBOX` একটি কমান্ড নামও অ্যাক্সেপ্ট করে। `sandboxConfig.ts` `docker`, `podman`, `sandbox-exec`, `runsc`, `lxc`, এবং `windows-native` রিকগ্নাইজ করে। macOS Seatbelt অটো-ডিটেক্ট করে; Docker এবং Podman স্পষ্ট অপ্ট-ইন চায়।

`npm run build:all` দিয়ে একবার ইমেজ বানান। ইমেজ `ghcr.io/eshanized/m31a-sandbox:2.7.0`। প্রজেক্ট ডিরেক্টরি এবং সিস্টেম টেম্প ডিরেক্টরি রিড-রাইট মাউন্টেড, এবং তৈরি ফাইলগুলো আপনার হোস্ট ইউজার/গ্রুপে ম্যাপ হয়। কনটেইনার অটোমেটিকলি শুরু ও সরানো হয়।

অতিরিক্ত কাস্টোমাইজেশন:

| ভেরিয়েবল | উদ্দেশ্য |
| --- | --- |
| `SANDBOX_MOUNTS` | এক্সট্রা মাউন্টস। |
| `SANDBOX_PORTS` | এক্সপোজড পোর্টস। |
| `SANDBOX_ENV` | এক্সট্রা এনভায়রনমেন্ট ভেরিয়েবল। |
| `M31A_SANDBOX_IMAGE` | স্যান্ডবক্স ইমেজ ওভাররাইড করুন। |
| `BUILD_SANDBOX=1` | কাস্টম স্যান্ডবক্স রি-বিল্ড করুন। |

প্রজেক্ট সেটিংস ডিরেক্টরিতে সম্পূর্ণরূপে কাস্টম স্যান্ডবক্সের জন্য `.m31a/sandbox.Dockerfile` এবং/অথবা `.m31a/sandbox.bashrc` তৈরি করুন।

## Windows-native স্যান্ডবক্সিং

Windows-এ কমান্ডগুলো native `M31aSandbox.exe` helper-এর মাধ্যমে চালাতে `M31A_SANDBOX=windows-native` সেট করুন। Packaged npm ও SEA build-গুলোতে prebuilt helper sandbox module-এর পাশে শিপ করা হয়; source build-গুলো উপলব্ধ C# compiler (`csc.exe`) দিয়ে bundled C# source থেকে এটি compile করে। Helper পাওয়া না গেলে ও compile করা না গেলে M31A fail-closed হয়ে কমান্ডটি unsandboxed চালাতে অস্বীকার করে, sandboxing নীরবে বাদ দেওয়ার বদলে।

## প্রোক্সিড নেটওয়ার্কিং

`M31A_SANDBOX_PROXY_COMMAND`-কে একটি কমান্ডে সেট করুন যা `:::8877`-এ শোনা একটি প্রোক্সি শুরু করে। M31A প্রোক্সিকে স্যান্ডবক্সের সাথে শুরু ও বন্ধ করে। এটি কনটেইনার স্যান্ডবক্স এবং `*-proxied` Seatbelt প্রোফাইলসহ কাজ করে।

## টুল-লেভেল স্যান্ডবক্সিং

`security.toolSandboxing` পুরো CLI প্রসেসের বদলে পৃথক টুলসকে আইসোলেট করে। `tools.sandbox`, `tools.sandboxAllowedPaths`, এবং `tools.sandboxNetworkAccess` লিগ্যাসি প্রসেস-লেভেল মেকানিজম কনফিগার করে। `security.enableConseca` একটি এক্সপেরিমেন্টাল কনটেক্স্ট-অবেয়ার সিকিউরিটি চেকার সক্ষম করে।

## সুপারিশ

- অবিশ্বস্ত রিপোজিটরিতে `default` আপ্রুবাল মোড রাখুন।
- অপরিচিত কোড থেকে শেল কমান্ড চালালে কনটেইনার স্যান্ডবক্সিং পছন্দ করুন।
- রিড-ওনলি অ্যানালাইসিসের জন্য `plan` মোড ব্যবহার করুন।
- কখনো API কী `.m31a/settings.json` ফাইলসে রাখবেন না যেগুলো আপনি কমিট করেন।

## পরবর্তী ধাপ

[আপ্রুবাল মোড](/bn/guides/approval-modes) এবং [এনভায়রনমেন্ট ভেরিয়েবল](/bn/reference/environment-variables) দেখুন।