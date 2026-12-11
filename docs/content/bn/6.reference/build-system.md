---
title: বিল্ড সিস্টেম
description: M31A কীভাবে ওয়ার্কস্পেস কম্পাইল করে, CLI বান্ডল করে, স্যান্ডবক্স ইমেজ তৈরি করে, এবং রিলিজ আর্টিফ্যাক্ট উৎপন্ন করে।
---

M31A সাদা Node স্ক্রিপ্ট, TypeScript প্রজেক্ট রেফারেন্স, এবং esbuild দিয়ে বিল্ড হয়। কোনো আলাদা মনোরিপো বিল্ড টুল নেই: `npm run build` `scripts/build.js` চালায়, যা প্রতিটি npm ওয়ার্কস্পেস কম্পাইল করে।

## বিল্ড কমান্ড

| কমান্ড | প্রভাব |
| --- | --- |
| `npm run build` | `scripts/build.js` দিয়ে সব ওয়ার্কস্পেস কম্পাইল করুন। |
| `npm run build:packages` | প্রতিটি ওয়ার্কস্পেসের বিল্ড স্ক্রিপ্ট চালান। |
| `npm run bundle` | কমিট ইনফো জেনারেট করুন, ব্রাউজার MCP অ্যাসেট বানান, `esbuild.config.js` চালান, বান্ডেল অ্যাসেট কপি করুন। |
| `npm run build:all` | `npm run build` প্লাস স্যান্ডবক্স ইমেজ। |
| `npm run build:sandbox` | `scripts/build_sandbox.js` দিয়ে কনটেইনার স্যান্ডবক্স বানান। |
| `npm run build:binary` | `scripts/build_binary.js` দিয়ে SEA বাইনারি উৎপন্ন করুন। |
| `npm run generate` | বিল্ড দ্বারা ব্যবহৃত Git কমিট ইনফো জেনারেট করুন। |
| `npm run clean` | `scripts/clean.js` দিয়ে জেনারেটেড আর্টিফ্যাক্ট সরান। |
| `npm run preflight` | ক্লিন, ইনস্টল, ফরম্যাট, বিল্ড, লিন্ট, টাইপচেক, এবং টেস্ট। |

## TypeScript কনফিগারেশন

রুট `tsconfig.json` স্ট্রিক্ট, `NodeNext` মডিউল রেজোলিউশন ব্যবহার করে, মডার্ন ECMAScript টার্গেট করে, এবং `react-jsx` ট্রান্সফর্মসহ কম্পোজিট প্রজেক্ট রেফারেন্স এনাবল করে। প্রতিটি ওয়ার্কস্পেসের নিজস্ব `tsconfig.json` থাকে; ইম্পোর্ট প্যাকেজ বাউন্ডরির মধ্যে থাকতে হবে (ESLint দ্বারা এনফোর্সড)।

## বান্ডলিং

`esbuild.config.js` `packages/cli/index.ts`-কে `bundle/m31a.js`-এ বান্ডল করে, npm প্যাকেজের `bin` টার্গেট, `splitting: true` এবং ESM আউটপুটসহ। এটি `bundle/worker/worker-entry.js`-এ Ink ওয়ার্কার এন্ট্রি পয়েন্টও বান্ডল করে এবং WASM লোডার এম্বেড করে। `@lydell/node-pty` এবং `@github/keytar` যেন নেটিভ মডিউল এক্সটার্নাল।

`scripts/copy_bundle_assets.js` Seatbelt `.sb` প্রোফাইল, কোর পলিসি TOML কে `bundle/policies/`-এ, বান্ডেলড ব্রাউজার MCP অ্যাসেট, বিল্ট-ইন স্কিলকে `bundle/builtin/`-এ, এক্সটেনশন উদাহরণকে `bundle/examples/`-এ, এবং যেকোনো রুট `docs/` ডিরেক্টরি কপি করে। `scripts/build_package.js` রুট ডকসকে `packages/core/dist/docs/`-এও কপি করে যখন বিদ্যমান থাকে।

`npm run bundle` প্রথমে `npm run generate` চলে, `@m31a/genai`, `@m31a/core`, এবং `@m31a/devtools` বান্ডল করে, এবং esbuild ইনভোক করার আগে কোরের জন্য ব্রাউজার MCP অ্যাসেট বানাডে।

