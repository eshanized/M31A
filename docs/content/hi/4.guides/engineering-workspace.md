---
title: M31A Engineering Workspace और ऑटोनॉमस इंजीनियरिंग लाइफसाइकिल
description: .m31a/.space/ में प्रोजेक्ट-स्कोप्ड इंजीनियरिंग ज्ञान, विनिर्देश, ADRs, सीमित प्लान समीक्षा, कैनोनिकल टास्क, वैलिडेशन फिंगरप्रिंटिंग और मानवीय स्वीकृति।
---

**M31A Engineering Workspace** `<project-root>/.m31a/.space/` के भीतर स्थायी,
प्रोजेक्ट-स्कोप्ड उत्पाद और तकनीकी समझ प्रदान करता है, जो M31A के प्रोजेक्ट
रनटाइम स्टोरेज में मशीन-पठनीय लाइफसाइकिल स्टेट से जुड़ा होता है।

## त्वरित शुरुआत

```bash
# फाइलें लिखे बिना रिपॉजिटरी सिग्नल खोजें
m31a space discover

# मौजूदा .m31a/ फाइलों को सुरक्षित रखते हुए .m31a/.space/ इनिशियलाइज़ करें
m31a space init --depth standard --goal "Ship reliable billing webhooks"

# वर्कस्पेस स्टेटस, कंसिस्टेंसी और स्टेल आर्टिफैक्ट्स देखें
m31a space status
m31a space consistency
m31a space stale
```

इंटरैक्टिव TUI के अंदर `/space` चलाकर 4-टैब वाला **Engineering Workspace**
डायलॉग (`Overview`, `Specs & ADRs`, `Delivery & Tasks`, `Quality & Acceptance`)
खोलें, या `/space status`, `/space init`, `/space consistency` और `/space stale`
उपयोग करें।

## 1. पहचान, पथ रिज़ॉल्यूशन और `.m31a/` संगतता

- **कैनोनिकल वर्कस्पेस स्थान:** `<project-root>/.m31a/.space/`
- **प्रोजेक्ट-स्कोप्ड रनटाइम स्टेट:** `<globalRuntimeDir>/tmp/<projectIdentifier>/engineering/state.json`
  (कभी भी `.m31a/.space/` के अंदर नहीं और कभी सेशन-स्कोप्ड नहीं)।
- **आधिकारिक रिज़ॉल्यूशन:** `Storage.getEngineeringSpaceDir()` और
  `resolveEngineeringPaths()` M31A के प्रोजेक्ट रूट से पथ हल करते हैं, और पथ
  ट्रैवर्सल, `.m31a/.space/` से बाहर निकलने वाले सिमलिंक्स, ब्लॉक्ड सेगमेंट (`.git`,
  `.env`, `node_modules`), सीक्रेट फाइलनाम, फाइलसिस्टम रूट और `$HOME` को अस्वीकार
  करते हैं।
- **संरक्षण:** इनिशियलाइज़ेशन के दौरान मौजूदा `.m31a/` फाइलें (`config.yaml`,
  `settings.json`, `commands/`, `skills/`, `agents/`, `policies/`) और
  `.m31a/.space/` के भीतर उपयोगकर्ता द्वारा लिखी फाइलें सुरक्षित रहती हैं।

## 2. Git ट्रैकिंग और `.gitignore`

`.m31a/.space/` वर्जन-नियंत्रण योग्य इंजीनियरिंग ज्ञान रखता है। जिन रिपॉजिटरी में
स्थानीय स्टेट के लिए `.m31a/*` को नज़रअंदाज़ किया जाता है, वहाँ `!.m31a/.space/`
सीमित रूप से वर्कस्पेस दस्तावेज़ों को ट्रैक करने की अनुमति देता है जबकि
`.m31a/worktrees/`, `.m31a/tmp/` और `.m31a/.space/**/.env*` अनदेखे रहते हैं।

## 3. दस्तावेज़ वर्गीकरण और लाइफसाइकिल

```text
.m31a/.space/
├── INDEX.md
├── product/        # CHARTER.md, PRD.md और लागू दस्तावेज़ (BRD, FEATURE_CATALOG आदि)
├── technology/     # TRD.md, ARCHITECTURE.md, SYSTEM_DESIGN.md और लागू दस्तावेज़ (API_CONTRACTS, SECURITY_MODEL आदि)
├── discovery/      # RESEARCH_INDEX.md और research/<RES_ID>.md
├── delivery/       # MILESTONE_MAP.md, ACCEPTANCE_MATRIX.md, QUALITY_PLAN.md, TEST_STRATEGY.md, work-packages/<WP_ID>.md
└── governance/     # DECISION_INDEX.md और ADR/<ADR_ID>.md
```

