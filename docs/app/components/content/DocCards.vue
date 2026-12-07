<script setup lang="ts">
const { locale, localePath } = useDocusI18n()

const paths = {
  terminal: 'M4 17l6-6-6-6M12 17h8',
  layers: 'M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5',
  branch: 'M6 3a3 3 0 100 6 3 3 0 000-6zM18 15a3 3 0 100 6 3 3 0 000-6zM6 9v6a3 3 0 003 3h6',
  zap: 'M13 2L3 14h9l-1 8 10-12h-9l1-8z',
  shield: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z',
  book: 'M4 19.5A2.5 2.5 0 016.5 17H20M6.5 2H20v20H6.5A2.5 2.5 0 014 19.5v-15A2.5 2.5 0 016.5 2z',
  refresh: 'M21 12a9 9 0 11-3-6.7L21 8M21 3v5h-5',
  cloud: 'M18 10h-1.3A8 8 0 109 20h9a5 5 0 000-10z',
} as const

type IconName = keyof typeof paths

interface DocCardItem {
  icon: IconName
  title: string
  tag: string
  to?: string
  href?: string
  description: string
}

const localizedCopy: Record<string, { readMore: string, openLink: string, items: DocCardItem[] }> = {
  en: {
    readMore: 'Read more',
    openLink: 'Open link',
    items: [
      {
        icon: 'terminal',
        title: 'Getting started',
        tag: 'Start here',
        to: '/getting-started/installation',
        description: 'Install M31A, authenticate with NVIDIA NIM, and finish a first session.',
      },
      {
        icon: 'layers',
        title: 'Concepts',
        tag: 'Understand',
        to: '/concepts',
        description: 'The agent loop, context lifecycle, tools, policies, sessions, and model resolution.',
      },
      {
        icon: 'branch',
        title: 'Tutorials',
        tag: 'Build',
        to: '/tutorials',
        description: 'Create skills, hooks, MCP servers, extensions, worktree workflows, and CI jobs.',
      },
      {
        icon: 'zap',
        title: 'User guide',
        tag: 'Use',
        to: '/guides/slash-commands',
        description: 'Slash commands, keybindings, configuration, approval modes, tools, and headless output.',
      },
      {
        icon: 'shield',
        title: 'Security',
        tag: 'Protect',
        to: '/guides/sandboxing',
        description: 'Workspace trust, Seatbelt profiles, container sandboxes, and proxied networking.',
      },
      {
        icon: 'book',
        title: 'Reference',
        tag: 'Look up',
        to: '/reference/cli',
        description: 'CLI flags, settings, tools, formats, schemas, build pipeline, and releases.',
      },
      {
        icon: 'refresh',
        title: 'Contributing',
        tag: 'Contribute',
        to: '/contributing/development',
        description: 'Build from source, run the test matrix, and maintain this documentation site.',
      },
      {
        icon: 'cloud',
        title: 'GitHub releases',
        tag: 'External',
        href: 'https://github.com/eshanized/M31A/releases',
        description: 'Published binaries, tarballs, and full release notes.',
      },
    ],
  },
  bn: {
    readMore: 'আরও পড়ুন',
    openLink: 'লিঙ্ক খুলুন',
    items: [
      {
        icon: 'terminal',
        title: 'শুরু করুন',
        tag: 'এখান থেকে শুরু',
        to: '/getting-started/installation',
        description: 'M31A ইনস্টল করুন, NVIDIA NIM দিয়ে প্রমাণীকরণ করুন এবং প্রথম সেশন সম্পন্ন করুন।',
      },
      {
        icon: 'layers',
        title: 'ধারণা',
        tag: 'বুঝুন',
        to: '/concepts',
        description: 'এজেন্ট লুপ, কনটেক্সট লাইফসাইকেল, টুলস, পলিসি, সেশন এবং মডেল রেজল্যুশন।',
      },
      {
        icon: 'branch',
        title: 'টিউটোরিয়াল',
        tag: 'তৈরি করুন',
        to: '/tutorials',
        description: 'স্কিল, হুক, MCP সার্ভার, এক্সটেনশন, ওয়ার্কট্রি ওয়ার্কফ্লো এবং CI জব তৈরি করুন।',
      },
      {
        icon: 'zap',
        title: 'ব্যবহারকারী গাইড',
        tag: 'ব্যবহার',
        to: '/guides/slash-commands',
        description: 'স্ল্যাশ কমান্ড, কী-বাইন্ডিং, কনফিগারেশন, অ্যাপ্রুভাল মোড, টুলস এবং হেডলেস আউটপুট।',
      },
      {
        icon: 'shield',
        title: 'নিরাপত্তা',
        tag: 'সুরক্ষা',
        to: '/guides/sandboxing',
        description: 'ওয়ার্কস্পেস ট্রাস্ট, Seatbelt প্রোফাইল, কনটেইনার স্যান্ডবক্স এবং প্রক্সি নেটওয়ার্কিং।',
      },
      {
        icon: 'book',
        title: 'রেফারেন্স',
        tag: 'তালিকা',
        to: '/reference/cli',
        description: 'CLI ফ্ল্যাগ, সেটিংস, টুলস, ফরম্যাট, স্কিমা, বিল্ড পাইপলাইন এবং রিলিজ।',
      },
      {
        icon: 'refresh',
        title: 'অবদান',
        tag: 'অংশ নিন',
        to: '/contributing/development',
        description: 'সোর্স থেকে বিল্ড করুন, টেস্ট চালান এবং ডকুমেন্টেশন সাইট রক্ষণাবেক্ষণ করুন।',
      },
      {
        icon: 'cloud',
        title: 'GitHub রিলিজ',
        tag: 'বহিঃস্থ',
        href: 'https://github.com/eshanized/M31A/releases',
        description: 'প্রকাশিত বাইনারি, টারবল এবং সম্পূর্ণ রিলিজ নোট।',
      },
    ],
  },
  hi: {
    readMore: 'और पढ़ें',
    openLink: 'लिंक खोलें',
    items: [
      {
        icon: 'terminal',
        title: 'शुरुआत करें',
        tag: 'यहाँ से शुरू',
        to: '/getting-started/installation',
        description: 'M31A इंस्टॉल करें, NVIDIA NIM से प्रमाणीकरण करें और पहला सेशन पूरा करें।',
      },
      {
        icon: 'layers',
        title: 'अवधारणाएं',
        tag: 'समझें',
        to: '/concepts',
        description: 'एजेंट लूप, कॉन्टेक्स्ट लाइफसाइकिल, टूल्स, पॉलिसी, सेशन और मॉडल रिज़ॉल्यूशन।',
      },
      {
        icon: 'branch',
        title: 'ट्यूटोरियल',
        tag: 'बनाएं',
        to: '/tutorials',
        description: 'स्किल्स, हुक्स, MCP सर्वर, एक्सटेंशन, वर्कट्री वर्कफ़्लो और CI जॉब्स बनाएं।',
      },
      {
        icon: 'zap',
        title: 'उपयोगकर्ता गाइड',
        tag: 'उपयोग',
        to: '/guides/slash-commands',
        description: 'स्लैश कमांड, कीबाइंडिंग्स, कॉन्फ़िगरेशन, अप्रूवल मोड, टूल्स और हेडलेस आउटपुट।',
      },
      {
        icon: 'shield',
        title: 'सुरक्षा',
        tag: 'सुरक्षित रखें',
        to: '/guides/sandboxing',
        description: 'वर्कस्पेस ट्रस्ट, Seatbelt प्रोफाइल, कंटेनर सैंडबॉक्स और प्रॉक्सी नेटवर्किंग।',
      },
      {
        icon: 'book',
        title: 'संदर्भ',
        tag: 'खोजें',
        to: '/reference/cli',
        description: 'CLI फ्लैग, सेटिंग्स, टूल्स, फॉर्मेट, स्कीमा, बिल्ड पाइपलाइन और रिलीज़।',
      },
      {
        icon: 'refresh',
        title: 'योगदान',
        tag: 'सहयोग करें',
        to: '/contributing/development',
        description: 'सोर्स से बिल्ड करें, टेस्ट मैट्रिक्स चलाएं और यह दस्तावेज़ साइट बनाए रखें।',
      },
      {
        icon: 'cloud',
        title: 'GitHub रिलीज़',
        tag: 'बाहरी',
        href: 'https://github.com/eshanized/M31A/releases',
        description: 'प्रकाशित बाइनरी, टारबॉल और पूर्ण रिलीज़ नोट्स।',
      },
    ],
  },
}

