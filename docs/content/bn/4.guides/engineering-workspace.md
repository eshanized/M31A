---
title: M31A Engineering Workspace ও স্বয়ংক্রিয় ইঞ্জিনিয়ারিং লাইফসাইকেল
description: .m31a/.space/-এ প্রজেক্ট-স্কোপড ইঞ্জিনিয়ারিং জ্ঞান, স্পেসিফিকেশন, ADR, সীমাবদ্ধ প্ল্যান রিভিউ, ক্যাননিক্যাল টাস্ক, ভ্যালিডেশন ফিঙ্গারপ্রিন্টিং এবং মানুষের অনুমোদন।
---

**M31A Engineering Workspace** `<project-root>/.m31a/.space/`-এর ভেতরে স্থায়ী,
প্রজেক্ট-স্কোপড প্রোডাক্ট ও টেকনিক্যাল বোঝাপড়া প্রদান করে, যা M31A-এর প্রজেক্ট
রানটাইম স্টোরেজে থাকা মেশিন-পঠনযোগ্য লাইফসাইকেল স্টেটের সাথে যুক্ত।

## দ্রুত শুরু

```bash
# ফাইল না লিখেই রিপোজিটরি সিগন্যাল আবিষ্কার করুন
m31a space discover

# বিদ্যমান .m31a/ ফাইল সংরক্ষণ করে নিরাপদভাবে .m31a/.space/ ইনিশিয়ালাইজ করুন
m31a space init --depth standard --goal "Ship reliable billing webhooks"

# ওয়ার্কস্পেস স্ট্যাটাস, কনসিস্টেন্সি এবং স্টেল আর্টিফ্যাক্ট দেখুন
m31a space status
m31a space consistency
m31a space stale
```

ইন্টারঅ্যাক্টিভ TUI-এর ভেতরে `/space` চালিয়ে ৪-ট্যাব বিশিষ্ট
**Engineering Workspace** ডায়ালগ (`Overview`, `Specs & ADRs`,
`Delivery & Tasks`, `Quality & Acceptance`) খুলুন, অথবা `/space status`,
`/space init`, `/space consistency` এবং `/space stale` ব্যবহার করুন।

## ১. পরিচয়, পাথ রেজোলিউশন এবং `.m31a/` সামঞ্জস্য

- **ক্যাননিক্যাল ওয়ার্কস্পেস অবস্থান:** `<project-root>/.m31a/.space/`
- **প্রজেক্ট-স্কোপড রানটাইম স্টেট:** `<globalRuntimeDir>/tmp/<projectIdentifier>/engineering/state.json`
  (কখনোই `.m31a/.space/`-এর ভেতরে নয় এবং সেশন-স্কোপড নয়)।
- **প্রামাণিক রেজোলিউশন:** `Storage.getEngineeringSpaceDir()` এবং
  `resolveEngineeringPaths()` M31A-এর প্রজেক্ট রুট থেকে পাথ নির্ধারণ করে এবং পাথ
  ট্রাভার্সাল, `.m31a/.space/` থেকে বের হওয়া সিমলিঙ্ক, ব্লকড সেগমেন্ট (`.git`,
  `.env`, `node_modules`), সিক্রেট ফাইলনাম, ফাইলসিস্টেম রুট ও `$HOME` প্রত্যাখ্যান করে।
- **সংরক্ষণ:** ইনিশিয়ালাইজেশনের সময় বিদ্যমান `.m31a/` ফাইল (`config.yaml`,
  `settings.json`, `commands/`, `skills/`, `agents/`, `policies/`) এবং
  `.m31a/.space/`-এ ব্যবহারকারীর লেখা ফাইল সংরক্ষিত থাকে।

## ২. Git ট্র্যাকিং ও `.gitignore`