## স্যান্ডবক্স ইমেজ

`npm run build:sandbox` রুট `Dockerfile`-থেকে `ghcr.io/eshanized/m31a-sandbox:0.2.5` বান্দে। কনটেইনার স্যান্ডবক্স ওয়ার্কফ্লো [স্যান্ডবক্সিং](/bn/guides/sandboxing)-এ ডকুমেন্টেড।

## সিঙ্গল-এক্সিকিউটেবল অ্যাপ্লিকেশন

`npm run build:binary` `dist/` ক্লিন করে, CLI রি-বান্ডল করে, হোস্ট ripgrep বাইনারি কে `bundle/vendor/ripgrep/`-এ কপি করে, নেটিভ মডিউলকে `bundle/native_modules/`-এ স্টেজ ও সাইন করে, এবং প্রতিটি এম্বেডেড ফাইলের SHA-256 হ্যাশসহ `bundle/manifest.json` লেখে। তারপর এটি `dist/<platform>-<arch>/m31a` প্রোডিউস করে (Windows-এ `m31a.exe`)।

Node 25.5 এবং নতুনতমে এটি নেটিভ `node --build-sea` ব্যবহার করে; পুরনো ভার্সন স্ট্যান্ডার্ড SEA সেনটিনেলসহ `--experimental-sea-config` এবং `postject` ব্যবহার করে। macOS বাইনারি `APPLE_IDENTITY` দিয়ে কোডসাইন করা হয়, Windows বাইনারি `signtool` ব্যবহার করে, এবং Linux বাইনারি আনসাইনড থাকে। `SKIP_SIGNING=true` সাইনিং বাইপাস করে।

লঞ্চার `sea/sea-launch.cjs` অ্যাসেটকে প্রতি-ইউজার রানটাইম ডিরেক্টরিতে এক্সট্র্যাক্ট করে, প্রতিটি হ্যাশ ভেরিফাই করে, এবং `m31a.mjs` লঞ্চ করে।

রিলিজ ওয়ার্কফ্লো এইগুলির জন্য বাইনারি বান্ডে:

- `linux-x64`
- `linux-arm64`
- `darwin-arm64`
- `darwin-x64`
- `win32-x64`

`sea/sea-launch.cjs` লঞ্চার বুটস্ট্রাপ; `sea/sea-launch.test.js` এটি ভেরিফাই করে। প্রতিটি রিলিজের সাথে `SHA256SUMS` পাবলিশ হয়।

## জেনারেটেড ফাইল

| পথ | জেনারেটর |
| --- | --- |
| `packages/cli/src/generated/` | বিল্ড-টাইম কমিট ইনফো। |
| `packages/core/src/generated/` | বিল্ড-টাইম জেনারেটেড সোর্স। |
| `packages/devtools/src/_client-assets.ts` | এম্বেডেড ক্লায়েন্ট অ্যাসেট। |
| `schemas/settings.schema.json` | `npm run schema:settings`। |

জেনারেটেড পাথ git দ্বারা উপেক্ষা করা হয় এবং `npm run clean` দ্বারা সরানো হয়।

## কোয়ালিটি গেট

- `npm run lint:ci` রিপোজিটরি লিন্ট ড্রাইভার (`scripts/lint.js`) চালায়।
- `node scripts/lint.js --check-github-actions-pinning` ওয়ার্কফ্লো অ্যাকশনের জন্য ৪০-ক্যারেক্টার SHA এনফোর্স করে।
- `npm run typecheck` সব ওয়ার্কস্পেস এবং টেস্ট প্রজেক্ট চেক করে।
- `npm run test:ci` ওয়ার্কস্পেস টেস্ট, স্ক্রিপ্ট টেস্ট, এবং SEA লঞ্চ টেস্ট চালায়।

পুরো টেস্ট ম্যাট্রিক্সের জন্য [টেস্টিং](/bn/contributing/testing) দেখুন।

## পরবর্তী ধাপ

রানটাইম ভিউর জন্য [আর্কিটেকচার](/bn/reference/architecture) এবং পাবলিশড আর্টিফ্যাক্টের জন্য [রিলিজ](/bn/reference/releases) দেখুন।