const current = computed(() => localizedCopy[locale.value] ?? localizedCopy.en)
</script>

<template>
  <div class="m31-doc-cards not-prose">
    <template v-for="item in current.items" :key="item.title">
      <a
        v-if="item.href"
        class="m31-doc-card"
        :href="item.href"
        target="_blank"
        rel="noopener noreferrer"
      >
        <span class="m31-doc-card-icon">
          <svg
            width="22"
            height="22"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path :d="paths[item.icon]" />
          </svg>
        </span>
        <span class="m31-doc-card-tag">{{ item.tag }}</span>
        <h3>{{ item.title }}</h3>
        <p>{{ item.description }}</p>
        <span class="m31-doc-card-more">{{ current.openLink }} →</span>
      </a>
      <NuxtLink
        v-else
        class="m31-doc-card"
        :to="localePath(item.to!)"
      >
        <span class="m31-doc-card-icon">
          <svg
            width="22"
            height="22"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path :d="paths[item.icon]" />
          </svg>
        </span>
        <span class="m31-doc-card-tag">{{ item.tag }}</span>
        <h3>{{ item.title }}</h3>
        <p>{{ item.description }}</p>
        <span class="m31-doc-card-more">{{ current.readMore }} →</span>
      </NuxtLink>
    </template>
  </div>
</template>