`.m31a/.space/` ভার্সন-নিয়ন্ত্রণযোগ্য ইঞ্জিনিয়ারিং জ্ঞান ধারণ করে। যেসব
রিপোজিটরিতে লোকাল স্টেটের জন্য `.m31a/*` উপেক্ষা করা হয়, সেখানে
`!.m31a/.space/` সংকীর্ণভাবে ওয়ার্কস্পেস ডকুমেন্ট ট্র্যাক করার অনুমতি দেয় এবং
`.m31a/worktrees/`, `.m31a/tmp/` ও `.m31a/.space/**/.env*` উপেক্ষিত রাখে।

## ৩. ডকুমেন্ট বিন্যাস ও লাইফসাইকেল

```text
.m31a/.space/
├── INDEX.md
├── product/        # CHARTER.md, PRD.md ও প্রযোজ্য ডক (BRD, FEATURE_CATALOG ইত্যাদি)
├── technology/     # TRD.md, ARCHITECTURE.md, SYSTEM_DESIGN.md ও প্রযোজ্য ডক (API_CONTRACTS, SECURITY_MODEL ইত্যাদি)
├── discovery/      # RESEARCH_INDEX.md এবং research/<RES_ID>.md
├── delivery/       # MILESTONE_MAP.md, ACCEPTANCE_MATRIX.md, QUALITY_PLAN.md, TEST_STRATEGY.md, work-packages/<WP_ID>.md
└── governance/     # DECISION_INDEX.md এবং ADR/<ADR_ID>.md
```

- **ডকুমেন্ট লাইফসাইকেল:** `draft` -> `in_review` -> `approved` -> `superseded` /
  `archived`। অনুমোদিত ডকুমেন্ট নিঃশব্দে ওভাররাইট করা যায় না।
- **তথ্যের শ্রেণিবিন্যাস:** প্রতিটি রিকোয়ারমেন্ট ও ডিসকভারি দাবি
  `user_confirmed`, `repository_observed`, `externally_sourced`,
  `agent_proposed`, `assumed`, `unverified`, এবং `unresolved`-কে আলাদা রাখে।
- **ক্রস-ডকুমেন্ট কনসিস্টেন্সি:** `SpecificationService.runConsistencyChecks()`
  ভাঙা লিংক, TRD ম্যাপিংহীন PRD আইটেম, অ্যাক্সেপ্ট্যান্স ম্যাপিংহীন TRD আইটেম,
  অবৈধ আর্কিটেকচার পাথ রেফারেন্স, লিংকবিহীন Work Package এবং অনুমোদিত ডকুমেন্টে
  নথিভুক্তিহীন পরিবর্তন শনাক্ত করে।

## ৪. ডিসকভারি, গবেষণা ও ADR

- **আনুপাতিক ডিসকভারি:** `EngineeringDiscoveryService.discover(depth)`
  `lightweight`, `standard` এবং `comprehensive` গভীরতা সমর্থন করে এবং ম্যানিফেস্ট,
  ভাষা, ফ্রেমওয়ার্ক, টেস্ট স্ক্রিপ্ট ও `ImpactService` কভারেজ পরীক্ষা করে।
- **গবেষণা রেকর্ড:** `ResearchService.recordResearch()` প্রমাণ-সমর্থিত অনুসন্ধান
  `discovery/research/RES-*.md`-এ সংরক্ষণ করে এবং `RESEARCH_INDEX.md` আপডেট করে।
- **আর্কিটেকচার ডিসিশন রেকর্ড:** `GovernanceService` `governance/ADR/ADR-*.md` ও
  `DECISION_INDEX.md` পরিচালনা করে, স্পষ্ট অনুমোদন বাধ্যতামূলক করে এবং প্রতিস্থাপিত
  সিদ্ধান্তের ইতিহাস সংরক্ষণ করে।

## ৫. ডেলিভারি, স্বাধীন প্ল্যান রিভিউ ও ক্যাননিক্যাল টাস্ক

- **মাইলস্টোন ও Work Package:** `DeliveryService` মাইলস্টোন, সাইকেল-যাচাইকৃত
  Work Package (`delivery/work-packages/WP-*.md`), `MILESTONE_MAP.md` ও
  `ACCEPTANCE_MATRIX.md` পরিচালনা করে।
