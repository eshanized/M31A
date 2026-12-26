---
title: CI-তে M31A চালান
description: একটি হেডলেস প্রম্পট, JSON আউটপুট, সিক্রেট হ্যান্ডলিং, এবং স্পষ্ট ফলাফল চেকের সাথে একটি CI কোড-রিভিউ জব তৈরি করুন।
---

হেডলেস মোড TUI ছাড়া একটি প্রম্পট চালায় এবং স্ক্রিপ্টের জন্য ডিজাইন করা হয়েছে। এই টিউটোরিয়াল একটি CI জব বানায় যা পুল রিকোয়েস্ট ডিফ রিভিউ করে এবং একটি JSON ফলাফল এমিট করে। মেকানিক্স [হেডলেস মোড](/bn/guides/headless-mode)-এ ডকুমেন্টেড।

## পূর্বশর্ত

- Node.js ২০ বা নতুনতমসহ একটি GitHub Actions রিপোজিটরি।
- একটি রিপোজিটরি সিক্রেট হিসেবে সংরক্ষিত NVIDIA NIM API কী (উদাহরণস্বরূপ `NVIDIA_API_KEY`)।
- M31A একটি ডিপেন্ডেন্সি হিসেবে বা বান্ডেলড এন্ট্রি পয়েন্টের মাধ্যমে উপলব্ধ।

## ১. কমান্ডটি লোকালি ট্রাই করুন

```bash
export NVIDIA_API_KEY="nvapi-..."
m31a -p "Review the uncommitted diff for correctness and security issues." \
  --output-format json > review.json
```

`-p/--prompt` নন-ইন্টারঅ্যাক্টিভলি চলে। প্রম্পট stdin-এ পাইপ করা যেকোনো কিছুর সাথে অ্যেন্ড করা হয়, তাই আপনি এটি স্পষ্টভাবে একটি ডিফ খिलाয়তে পারেন:

```bash
git diff | m31a -p "Review this diff and list findings by severity." -o json > review.json
```

`-p` একটি পজিশনাল প্রম্পট বা `-i`-এর সাথে কাম্বাইন করা যাবে না।

`packages/core/src/output/json-formatter.ts` দ্বারা লেখা JSON অবজেক্ট:

```json
{
  "session_id": "...",
  "response": "...",
  "stats": {},
  "warnings": []
}
```

রান ফেল হলে একটি `error` ফিল্ড যোগ করা হয়। ডায়াগনস্টিক মেসেজ JSON মোডে stderr-এ যায় যাতে stdout পার্সেবল থাকে।

## ২. ফলাফল ইনস্পেক্ট করুন

```bash
node -e "
const fs=require('node:fs');
const r=JSON.parse(fs.readFileSync('review.json','utf8'));
if (r.error) { console.error(r.error); process.exit(1); }
console.log(r.response);
"
```

এটি CI-তে পুনরাবৃত্তি করার প্যাটার্ন: প্রথমে পার্স করুন, `error` চেক করুন, তারপর `response` üzerine কাজ করুন। ডাউনস্ট্রিম লজিকের জন্য হিউম্যান-রিডেবল টেক্সটের ওপর নির্ভর করবেন না।

ইভেন্ট-বাই-ইভেন্ট স্ট্রিমিং আউটপুটের জন্য, `--output-format stream-json` ব্যবহার করুন। প্রতিটি লাইন একটি JSON ইভেন্ট, `status` সহ `success` বা `error` যেন একটি চূড়ান্ত ফলাফল ইভেন্টসহ।

## ৩. রানকে ডিটারমিনিস্টিক बनান

প্ল্যান মোড ব্যবহার করুন যাতে কোনো টুল কল চেকআউট মডিফাই করতে না পারে:

```bash
git diff | M31A_TRUST_WORKSPACE=true m31a \
  --approval-mode plan \
  -p "Review this diff. Return a JSON array of findings with severity, file, line, and message." \
  --output-format json > review.json
```

এই সেটিংস কেন:

- `plan` পলিসি ইঞ্জিনের মাধ্যমে রাইট এবং মিউটেটিং শেল কমান্ড ডিনি করে।
- যে কোনো টুল কল যেটি অন্যথায় কনফার্মেশনের প্রয়োজন হতো, নন-ইন্টারঅ্যাক্টিভ রানে প্রম্পট করার বদলে **ডিনি** হয়।
- `M31A_TRUST_WORKSPACE=true` CI-তে ইন্টারঅ্যাক্টিভ ট্রাস্ট প্রম্পট থেকে বাঁচায়।

মডেল প্রম্পটকে আউটপুট ফরম্যাটের বিষয়ে কঠোর রাখুন, তারপর আপনার স্ক্রিপ্টে এটি ভেরিফাই করুন। আপনি যদি এজেন্টকে একটি ফাইল লিখতে চান, এটি একটি আলাদা স্টেপে স্পষ্ট প্রম্পট এবং একটি রাইটেবল ডিরেক্টরিতে করুন।

## ৪. GitHub Actions ওয়ার্কফ্লো

`.github/workflows/m31a-review.yml` তৈরি করুন:

