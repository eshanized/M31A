---
title: ইনস্টলেশন
description: M31A-কে npm, GitHub Releases, স্ট্যান্ডআলোন বাইনারি, বা সোর্স থেকে ইনস্টল করুন।
---

- **নেটিভ OS ইনস্টলার ও SEA বাইনারি**: পূর্বে Node.js ইনস্টল করা থাকার প্রয়োজন নেই। লিনাক্সে `glibc >= 2.28` প্রয়োজন (Debian 11+, Ubuntu 20.04+, RHEL/Rocky 9+, Arch Linux; Alpine/musl সমর্থিত নয়)।
- **npm / `npx` / সোর্স ইনস্টল**: **Node.js `>=20.0.0`** প্রয়োজন। `node --version` দিয়ে আপনার ভার্সন চেক করুন; রিপোজিটরি `.nvmrc`-তে Node `20` পিন করে।

## ইনস্টল ছাড়াই চালান

```bash
npx m31a
```

এটি npm ক্যাশে লেটেস্ট পাবলিশড প্যাকেজ ডাউনলোড করে এবং ইন্টারঅ্যাক্টিভ টার্মিনাল UI লঞ্চ করে। আপনি যদি অটোমেশনে ওয়ান-টাইম ইনস্টল প্রম্পট এড়াতে চান তবে `npx` ইনভোকেশনে `--yes` যোগ করুন।

## গ্লোবালি ইনস্টল করুন

```bash
npm install -g m31a
m31a --version
```

`m31a` এক্সিকিউটেবল বান্ডেলড এন্ট্রি পয়েন্ট `bundle/m31a.js` দ্বারা প্রদান করা হয়। পাবলিশড npm প্যাকেজে শুধু `bundle/`, `README.md`, এবং `LICENSE` থাকে।

## নেটিভ ইনস্টলার ও GitHub Releases

[GitHub Releases](https://github.com/eshanized/M31A/releases) OS-নেটিভ ইনস্টলার, ক্রস-প্ল্যাটফর্ম SEA আর্কাইভ এবং `SHA256SUMS.txt` পাবলিশ করে (আগে থেকে Node.js প্রয়োজন নেই):

| প্ল্যাটফর্ম | নেটিভ ইনস্টলার | আর্কাইভ |
| --- | --- | --- |
| Windows x64 | `m31a-vX.Y.Z-win32-x64.msi`, পোর্টেবল `.exe` (ভেরিফায়েড হলে) | `m31a-vX.Y.Z-win32-x64.zip` |
| macOS Apple Silicon | `m31a-vX.Y.Z-darwin-arm64.pkg`, `m31a-vX.Y.Z-darwin-arm64.dmg` | `m31a-vX.Y.Z-darwin-arm64.tar.gz` |
| macOS Intel x64 | `m31a-vX.Y.Z-darwin-x64.pkg`, `m31a-vX.Y.Z-darwin-x64.dmg` | `m31a-vX.Y.Z-darwin-x64.tar.gz` |
| Linux x86_64 | `m31a_<ver>_amd64.deb`, `m31a-<ver>.x86_64.rpm`, `m31a-<ver>-x86_64.pkg.tar.zst` | `m31a-vX.Y.Z-linux-x64.tar.gz` |
| Linux ARM64 | `m31a_<ver>_arm64.deb`, `m31a-<ver>.aarch64.rpm` | `m31a-vX.Y.Z-linux-arm64.tar.gz` |

চেকসম যাচাই করে আপনার OS-এর স্ট্যান্ডার্ড প্যাকেজ ম্যানেজার দিয়ে ইনস্টল করুন:

```bash
# চেকসম যাচাই (Linux)
sha256sum -c SHA256SUMS.txt --ignore-missing

# Debian / Ubuntu
sudo apt install ./m31a_0.2.3_amd64.deb

# Fedora / RHEL / Rocky
sudo dnf install ./m31a-0.2.3.x86_64.rpm

# Arch Linux
sudo pacman -U ./m31a-0.2.3-x86_64.pkg.tar.zst
```

```powershell
# Windows (.msi ইনস্টল ও আনইনস্টল)
msiexec /i m31a-v0.2.3-win32-x64.msi /qn
```

## সোর্স থেকে বিল্ড করুন

যখন আপনি M31A মডিফাই করতে চান বা লেটেস্ট `master` কোড চালাতে চান তবে এই পথটি ব্যবহার করুন।

```bash
git clone https://github.com/eshanized/M31A.git
cd M31A
npm install
npm run build
npm start
```

`npm run build` প্রতিটি ওয়ার্কস্পেস কম্পাইল করে। `npm start` ডেভেলপমেন্ট মোডে `scripts/start.js` চলে। npm প্যাকেজ দ্বারা ব্যবহৃত বান্ডেলড CLI এন্ট্রি পয়েন্ট তৈরি করতে, `npm run bundle` চালান।

### ঐচ্ছিক স্যান্ডবক্স ইমেজ

আপনি যদি কনটেইনার-ভিত্তিক স্যান্ডবক্সিং ব্যবহার করার পরিকল্পনা করেন, তবে স্যান্ডবক্স ইমেজটিও বিল্ড করুন:

```bash
npm run build:all
```

ইমেজ ট্যাগ `ghcr.io/eshanized/m31a-sandbox:0.2.3`। ডিফল্ট বিল্ড (`npm run build`) এটিকে রি-বিল্ড করে না।

## ইনস্টলেশন ভেরিফাই করুন

```bash
m31a --version
m31a --help
m31a --list-models
```

`--list-models`-এর জন্য বৈধ প্রমাণীকরণ প্রয়োজন; [প্রমাণীকরণ](./authentication.md) দেখুন।

## শেল কম্পলেশন এবং এলিয়াস

CLI yargs দিয়ে তৈরি এবং এর স্ট্যান্ডার্ড অপশন পার্সিং সমর্থন করে। সোর্স থেকে চালানোর সময় একটি সাধারণ সুবিধাজনক এলিয়াস:

```bash
alias m31a="node /path/to/M31A/packages/cli"
```

## ইনস্টলেশন সমস্যা সমাধান

- **`node: bad option` বা সিনট্যাক্স এরর** — Node.js 20 বা নতুনতমে আপগ্রেড করুন।
- **গ্লোবাল ইনস্টলের সময় পারমিশন এরর** — `sudo`-র বদলে [nvm](https://github.com/nvm-sh/nvm) এর মতো Node ভার্সন ম্যানেজার ব্যবহার করুন।
- **মিসিং অপশনাল নেটিভ মডিউল** — `node-pty` এবং `@github/keytar` অপশনাল ডিপেন্ডেন্সি। তারা অনুপলব্ধ হলে M31A নন-PTY শেল এক্সিকিউশন এবং ফাইল স্টোরেজে ফলব্যাক করে।
- **প্রথম রানে ওয়ার্কস্পেস ট্রাস্ট ওয়ার্নিং** — প্রত্যাশিত আচরণ। [স্যান্ডবক্সিং](../guides/sandboxing.md) দেখুন।

## পরবর্তী ধাপ

[প্রমাণীকরণ](./authentication.md) সাথে ادامه করুন, তারপর [কুইকস্টার্ট](./quickstart.md)।