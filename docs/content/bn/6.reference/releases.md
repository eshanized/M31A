---
title: রিলিজ
description: পাবলিশড M31A ভার্সন এবং অফিশিয়াল রিলিজ নোটস ও আর্টিফ্যাক্টের লিংক।
---

M31A [GitHub Releases](https://github.com/eshanized/M31A/releases) এর মাধ্যমে রিলিজ হয়। প্রতিটি রিলিজ সোর্স আর্কাইভ, বান্ডেল আর্কাইভ, OS-নেটিভ ইনস্টলার (`.pkg`, `.dmg`, `.deb`, `.rpm`, `.pkg.tar.zst`), ক্রস-প্ল্যাটফর্ম স্ট্যান্ডআলোন SEA বাইনারি (পোর্টেবল Windows `.exe` সহ), এবং একটি `SHA256SUMS.txt` ফাইল পাবলিশ করে।

## সাম্প্রতিক ভার্সন

| ভার্সন | পাবলিশড | রিলিজ নোটস |
| --- | --- | --- |
| `v2.8.0` | ২০২৭-০১-০২ | [Changelog](https://github.com/eshanized/M31A/blob/master/CHANGELOG.md) |
| `v2.7.1` | ২০২৬-১২-২৯ | [নোটস](https://github.com/eshanized/M31A/releases/tag/v2.7.1) |
| `v2.7.0` | ২০২৬-১২-২৬ | [নোটস](https://github.com/eshanized/M31A/releases/tag/v2.7.0) |
| `v2.6.4` | ২০২৬-১২-২৪ | [নোটস](https://github.com/eshanized/M31A/releases/tag/v2.6.4) |
| `v2.6.3` | ২০২৬-১২-২২ | [নোটস](https://github.com/eshanized/M31A/releases/tag/v2.6.3) |
| `v2.6.2` | ২০২৬-১২-২২ | [নোটস](https://github.com/eshanized/M31A/releases/tag/v2.6.2) |
| `v2.6.1` | ২০২৬-১২-২১ | [নোটস](https://github.com/eshanized/M31A/releases/tag/v2.6.1) |
| `v2.6.0` | ২০২৬-১২-১৯ | [নোটস](https://github.com/eshanized/M31A/releases/tag/v2.6.0) |
| `v2.5.1` | ২০২৬-১২-১৪ | [নোটস](https://github.com/eshanized/M31A/releases/tag/v2.5.1) |
| `v0.2.5` | ২০২৬-১২-১১ | [নোটস](https://github.com/eshanized/M31A/releases/tag/v0.2.5) |
| `v0.2.4` | ২০২৬-১২-০৭ | [নোটস](https://github.com/eshanized/M31A/releases/tag/v0.2.4) |
| `v0.2.3` | ২০২৬-১২-০৫ | [নোটস](https://github.com/eshanized/M31A/releases/tag/v0.2.3) |
| `v0.2.2` | ২০২৬-১২-০৩ | [নোটস](https://github.com/eshanized/M31A/releases/tag/v0.2.2) |
| `v0.2.1` | ২০২৬-১২-০২ | [নোটস](https://github.com/eshanized/M31A/releases/tag/v0.2.1) |
| `v0.2.0` | ২০২৬-১১-৩০ | [নোটস](https://github.com/eshanized/M31A/releases/tag/v0.2.0) |
| `v0.1.15` | ২০২৬-১১-১৪ | [নোটস](https://github.com/eshanized/M31A/releases/tag/v0.1.15) |
| `v0.1.14` | ২০২৬-১১-০৭ | [নোটস](https://github.com/eshanized/M31A/releases/tag/v0.1.14) |
| `v0.1.13` | ২০২৬-১১-০১ | [নোটস](https://github.com/eshanized/M31A/releases/tag/v0.1.13) |
| `v0.1.12` | ২০২৬-১০-২৩ | [নোটস](https://github.com/eshanized/M31A/releases/tag/v0.1.12) |
| `v0.1.11` | ২০২৬-১০-২১ | [নোটস](https://github.com/eshanized/M31A/releases/tag/v0.1.11) |
| `v0.1.10` | ২০২৬-১০-১৯ | [নোটস](https://github.com/eshanized/M31A/releases/tag/v0.1.10) |
| `v0.1.9` | ২০২৬-১০-১৫ | [নোটস](https://github.com/eshanized/M31A/releases/tag/v0.1.9) |
| `v0.1.8` | ২০২৬-১০-১৩ | [নোটস](https://github.com/eshanized/M31A/releases/tag/v0.1.8) |
| `v0.1.7` | ২০২৬-১০-১১ | [নোটস](https://github.com/eshanized/M31A/releases/tag/v0.1.7) |

এখানে ডকুমেন্টেড npm প্যাকেজ ভার্সন `2.8.0`। কোনো নির্দিষ্ট ট্যাগের ডিফিনিটিভ চেঞ্জ লিস্টের জন্য সবসময় অফিশিয়াল রিলিজ নোটস দেখুন।

## আর্টিফ্যাক্ট টাইপ

- **npm প্যাকেজ** — `m31a`, `npm install -g m31a` বা `npx m31a` দিয়ে ইনস্টল।
- **নেটিভ OS ইনস্টলার ও বাইনারি** — পোর্টেবল `.exe` (Windows x64), `.pkg` ও `.dmg` (macOS Intel/Apple Silicon), `.deb` ও `.rpm` (Linux x86_64/ARM64), এবং Arch `.pkg.tar.zst` (আগে থেকে Node.js প্রয়োজন নেই)।
- **সোর্স টারবল** — রিপোজিটরি ট্যাগ থেকে জেনারেটেড।
- **বান্ডেল আর্কাইভ** — esbuild-বান্ডেলড CLI প্লাস অ্যাসেট।
- **SEA বাইনারি** — Linux (x64/arm64), macOS (arm64/x64), এবং Windows (x64)-এর জন্য সিঙ্গল-এক্সিকিউটেবল অ্যাপ্লিকেশন।
- **স্যান্ডবক্স ইমেজ** — `ghcr.io/eshanized/m31a-sandbox:2.8.0`।

## ডাউনলোড ভেরিফাই করা

```bash
sha256sum -c SHA256SUMS.txt --ignore-missing
sudo apt install ./m31a_2.8.0_amd64.deb
m31a --version
```

## আপগ্রেড চেকলিস্ট

১. ব্রেকিং চেঞ্জের জন্য লিংকড রিলিজ নোটস পড়ুন।
২. আপগ্রেডের পর `m31a --version` চেক করুন।
৩. যদি মডেল রাউটিং পরিবর্তিত হয় তবে `m31a --list-models` পুনরায় চালান।
৪. স্যান্ডবক্স ট্যাগ পরিবর্তন হলে `npm run build:all` দিয়ে কাস্টম স্যান্ডবক্স ইমেজ রি-বিল্ড করুন।

## পরবর্তী ধাপ

ইনস্টল মেথডের জন্য [ইনস্টলেশন](/bn/getting-started/installation) এবং বিল্ড ও রিলিজ পাইপলাইনের জন্য [আর্কিটেকচার](/bn/reference/architecture) দেখুন।