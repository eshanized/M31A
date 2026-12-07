<script setup lang="ts">
const { locale, localePath } = useDocusI18n()

const copied = ref('')

const copy = async (text: string, key: string) => {
  try {
    await navigator.clipboard.writeText(text)
    copied.value = key
    setTimeout(() => {
      copied.value = ''
    }, 1600)
  }
  catch {
    copied.value = ''
  }
}

const transcript = [
  { kind: 'cmd', text: 'npx m31a' },
  { kind: 'muted', text: '? Trust this workspace?  Yes' },
  { kind: 'cmd', text: '> Add a health endpoint and run the tests' },
  { kind: 'work', text: '◈  reading  packages/cli/src/m31a.tsx' },
  { kind: 'work', text: '✎  patch    src/routes/health.ts' },
  { kind: 'ok', text: '✓  12 tests passed · 0 failed' },
  { kind: 'muted', text: '◆  checkpoint saved · 3 files changed' },
]

const copyByLocale: Record<string, {
  copyLabel: string
  copiedLabel: string
  demoKicker: string
  demoTitle: string
  demoDesc: string
  whyKicker: string
  whyTitle: string
  whyDesc: string
  howKicker: string
  howTitle: string
  howDesc: string
  archKicker: string
  archTitle: string
  archDesc: string
  archLink: string
  ctaTitle: string
  ctaDesc: string
  ctaQuickstart: string
  features: Array<{ icon: string, title: string, text: string, to: string }>
  steps: Array<[string, string]>
}> = {
  en: {
    copyLabel: 'Copy',
    copiedLabel: 'Copied',
    demoKicker: 'Illustrative example',
    demoTitle: 'A sample session, start to finish',
    demoDesc: 'This illustrative transcript shows the shape of a typical workflow: a prompt, tool activity, verification, and a saved checkpoint.',
    whyKicker: 'Why M31A',
    whyTitle: 'Built for real codebases, not demos',
    whyDesc: 'A capable agent is only useful when you can trust what it does. M31A pairs NIM-powered reasoning with explicit, inspectable controls.',
    howKicker: 'How it works',
    howTitle: 'One loop, four checkpoints',
    howDesc: 'Every turn follows the same pipeline, so you always know where the agent is.',
    archKicker: 'Under the hood',
    archTitle: 'A monorepo with clear boundaries',
    archDesc: 'The CLI owns interaction and workflow. Core owns the agent loop, tools, policies, and services. Types and developer tooling live in their own workspaces.',
    archLink: 'Read the architecture guide →',
    ctaTitle: 'Ready to ship?',
    ctaDesc: 'One command gets you into a real, guardrailed coding session.',
    ctaQuickstart: 'Read the quickstart →',
    features: [
      {
        icon: 'M4 17l6-6-6-6M12 17h8',
        title: 'An agent in your terminal',
        text: 'Explore, edit, and verify code with read, search, patch, and shell tools. Every action is visible and confirmable.',
        to: '/guides/tools',
      },
      {
        icon: 'M13 2L3 14h9l-1 8 10-12h-9l1-8z',
        title: 'NVIDIA NIM native',
        text: 'An OpenAI-compatible runtime built around NIM reasoning models, with configurable thinking effort and context limits.',
        to: '/getting-started/authentication',
      },
      {
        icon: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z',
        title: 'Guardrails, not guesswork',
        text: 'Folder trust, four approval modes, policy rules, Seatbelt profiles, and container sandboxes keep the blast radius small.',
        to: '/guides/sandboxing',
      },
      {
        icon: 'M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5',
        title: 'Extensible by design',
        text: 'MCP servers, skills, hooks, extensions, ACP, and a background hub plug into the same core runtime.',
        to: '/concepts/extension-model',
      },
      {
        icon: 'M21 12a9 9 0 11-3-6.7L21 8M21 3v5h-5',
        title: 'Context that keeps up',
        text: 'Project memory, checkpoints, rewind, automatic compaction, and local session search across long-running work.',
        to: '/concepts/context-lifecycle',
      },
      {
        icon: 'M18 10h-1.3A8 8 0 109 20h9a5 5 0 000-10z',
        title: 'From TUI to CI',
        text: 'The same agent runs interactively or headlessly with text, JSON, and streaming JSON output for automation.',
        to: '/tutorials/headless-ci',
      },
    ],
    steps: [
      ['Understand', 'Discover M31A.md instructions, workspace files, MCP tools, and prior sessions before making changes.'],
      ['Plan', 'Choose an approval mode, optionally switch to Plan Mode, and let the model outline the work.'],
      ['Act', 'Tool calls pass policy checks, hooks, and sandbox boundaries before they touch your files.'],
      ['Verify', 'Run tests, inspect the diff, checkpoint the result, or rewind if the direction is wrong.'],
    ],
  },
  bn: {
    copyLabel: 'কপি',
    copiedLabel: 'কপি হয়েছে',
    demoKicker: 'উদাহরণ সেশন',
    demoTitle: 'শুরু থেকে শেষ পর্যন্ত একটি নমুনা সেশন',
    demoDesc: 'এই উদাহরণ ট্রান্সক্রিপ্টে একটি সাধারণ ওয়ার্কফ্লো দেখা যায়: প্রম্পট, টুল অ্যাক্টিভিটি, যাচাই এবং সংরক্ষিত চেকপয়েন্ট।',
    whyKicker: 'কেন M31A',
    whyTitle: 'বাস্তব কোডবেসের জন্য তৈরি, ডেমোর জন্য নয়',
    whyDesc: 'এজেন্ট তখনই কার্যকর যখন আপনি এর প্রতিটি পদক্ষেপ যাচাই ও নিয়ন্ত্রণ করতে পারেন। M31A শক্তিশালী NIM রিজনিংয়ের সাথে স্পষ্ট নিরাপত্তা নিয়ন্ত্রণ দেয়।',
    howKicker: 'কীভাবে কাজ করে',
    howTitle: 'একটি লুপ, চারটি চেকপয়েন্ট',
    howDesc: 'প্রতিটি টার্ন একই পাইপলাইন অনুসরণ করে, তাই এজেন্ট কোথায় আছে তা সবসময় স্পষ্ট থাকে।',
    archKicker: 'ভেতরের গঠন',
    archTitle: 'স্পষ্ট সীমানাযুক্ত একটি মনোরিপো',
    archDesc: 'CLI ইন্টারঅ্যাকশন ও ওয়ার্কফ্লো পরিচালনা করে, Core এজেন্ট লুপ, টুল ও পলিসি চালায় এবং টাইপ ও ডেভেলপার টুলিং আলাদা ওয়ার্কস্পেসে থাকে।',
    archLink: 'আর্কিটেকচার গাইড পড়ুন →',
    ctaTitle: 'শুরু করতে প্রস্তুত?',
    ctaDesc: 'একটি কমান্ডেই নিরাপদ ও গার্ডরেলযুক্ত কোডিং সেশন শুরু করুন।',
    ctaQuickstart: 'কুইকস্টার্ট পড়ুন →',
    features: [
      {
        icon: 'M4 17l6-6-6-6M12 17h8',
        title: 'আপনার টার্মিনালে এজেন্ট',
        text: 'রিড, সার্চ, প্যাচ এবং শেল টুল দিয়ে কোড অন্বেষণ ও যাচাই করুন। প্রতিটি কাজ দৃশ্যমান ও অনুমোদনযোগ্য।',
        to: '/guides/tools',
      },
      {
        icon: 'M13 2L3 14h9l-1 8 10-12h-9l1-8z',
        title: 'NVIDIA NIM নেটিভ',
        text: 'NIM রিজনিং মডেলের জন্য তৈরি OpenAI-সামঞ্জস্যপূর্ণ রানটাইম, কনফিগারেবল থিংকিং এফর্ট ও কনটেক্স্ট লিমিটসহ।',
        to: '/getting-started/authentication',
      },
      {
        icon: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z',
        title: 'গার্ডরেলস, অনুমান নয়',
        text: 'ফোল্ডার ট্রাস্ট, চারটি অ্যাপ্রুভাল মোড, পলিসি নিয়ম, Seatbelt ও কনটেইনার স্যান্ডবক্স পরিবর্তনকে সীমিত রাখে।',
        to: '/guides/sandboxing',
      },
      {
        icon: 'M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5',
        title: 'ডিজাইন থেকেই এক্সটেনসিবল',
        text: 'MCP সার্ভার, স্কিল, হুক, এক্সটেনশন, ACP এবং ব্যাকগ্রাউন্ড হাব একই কোর রানটাইমে যুক্ত হয়।',
        to: '/concepts/extension-model',
      },
      {
        icon: 'M21 12a9 9 0 11-3-6.7L21 8M21 3v5h-5',
        title: 'কনটেক্স্ট যা সাথে থাকে',
        text: 'প্রজেক্ট মেমরি, চেকপয়েন্ট, রিওয়াইন্ড, অটোমেটিক কম্প্যাকশন ও লোকাল সেশন সার্চ দীর্ঘ কাজে সহায়তা করে।',
        to: '/concepts/context-lifecycle',
      },
      {
        icon: 'M18 10h-1.3A8 8 0 109 20h9a5 5 0 000-10z',
        title: 'TUI থেকে CI পর্যন্ত',
        text: 'একই এজেন্ট ইন্টারঅ্যাক্টিভ বা হেডলেস মোডে টেক্সট, JSON এবং স্ট্রিমিং JSON আউটপুটসহ চলে।',
        to: '/tutorials/headless-ci',
      },
    ],
    steps: [
      ['বোঝা', 'পরিবর্তন করার আগে M31A.md নির্দেশনা, ওয়ার্কস্পেস ফাইল, MCP টুল এবং পূর্ববর্তী সেশন খুঁজে নেয়।'],
      ['পরিকল্পনা', 'অ্যাপ্রুভাল মোড বেছে নিন, প্রয়োজনে Plan Mode চালু করুন এবং কাজের রূপরেখা দেখুন।'],
      ['কার্যকর করা', 'ফাইল স্পর্শ করার আগে প্রতিটি টুল কল পলিসি চেক, হুক এবং স্যান্ডবক্স সীমানা অতিক্রম করে।'],
      ['যাচাই করা', 'টেস্ট চালান, ডিফ পরীক্ষা করুন, ফলাফল চেকপয়েন্ট করুন অথবা দিক ভুল হলে রিওয়াইন্ড করুন।'],
    ],
  },
  hi: {
    copyLabel: 'कॉपी करें',
    copiedLabel: 'कॉपी हो गया',
    demoKicker: 'उदाहरण सेशन',
    demoTitle: 'शुरू से अंत तक एक नमूना सेशन',
    demoDesc: 'यह उदाहरण ट्रांसक्रिप्ट एक सामान्य वर्कफ़्लो दिखाता है: प्रॉम्प्ट, टूल गतिविधि, सत्यापन और सहेजा गया चेकपॉइंट।',
    whyKicker: 'M31A क्यों',
    whyTitle: 'असली कोडबेस के लिए निर्मित, डेमो के लिए नहीं',
    whyDesc: 'एक सक्षम एजेंट तभी उपयोगी है जब आप उस पर भरोसा कर सकें। M31A NIM रीज़निंग के साथ स्पष्ट, जांच योग्य नियंत्रण देता है।',
    howKicker: 'यह कैसे काम करता है',
    howTitle: 'एक लूप, चार चेकपॉइंट्स',
    howDesc: 'हर टर्न उसी पाइपलाइन का पालन करता है, ताकि आप हमेशा जान सकें कि एजेंट कहाँ है।',
    archKicker: 'आंतरिक संरचना',
    archTitle: 'स्पष्ट सीमाओं वाला मोनोरेपो',
    archDesc: 'CLI इंटरैक्शन और वर्कफ़्लो संभालता है, Core एजेंट लूप, टूल्स, पॉलिसी और सेवाएं चलाता है, तथा टाइप्स व डेवटूल्स अलग वर्कस्पेस में रहते हैं।',
    archLink: 'आर्किटेक्चर गाइड पढ़ें →',
    ctaTitle: 'शिप करने के लिए तैयार?',
    ctaDesc: 'एक कमांड आपको सुरक्षित, गार्डरेल्ड कोडिंग सेशन में ले जाता है।',
    ctaQuickstart: 'क्विकस्टार्ट पढ़ें →',
    features: [
      {
        icon: 'M4 17l6-6-6-6M12 17h8',
        title: 'आपके टर्मिनल में एजेंट',
        text: 'रीड, सर्च, पैच और शेल टूल्स से कोड एक्सप्लोर, एडिट और वेरिफाई करें। हर कार्रवाई दृश्यमान और पुष्ट योग्य है।',
        to: '/guides/tools',
      },
      {
        icon: 'M13 2L3 14h9l-1 8 10-12h-9l1-8z',
        title: 'NVIDIA NIM नेटिव',
        text: 'NIM रीज़निंग मॉडल्स पर आधारित OpenAI-कम्पैटिबल रनटाइम, कॉन्फिगरेबल थिंकिंग एफर्ट व कॉन्टेक्स्ट लिमिट्स के साथ।',
        to: '/getting-started/authentication',
      },
      {
        icon: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z',
        title: 'गार्डरेल्स, अनुमान नहीं',
        text: 'फोल्डर ट्रस्ट, चार अप्रूवल मोड, पॉलिसी नियम, Seatbelt और कंटेनर सैंडबॉक्स बदलावों को सुरक्षित रखते हैं।',
        to: '/guides/sandboxing',
      },
      {
        icon: 'M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5',
        title: 'डिज़ाइन द्वारा एक्सटेंसिबल',
        text: 'MCP सर्वर, स्किल्स, हुक्स, एक्सटेंशन, ACP और बैकग्राउंड हब एक ही कोर रनटाइम में जुड़ते हैं।',
        to: '/concepts/extension-model',
      },
      {
        icon: 'M21 12a9 9 0 11-3-6.7L21 8M21 3v5h-5',
        title: 'कॉन्टेक्स्ट जो साथ रहे',
        text: 'प्रोजेक्ट मेमोरी, चेकपॉइंट्स, रिवाइंड, ऑटोमैटिक कॉम्पैक्शन और लोकल सेशन सर्च लंबे काम को सरल बनाते हैं।',
        to: '/concepts/context-lifecycle',
      },
      {
        icon: 'M18 10h-1.3A8 8 0 109 20h9a5 5 0 000-10z',
        title: 'TUI से CI तक',
        text: 'वही एजेंट इंटरैक्टिव या हेडलेस रूप से टेक्स्ट, JSON और स्ट्रीमिंग JSON आउटपुट के साथ चलता है।',
        to: '/tutorials/headless-ci',
      },
    ],
    steps: [
      ['समझें', 'बदलाव करने से पहले M31A.md निर्देश, वर्कस्पेस फाइलें, MCP टूल्स और पिछले सेशन खोजें।'],
      ['योजना बनाएं', 'अप्रूवल मोड चुनें, चाहें तो Plan Mode अपनाएं और मॉडल को रूपरेखा बनाने दें।'],
      ['कार्रवाई करें', 'फाइलों को छूने से पहले टूल कॉल्स पॉलिसी जांच, हुक्स और सैंडबॉक्स सीमाओं से गुजरते हैं।'],
      ['सत्यापित करें', 'टेस्ट चलाएं, डिफ देखें, परिणाम चेकपॉइंट करें या गलत दिशा पर रिवाइंड करें।'],
    ],
  },
}