```yaml
name: M31A review

on:
  pull_request:

permissions:
  contents: read

jobs:
  review:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0

      - uses: actions/setup-node@v4
        with:
          node-version: 20

      - name: Install M31A
        run: npm install -g m31a

      - name: Review diff
        env:
          NVIDIA_API_KEY: ${{ secrets.NVIDIA_API_KEY }}
          M31A_TRUST_WORKSPACE: 'true'
        run: |
          git diff "origin/${{ github.base_ref }}...HEAD" \
            | m31a --approval-mode plan \
                -p "Review this diff. Return a JSON array of findings with severity, file, line, and message." \
                --output-format json > review.json

      - name: Check result
        run: |
          node -e "
          const fs=require('node:fs');
          const r=JSON.parse(fs.readFileSync('review.json','utf8'));
          if (r.error) { console.error(r.error); process.exit(1); }
          console.log(r.response);
          "

      - name: Upload review artifact
        if: always()
        uses: actions/upload-artifact@v4
        with:
          name: m31a-review
          path: review.json
```

আপনি যদি গ্লোবালি ইনস্টল না করতে চান, [হেডলেস মোড](/bn/guides/headless-mode)-এ দেখানোরূপ M31A-র চেকআউট থেকে `node bundle/m31a.js` চালান।

## ৫. সিক্রেট এবং রিড্যাকশন

- কী GitHub Secrets-এ সংরক্ষণ করুন, কখনো কমিটেড সেটিংস ফাইলে না।
- কী `M31A.md`-এ রাখবেন না।
- যদি টুল আউটপুটে এনভায়রনমেন্ট মান থাকতে পারে তবে `security.environmentVariableRedaction.enabled` এনাবল করুন।
- সংবেদনশীল ভেরিয়েবল প্রজেক্ট কনটেক্স্ট থেকে বাদ রাখতে `advanced.excludedEnvVars` ব্যবহার করুন; ডিফল্ট এক্সক্লুশন `DEBUG` এবং `DEBUG_MODE`।
- `--raw-output` এড়াতে হয়; এটি ANSI স্যানিটাইজেশন ডিজেবল করে। আপনি যদি এটাকে ব্যবহার করতে বাধ্য হন, `--accept-raw-output-risk` ওয়ার্নিং দমন করে কিন্তু রিস্ক নয়।

## ৬. এক্সিট হ্যান্ডলিং

M31A ফ্যাটাল এররেও নন-জিরো প্রসেস এক্সিট কোড সেট করে, এবং JSON মোডে একটি `error` ফিল্ড লিখে। CI **দুই**-র সিগন্যাল চেক করা উচিত:

```bash
set -o pipefail
if ! m31a -p "..." -o json > review.json; then
  echo "M31A exited non-zero" >&2
fi
node -e "const r=require('./review.json'); if (r.error) process.exit(1)"
```

`json` এবং `stream-json` মোডে, নির্দিষ্ট CLI এক্সিট কোড ছাড়া API এরর `1` দিয়ে এক্সিট করে। প্রোভাইডারের এরর কোড বা HTTP স্ট্যাটাস জানতে `json` মোডে `error.code` দেখুন।

ক্যান্সেলেশন এক্সিট আলাদা কোড ব্যবহার করে: `SIGINT`-র জন্য `130`, `SIGTERM`-র জন্য `143`, এবং `SIGHUP`-র জন্য `129`। একটি জব যা টাইম আউট হয় সেটি ইহাদের রিভিউ ফলাফলের বদলে ব্যর্থতা হিসেবে মনে করা উচিত।

## ৭. খরচ এবং বিশ্বস্ততা

`general.maxAttempts` ডিফল্ট ১০ এবং মেন-মডেল অ্যাটেমপ্টকে ১০-এ ক্যাপ করে। `model.compressionThreshold` ডিফল্ট `0.5`; খুব বড় ডিফের জন্য, ফুল প্যাচের বদলে একটি সারমারাইজড ডিফ পাইপ করুন। আপনার রানারের সটিক স্টেপ টাইমআউট থাকলে `model.requestTimeoutMs` সেট করুন।

যখন আপনি CI লগে প্রগ্রেস চান `stream-json` ব্যবহার করুন; যখন একটি সিঙ্গল আর্টিফ্যাক্ট চান `json` ব্যবহার করুন। উভয়ই [CLI রেফারেন্স](/bn/reference/cli)-এ বর্ণনা করা আছে।

## সমস্যা সমাধান

| লক্ষণ | সমাধান |
| --- | --- |
| খালি stdout | চেক করুন stderr-এ ডায়াগনস্টিক আছে এবং কী উপস্থিত। |
| JSON পার্স ফেইল | স্টেপ থেকে অন্যান্য stdout রাইট সরান; ডায়াগনস্টিক্স stderr-এ যায়। |
| কনফার্মেশন এরর | আপনি হেডলেস মোডে নন, বা একটি টুল আপ্রুবাল চেয়েছিল। |
| ট্রাস্ট প্রম্পট | `M31A_TRUST_WORKSPACE=true` বা `--skip-trust` সেট করুন। |
| টুল ডিনি | নন-ইন্টারঅ্যাক্টিভ মোডে অপেক্ষিত; প্রম্পট সংকীর্ণ করুন বা প্ল্যান মোড ব্যবহার করুন। |

## পরবর্তী ধাপ

- সব আউটপুট ফরম্যাটের জন্য [হেডলেস মোড](/bn/guides/headless-mode) পড়ুন।
- ইন্টারঅ্যাক্টিভ ভার্সনের জন্য [ডিফ রিভিউ করুন](/bn/tutorials/code-review) পড়ুন।
- CI রান কোন রেকর্ড ছেড়ে যায় সেটি জানতে [সেশন স্টোরেজ](/bn/concepts/session-storage) পড়ুন।