- **সীমাবদ্ধ স্বাধীন প্ল্যান রিভিউ:** `PlanReviewService.reviewPlan()`
  রিকোয়ারমেন্ট, ADR, নিরাপত্তা/মাইগ্রেশন ঝুঁকি, মালিকানা ও টেস্ট কৌশলের বিপরীতে
  পরিকল্পনা মূল্যায়ন করে। `.m31a/.space/` ইনিশিয়ালাইজড থাকলে `exit_plan_mode`
  স্বয়ংক্রিয়ভাবে এই রিভিউ চালায় এবং ৩টি ব্যর্থ প্রচেষ্টার পর স্বয়ংক্রিয় সংশোধন
  থামিয়ে দেয় (`halted_max_attempts`)।
- **ক্যাননিক্যাল ইঞ্জিনিয়ারিং টাস্ক মডেল:** `CanonicalTaskService`
  `pending | ready | in_progress | blocked | failed | needs_review | verified | completed | cancelled`
  অবস্থা পরিবর্তন, সাইকেল প্রতিরোধ এবং ডিপেন্ডেন্সি প্রস্তুতি প্রয়োগ করে।
  - `TrackerService` এবং `TeamService` (`TeamTask.canonicalTaskId`) যাচাই
    এড়িয়ে না গিয়েই ক্যাননিক্যাল টাস্কের সাথে সিঙ্ক করে: কোনো ট্র্যাকার বা টিম
    টাস্ক বন্ধ করলে সেটি `needs_review`-তে যায়, সরাসরি `verified` বা `completed`-এ নয়।
- **ডিপেন্ডেন্সি-সচেতন অর্কেস্ট্রেশন:** `EngineeringOrchestrator.planExecutionBatch()`
  `ImpactService` ও `expandOwnedSourceFiles()` ব্যবহার করে কেবল প্রমাণিতভাবে
  স্বাধীন টাস্কগুলো সমান্তরালভাবে চালায়; অজানা সম্পর্ক ও `ownedPaths` অনুপস্থিত
  থাকলে ক্রমানুসারে চলে। একক-এজেন্ট এক্সিকিউশন, টিম/ওয়ার্কট্রি এক্সিকিউশন,
  রিট্রাই এবং `recoverInterruptedRuns()` সমর্থিত।

## ৬. স্বাধীন ভ্যালিডেশন, ফিঙ্গারপ্রিন্টিং ও মানুষের অনুমোদন

- **বাস্তব ভ্যালিডেশন ও রিড্যাকশন:** `ValidationService.runCheck()` আসল কমান্ড
  চালায়, সিক্রেট মুছে ফেলে এবং `passed`, `failed`, `skipped`, `unavailable`, বা
  `inconclusive` রেকর্ড করে (কখনোই skipped বা unavailable-কে passed ধরে না)।
- **ডিটারমিনিস্টিক ফিঙ্গারপ্রিন্টিং ও স্টেলনেস:** `computeFingerprint()` Git
  `HEAD`/ডার্টি স্টেটসহ কনফিগারেশন, সোর্স ও টেস্ট ফাইল হ্যাশ করে; পরবর্তী যেকোনো
  পরিবর্তন আগের প্যাসিং প্রমাণকে স্টেল করে (`listStaleValidations()`)।
- **স্বাধীন যাচাইকারী:** `verifyTaskWithEvidence()`-এর জন্য টাস্ক সম্পাদনকারীর
  চেয়ে ভিন্ন যাচাইকারী এবং তাজা প্যাসিং প্রমাণ প্রয়োজন।