const current = computed(() => copyByLocale[locale.value] ?? copyByLocale.en)
</script>

<template>
  <div class="not-prose">
    <section class="m31-section">
      <div class="m31-section-head">
        <span class="m31-kicker">{{ current.demoKicker }}</span>
        <h2>{{ current.demoTitle }}</h2>
        <p>{{ current.demoDesc }}</p>
      </div>

      <div class="m31-terminal">
        <div class="m31-terminal-bar">
          <span class="m31-dot m31-dot--red" />
          <span class="m31-dot m31-dot--amber" />
          <span class="m31-dot m31-dot--green" />
          <span class="m31-terminal-title">m31a — ~/projects/app</span>
        </div>
        <div class="m31-terminal-body">
          <div v-for="line in transcript" :key="line.text" :class="`m31-line m31-line--${line.kind}`">
            {{ line.text }}
          </div>
          <span class="m31-caret" />
        </div>
      </div>

      <div class="m31-hero-actions">
        <button class="m31-cmd" type="button" @click="copy('npm install -g m31a', 'install')">
          <code><span class="m31-cmd-prompt">$</span> npm install -g m31a</code>
          <span class="m31-cmd-copy">{{ copied === 'install' ? current.copiedLabel : current.copyLabel }}</span>
        </button>
        <button class="m31-cmd" type="button" @click="copy('npx m31a', 'run')">
          <code><span class="m31-cmd-prompt">$</span> npx m31a</code>
          <span class="m31-cmd-copy">{{ copied === 'run' ? current.copiedLabel : current.copyLabel }}</span>
        </button>
      </div>
    </section>

    <section class="m31-section" style="padding-top: 0">
      <div class="m31-section-head">
        <span class="m31-kicker">{{ current.whyKicker }}</span>
        <h2>{{ current.whyTitle }}</h2>
        <p>{{ current.whyDesc }}</p>
      </div>
      <div class="m31-bento">
        <NuxtLink
          v-for="feature in current.features"
          :key="feature.title"
          class="m31-bento-card"
          :to="localePath(feature.to)"
        >
          <span class="m31-bento-icon">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path :d="feature.icon" />
            </svg>
          </span>
          <h3>{{ feature.title }}</h3>
          <p>{{ feature.text }}</p>
        </NuxtLink>
      </div>
    </section>

    <section class="m31-band">
      <div class="m31-section">
        <div class="m31-section-head">
          <span class="m31-kicker">{{ current.howKicker }}</span>
          <h2>{{ current.howTitle }}</h2>
          <p>{{ current.howDesc }}</p>
        </div>
        <div class="m31-steps">
          <div v-for="(step, index) in current.steps" :key="step[0]" class="m31-step">
            <span class="m31-step-number">0{{ index + 1 }}</span>
            <h3>{{ step[0] }}</h3>
            <p>{{ step[1] }}</p>
          </div>
        </div>
      </div>
    </section>

    <section class="m31-section">
      <div class="m31-section-head">
        <span class="m31-kicker">{{ current.archKicker }}</span>
        <h2>{{ current.archTitle }}</h2>
        <p>{{ current.archDesc }}</p>
        <p style="margin-top: 0.75rem">
          <NuxtLink class="m31-doc-card-more" :to="localePath('/reference/architecture')">
            {{ current.archLink }}
          </NuxtLink>
        </p>
      </div>
      <div class="m31-architecture">
        <div class="m31-arch-node"><strong>@m31a/cli</strong><span>Ink UI · commands · ACP · hub</span></div>
        <div class="m31-arch-arrow">↓</div>
        <div class="m31-arch-node"><strong>@m31a/core</strong><span>Agent loop · tools · policy · hooks · skills</span></div>
        <div class="m31-arch-arrow">↓</div>
        <div class="m31-arch-row">
          <div class="m31-arch-node m31-arch-node--small"><strong>@m31a/genai</strong><span>types</span></div>
          <div class="m31-arch-node m31-arch-node--small"><strong>@m31a/devtools</strong><span>inspector</span></div>
          <div class="m31-arch-node m31-arch-node--small"><strong>test-utils</strong><span>harness</span></div>
        </div>
        <div class="m31-arch-arrow">↓</div>
        <div class="m31-arch-node"><strong>NVIDIA NIM</strong><span>OpenAI-compatible endpoint</span></div>
      </div>
    </section>

    <section class="m31-cta">
      <div class="m31-section">
        <h2>{{ current.ctaTitle }}</h2>
        <p>{{ current.ctaDesc }}</p>
        <div class="m31-hero-actions">
          <button class="m31-cmd" type="button" @click="copy('npx m31a', 'cta')">
            <code><span class="m31-cmd-prompt">$</span> npx m31a</code>
            <span class="m31-cmd-copy">{{ copied === 'cta' ? current.copiedLabel : current.copyLabel }}</span>
          </button>
          <NuxtLink style="color: #e4d4ff; font-weight: 700;" :to="localePath('/getting-started/quickstart')">
            {{ current.ctaQuickstart }}
          </NuxtLink>
        </div>
      </div>
    </section>
  </div>
</template>
