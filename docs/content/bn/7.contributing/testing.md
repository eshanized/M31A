---
title: টেস্টিং
description: M31A-এর ইউনিট, ইন্টিগ্রেশন, ইভ্যালুয়েশন, পারফরম্যান্স, এবং মেমরি টেস্ট স্যুট।
---

M31A ওয়ার্কস্পেস প্যাকেজ জুড়ে Vitest ব্যবহার করে এবং কিছু স্পেশালাইজড স্যুটও থাকে।

## ইউনিট টেস্ট

```bash
npm run test                 # সব ওয়ার্কস্পেস টেস্ট + SEA লঞ্চ টেস্ট
npm run test:ci              # CI ভারিয়েন্ট, স্ক্রিপ্ট টেস্টও চালায়
npm run test:scripts         # scripts/tests-এ টেস্ট
npm run test:sea-launch      # SEA লঞ্চার স্মোক টেস্ট
```

একটি একক ওয়ার্কস্পেস টেস্ট ফাইল চালান:

```bash
npm test -w @m31a/core -- src/routing/modelRouterService.test.ts
```

`posttest` ডিফল্ট টেস্ট কমান্ডের পর `npm run build` চালায়।

## ইন্টিগ্রেশন টেস্ট

```bash
npm run test:e2e                          # স্যান্ডবক্স ডিজেবলড, ভার্বোজ
npm run test:integration:sandbox:none
npm run test:integration:sandbox:docker
npm run test:integration:sandbox:podman
npm run test:integration:all
npm run test:integration:flaky
```

ইন্টিগ্রেশন টেস্ট `tests/integration-tests/`-এ থাকে। Docker এবং Podman ভারিয়েন্টের সংশ্লিষ্ট রানটাইম প্রয়োজন এবং স্যান্ডবক্স ইমেজ প্রথমে বানাতে হয়। আপনার এনভায়রনমেন্ট যদি ইউজার-নেমস্পেস আইসোলেশন চায় তবে Linux-এ `bubblewrap` ইনস্টল করুন।

## ইভ্যালুয়েশন

```bash
npm run test:always_passing_evals
npm run test:all_evals
npm run eval:validate
npm run eval:inventory
npm run eval:report
npm run eval:coverage
```

ইভ্যালুয়েশন ডেফিনিশন `tests/evals/`-এ থাকে। লাইভ API টেস্টের জন্য `NVIDIA_API_KEY` ফোर्कসে রিপোজিটরি সিক্রেট হিসেবে কনফিগার করা থাকতে হবে।

## পারফরম্যান্স এবং মেমরি

```bash
npm run test:perf
npm run test:perf:update-baselines
npm run test:memory
npm run test:memory:update-baselines
```

এই স্যুটগুলো `tests/perf-tests/` এবং `tests/memory-tests/`-এ থাকে।

## ফ্লেকি টেস্ট টুলিং

```bash
npm run deflake
npm run deflake:test:integration:sandbox:none
npm run deflake:test:integration:sandbox:docker
```

## টাইপচেক এবং লিন্ট

```bash
npm run typecheck
npm run lint
npm run lint:all
node scripts/lint.js --actionlint --yamllint
node scripts/lint.js --check-github-actions-pinning
```

GitHub Actions অবশ্যই ৪০-ক্যারেক্টার কমিট SHA-এ পিন করা উচিত।

## কনভেনশন

- `beforeEach`-এ `vi.stubEnv('NAME', 'value')` দিয়ে এনভায়রনমেন্ট ভেরিয়েবল স্টাব করুন এবং `afterEach`-এ `vi.unstubAllEnvs()` দিয়ে রিস্টোর করুন।
- টেস্টগুলো তাদের ওয়ার্কস্পেস প্যাকেজের জন্য স্কোপড রাখুন।
- পুল রিকোয়েস্ট সাবমিট করার আগে `npm run preflight` চালান।

## পরবর্তী ধাপ

[ডেভেলপমেন্ট](/bn/contributing/development) এবং রুট `CONTRIBUTING.md` দেখুন।