- **दस्तावेज़ लाइफसाइकिल:** `draft` -> `in_review` -> `approved` ->
  `superseded` / `archived`। स्वीकृत दस्तावेज़ों को चुपचाप ओवरराइट नहीं किया जा
  सकता।
- **सूचना वर्गीकरण:** प्रत्येक आवश्यकता और डिस्कवरी दावा `user_confirmed`,
  `repository_observed`, `externally_sourced`, `agent_proposed`, `assumed`,
  `unverified` और `unresolved` में स्पष्ट अंतर रखता है।
- **क्रॉस-दस्तावेज़ कंसिस्टेंसी:** `SpecificationService.runConsistencyChecks()`
  टूटे लिंक, TRD मैपिंग रहित PRD आइटम, स्वीकृति मैपिंग रहित TRD आइटम, अमान्य
  आर्किटेक्चर पथ संदर्भ, अनलिंक्ड Work Packages और स्वीकृत दस्तावेज़ों में अनरिकॉर्डेड
  संपादनों का पता लगाता है।

## 4. डिस्कवरी, रिसर्च और ADRs

- **आनुपातिक डिस्कवरी:** `EngineeringDiscoveryService.discover(depth)`
  `lightweight`, `standard` और `comprehensive` गहराई का समर्थन करता है, और
  मैनिफेस्ट, भाषाओं, फ्रेमवर्क, टेस्ट स्क्रिप्ट व `ImpactService` कवरेज की जांच
  करता है।
- **रिसर्च रिकॉर्ड्स:** `ResearchService.recordResearch()` साक्ष्य-समर्थित जांच को
  `discovery/research/RES-*.md` में सहेजता है और `RESEARCH_INDEX.md` अपडेट करता है।
- **आर्किटेक्चर निर्णय रिकॉर्ड्स:** `GovernanceService` `governance/ADR/ADR-*.md`
  और `DECISION_INDEX.md` का प्रबंधन करता है, स्पष्ट स्वीकृति लागू करता है और
  प्रतिस्थापित निर्णयों का इतिहास सुरक्षित रखता है।

## 5. डिलीवरी, स्वतंत्र प्लान समीक्षा और कैनोनिकल टास्क

- **माइलस्टोन और Work Packages:** `DeliveryService` माइलस्टोन, साइकिल-चेक्ड
  Work Packages (`delivery/work-packages/WP-*.md`), `MILESTONE_MAP.md` और
  `ACCEPTANCE_MATRIX.md` का प्रबंधन करता है।
- **सीमित स्वतंत्र प्लान समीक्षा:** `PlanReviewService.reviewPlan()` योजनाओं का
  आवश्यकताओं, ADRs, सुरक्षा/माइग्रेशन जोखिमों, स्वामित्व और टेस्ट रणनीतियों के
  विरुद्ध मूल्यांकन करता है। जब `.m31a/.space/` इनिशियलाइज़ होता है, तो
  `exit_plan_mode` स्वचालित रूप से यह समीक्षा चलाता है और `3` विफल प्रयासों के बाद
  स्वचालित संशोधन रोक देता है (`halted_max_attempts`)।
- **कैनोनिकल इंजीनियरिंग टास्क मॉडल:** `CanonicalTaskService`
  `pending | ready | in_progress | blocked | failed | needs_review | verified | completed | cancelled`
  अवस्था परिवर्तन, साइकिल रोकथाम और निर्भरता तत्परता लागू करता है।
  - `TrackerService` और `TeamService` (`TeamTask.canonicalTaskId`) सत्यापन को
    बायपास किए बिना कैनोनिकल टास्कों के साथ सिंक होते हैं: किसी ट्रैकर या टीम
    टास्क को बंद करने पर कैनोनिकल टास्क `needs_review` में जाता है, सीधे `verified`
    या `completed` में नहीं।
- **डिपेंडेंसी-जागरूक ऑर्केस्ट्रेशन:** `EngineeringOrchestrator.planExecutionBatch()`
  `ImpactService` और `expandOwnedSourceFiles()` का उपयोग करके केवल प्रमाणित रूप
  से स्वतंत्र टास्कों को ही समानांतर चलाता है; अज्ञात संबंध और अनुपस्थित
  `ownedPaths` क्रमिक रहते हैं। सिंगल-एजेंट निष्पादन, टीम/वर्कट्री निष्पादन, रीट्राई
  और `recoverInterruptedRuns()` समर्थित हैं।

## 6. स्वतंत्र वैलिडेशन, फिंगरप्रिंटिंग और मानवीय स्वीकृति

- **वास्तविक वैलिडेशन और रिडैक्शन:** `ValidationService.runCheck()` वास्तविक
  कमांड चलाता है, सीक्रेट्स स्क्रब करता है और `passed`, `failed`, `skipped`,
  `unavailable`, या `inconclusive` रिकॉर्ड करता है (skipped या unavailable को कभी
  passed नहीं मानता)।
