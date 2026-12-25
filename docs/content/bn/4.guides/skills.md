---
title: এজেন্ট স্কিল
description: পুনরাবৃত্তি করারযোগ্য ইনস্ট্রাকশন এবং ওয়ার্কফ্লোকে আবিষ্কারযোগ্য এজেন্ট স্কিল হিসেবে প্যাকেজ করুন।
---

এজেন্ট স্কিলগুলো হলো `SKILL.md` ফাইলসহ ডিরেক্টরি যাতে YAML ফ্রন্ট ম্যাটার থাকে। M31A সেগুলো আবিষ্কার করে, তাদের নাম ও বিবরণ মডেলকে প্রদর্শন করে, এবং `activate_skill` টুল দিয়ে ডিমান্ড অনুযায়ী পুরো ইনস্ট্রাকশন লোড করে।

## স্কিল ফাইল ফরম্যাট

```markdown
---
name: code-review
description: Review a diff for correctness, security, and style, then summarize findings.
---

# Code review

১. রিড-ওনলি টুলস দিয়ে ডিফ ইনস্পেক্ট করুন।
২. এরর হ্যান্ডলিং এবং বাউন্ডরি কন্ডিশন চেক করুন।
৩. গবীরতা অনুযায়ী ফাইন্ডিংস রিপোর্ট করুন।
```

`skillLoader.ts` ফ্রন্ট ম্যাটার থেকে `name` এবং `description` পার্স করে। `skillManager.ts` ডিসকভারি, এনাবলমেন্ট, এবং অ্যাডমিনিস্ট্রেটিভ গেটিং হ্যান্ডেল করে।

## ডিসকভারি প্রেসিডেন্স

স্কিল দুটি সোর্স থেকে আবিষ্কৃত হয়, ক্রমে:

১. **ইউজার** — আপনার প্রতি-ইউজার M31A ডিরেক্টরিতে স্কিল,
২. **ওয়ার্কস্পেস** — বর্তমান প্রজেক্টে স্কিল।

পরবর্তী স্কোপ আগেরদের নাম দিয়ে ওভাররাইড করতে পারে।

## CLI ম্যানেজমেন্ট

```bash
m31a skills list [--all]
m31a skills enable <name>
m31a skills disable <name> [--scope]
m31a skills install <source> [--scope] [--path]
m31a skills link <path>
m31a skills uninstall <name> [--scope]
```

TUI-তে, `/skills list|activity|link|disable|enable|reload` ব্যবহার করুন। কমান্ডটি স্কিলস ফিচার সেটিং দ্বারা গেটেড। `/skills activity` এই সেশনের স্কিল প্রাপ্যতা ও অ্যাক্টিভেশন ইতিহাস দেখায়, যা কনফিগারেবল `skill-activity` সাইডবার সেকশনেও পাওয়া যায়।

## সেটিংস

```json
{
  "skills": {"enabled": true, "disabled": []},
  "admin": {"skills": {}}
}
```

`skills.enabled` ডিফল্ট `true`। `skills.disabled` সেই স্কিল নামগুলোর তালিকা যেগুলো লোড হওয়া উচিত নয়। অ্যাডমিন সেটিংস সীমাবদ্ধ করতে পারে যে কোন স্কিলস অনুমত।

## বিল্ট-ইন স্কিলস

কোর প্যাকেজ `packages/core/src/skills/builtin/`-এর অধীনে ২০টি বিল্ট-ইন স্কিল শিপ করে, যার মধ্যে `skill-creator`, ওয়েব-ডেভেলপমেন্ট প্যাক (`frontend-design`, `frontend-foundations`, `nextjs`, `react-patterns`, `vue-nuxt`, `svelte-sveltekit`, `angular`, `astro-vite`, `styling-systems`, `web-accessibility`, `web-performance`, `browser-testing`) এবং ব্যাকএন্ড/API (`backend-api`), Python (`python-development`), ডেটাবেজ (`database-design`), DevOps (`devops-delivery`), মোবাইল (`mobile-development`), ডকুমেন্টেশন (`documentation-writing`) ও টেস্টিং (`testing-quality`) প্যাক রয়েছে। উদাহরণ স্কিলগুলোও `bundle/examples/skills/`-এর অধীনে বান্ডেলড।

`m31a skills list` এবং `/skills list` ডিফল্টভাবে বিল্ট-ইন স্কিলগুলো আলাদা গ্রুপে দেখায়। ডিটেক্টেড প্রজেক্ট প্রোফাইলের সাথে মেলা ট্যাগড স্কিলগুলো `[Matches project]` হিসেবে চিহ্নিত থাকে। `ProjectProfileService` (`packages/core/src/project-profile/`) ম্যানিফেস্ট ও লকফাইল থেকে সীমিত, রিড-ওনলি স্ট্যাক ডিটেকশন করে (কোড না চালিয়ে, সিমলিংক অনুসরণ না করে বা `.env*` না পড়ে) এবং বর্তমান টাস্কের সাথে মিলিয়ে কোন ট্যাগড স্কিল মডেলকে বিজ্ঞাপন করা হবে তা নির্ধারণ করে। ফ্রন্ট ম্যাটারে ঐচ্ছিক `applicability` ট্যাগ লিস্ট দিয়ে স্কিল এই ম্যাচিংয়ে যুক্ত হতে পারে; আনট্যাগড স্কিল সবসময় বিজ্ঞাপিত হয়।

## সেরা অনুশীলন

- `description` কে সুনির্দিষ্ট রাখুন — এটি সেটি যা মডেল ব্যবহার করে সিদ্ধান্ত নেয় কবে স্কিল এক্টিভেট করতে হবে।
- পুরো প্রসিডিউর মার্কডাউন বডিতে রাখুন, ফ্রন্ট ম্যাটারে না।
- স্কিল কনটেক্স্টকে ট্রাস্টেড প্রজেক্ট কোড হিসেবে বিবেচনা করুন; এনাবল করার আগে রিভিউ করুন।

## পরবর্তী ধাপ