- **মাইলস্টোন সম্পন্নতা ও মানুষের অনুমোদন:** `evaluateMilestoneCompletion()` Work
  Package, রিকোয়ারমেন্ট কভারেজ, তাজা ভ্যালিডেশন এবং স্পষ্ট মানুষের অনুমোদন যাচাই
  করে। `AcceptanceService.recordAcceptance()` `accepted | rejected | changes_requested | partially_accepted | not_applicable`
  রেকর্ড করে, ইতিহাস সংরক্ষণ করে এবং শর্ত অপূর্ণ থাকলে স্বয়ংক্রিয়ভাবে
  গ্যাপ-ক্লোজার Work Package (`isGapClosure: true`) তৈরি করে।

## ৭. পারসিস্টেন্স, টুলস, এজেন্ট ও ইন্টারফেস

- **রানটাইম অখণ্ডতা ও মাইগ্রেশন:** `EngineeringRuntimeStore` `proper-lockfile`,
  অ্যাটমিক temp+fsync+rename রাইট (`0o600`), SHA-256 চেকসাম এনভেলপ,
  `.corrupt` কোয়ারেন্টাইন, ক্রস-প্রজেক্ট বিচ্ছিন্নতা এবং v0->v1 স্কিমা মাইগ্রেশন
  ব্যবহার করে।
- **বিল্ট-ইন টুলস:**
  - `space_query` (`Kind.Search`, প্ল্যান মোডে অনুমোদিত) — স্ট্যাটাস, ডিসকভারি,
    স্পেক, কনসিস্টেন্সি, স্টেলনেস, টাস্ক, রেডি ওয়ার্ক, ব্যাচ প্ল্যান, মাইলস্টোন
    স্ট্যাটাস ও অনুমোদনের ইতিহাস পড়ে।
  - `space_manage` (`Kind.Edit`) — `.m31a/.space/` ইনিশিয়ালাইজ, ডকুমেন্ট
    আপসার্ট/ট্রানজিশন, রিকোয়ারমেন্ট রেজিস্টার, গবেষণা রেকর্ড, ADR পরিচালনা,
    মাইলস্টোন/Work Package/টাস্ক তৈরি, প্ল্যান রিভিউ, ট্র্যাকার সিঙ্ক ও অনুমোদন
    রেকর্ড করে।
  - `space_validate` (`Kind.Execute`) — বাস্তব ভ্যালিডেশন চেক (`run_check`), স্বাধীন
    প্রমাণসহ টাস্ক ভেরিফাই (`verify_task`) এবং স্টেলনেস চেক (`check_staleness`)
    চালায়।
- **বিল্ট-ইন বিশেষজ্ঞ এজেন্ট:** `engineering_researcher` (রিড-ওনলি কোডবেস ও
  ওয়ার্কস্পেস গবেষণা), `engineering_plan_reviewer` (স্বাধীন প্ল্যান রিভিউ), এবং
  `engineering_verifier` (স্বাধীন ডিফ পরিদর্শন ও চেক এক্সিকিউশন)।
- **CLI (`m31a space`):** `status`, `init`, `discover`, `consistency`, `stale`,
  `plan-review`, `verify`, `accept` (সবগুলো `--json` সমর্থন করে)। দেখুন
  [CLI রেফারেন্স](/bn/reference/cli#m31a-space)।
- **ইন্টারঅ্যাক্টিভ TUI ও স্ল্যাশ কমান্ড:** `/space` ৪-ট্যাব বিশিষ্ট
  `EngineeringSpaceDialog` খোলে অথবা `/space view`, `/space status`,
  `/space init [depth]`, `/space consistency` ও `/space stale` চালায়।
- **ACP:** `packages/cli/src/acp/commands/space.ts`-এর `SpaceCommand`-এর মাধ্যমে
  `/space` (`status` এবং `init`) সমর্থিত।

## পরবর্তী ধাপ

- আর্কিটেকচার ও স্টেট মেশিনের জন্য
  [ইঞ্জিনিয়ারিং লাইফসাইকেল](/bn/concepts/engineering-lifecycle) পড়ুন।
- ধাপে ধাপে অনুশীলনের জন্য
  [Engineering Workspace টিউটোরিয়াল](/bn/tutorials/engineering-workspace) দেখুন।