- **नियतात्मक फिंगरप्रिंटिंग और स्टेलनेस:** `computeFingerprint()` Git `HEAD`/डर्टी
  स्टेट के साथ कॉन्फ़िगरेशन, सोर्स और टेस्ट फाइलों को हैश करता है; बाद का कोई भी
  संशोधन पिछले पासिंग साक्ष्य को अमान्य (`listStaleValidations()`) कर देता है।
- **स्वतंत्र सत्यापनकर्ता:** `verifyTaskWithEvidence()` के लिए टास्क निष्पादक से
  भिन्न सत्यापनकर्ता और ताज़ा पासिंग वैलिडेशन साक्ष्य आवश्यक होता है।
- **माइलस्टोन पूर्णता और मानवीय स्वीकृति:** `evaluateMilestoneCompletion()` Work
  Packages, आवश्यकता कवरेज, ताज़ा वैलिडेशन और स्पष्ट मानवीय स्वीकृति की जांच
  करता है। `AcceptanceService.recordAcceptance()` `accepted | rejected | changes_requested | partially_accepted | not_applicable`
  रिकॉर्ड करता है, स्वीकृति इतिहास सहेजता है और मानदंड अधूरे रहने पर स्वचालित रूप
  से ट्रैसेबल गैप-क्लोज़र Work Packages (`isGapClosure: true`) बनाता है।

## 7. पर्सिस्टेंस, टूल्स, एजेंट्स और इंटरफेस

- **रनटाइम अखंडता और माइग्रेशन:** `EngineeringRuntimeStore` `proper-lockfile`,
  एटॉमिक temp+fsync+rename राइट्स (`0o600`), SHA-256 चेकसम लिफाफे, `.corrupt`
  क्वारंटाइन, क्रॉस-प्रोजेक्ट आइसोलेशन जांच और v0->v1 स्कीमा माइग्रेशन उपयोग करता है।
- **बिल्ट-इन टूल्स:**
  - `space_query` (`Kind.Search`, प्लान मोड में अनुमत) — स्टेटस, डिस्कवरी, स्पेक्स,
    कंसिस्टेंसी, स्टेलनेस, टास्क, रेडी वर्क, बैच प्लान, माइलस्टोन स्टेटस और स्वीकृति
    इतिहास पढ़ता है।
  - `space_manage` (`Kind.Edit`) — `.m31a/.space/` इनिशियलाइज़ करता है, दस्तावेज़
    अपसर्ट/ट्रांज़िशन करता है, आवश्यकताएं पंजीकृत करता है, रिसर्च रिकॉर्ड करता है,
    ADRs प्रबंधित करता है, माइलस्टोन/Work Packages/टास्क बनाता है, प्लान समीक्षा
    चलाता है, ट्रैकर सिंक करता है और स्वीकृति रिकॉर्ड करता है।
  - `space_validate` (`Kind.Execute`) — वास्तविक वैलिडेशन जांच (`run_check`) चलाता
    है, स्वतंत्र साक्ष्य के साथ टास्क सत्यापित (`verify_task`) करता है और स्टेलनेस
    (`check_staleness`) जांचता है।
- **बिल्ट-इन विशेषज्ञ एजेंट्स:** `engineering_researcher` (रीड-ओनली कोडबेस और
  वर्कस्पेस रिसर्च), `engineering_plan_reviewer` (स्वतंत्र प्लान समीक्षा), और
  `engineering_verifier` (स्वतंत्र डिफ निरीक्षण और जांच निष्पादन)।
- **CLI (`m31a space`):** `status`, `init`, `discover`, `consistency`, `stale`,
  `plan-review`, `verify`, `accept` (सभी `--json` सपोर्ट करते हैं)। देखें
  [CLI रेफरेंस](/hi/reference/cli#m31a-space)।
- **इंटरैक्टिव TUI और स्लैश कमांड:** `/space` 4-टैब वाला
  `EngineeringSpaceDialog` खोलता है या `/space view`, `/space status`,
  `/space init [depth]`, `/space consistency` और `/space stale` चलाता है।
- **ACP:** `packages/cli/src/acp/commands/space.ts` में `SpaceCommand` के माध्यम
  से `/space` (`status` और `init`) समर्थित है।

## अगले चरण

- आर्किटेक्चर और स्टेट मशीन के लिए
  [इंजीनियरिंग लाइफसाइकिल](/hi/concepts/engineering-lifecycle) पढ़ें।
- चरणबद्ध अभ्यास के लिए
  [Engineering Workspace ट्यूटोरियल](/hi/tutorials/engineering-workspace) देखें।
