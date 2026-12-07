import {defineConfig} from 'vitepress';

const site = 'https://eshanized.is-a.dev/M31A/';
const repo = 'https://github.com/eshanized/M31A';

/** Build a sidebar group from [label, route] pairs. */
const group = (text, items, collapsed = true) => ({
  text,
  collapsed,
  items: items.map(([label, link]) => ({text: label, link: `/docs/${link}`})),
});

const sidebar = [
  group('Overview', [
    ['Documentation home', ''],
    ['About M31A', 'intro'],
  ]),
  group('Getting started', [
    ['Installation', 'getting-started/installation'],
    ['Authentication', 'getting-started/authentication'],
    ['Quickstart', 'getting-started/quickstart'],
  ]),
  group('Concepts', [
    ['Concept map', 'concepts/'],
    ['Agent loop', 'concepts/agent-loop'],
    ['Context lifecycle', 'concepts/context-lifecycle'],
    ['Tool execution', 'concepts/tool-execution'],
    ['Policy evaluation', 'concepts/policy-evaluation'],
    ['Session storage', 'concepts/session-storage'],
    ['Extension model', 'concepts/extension-model'],
    ['Model resolution', 'concepts/model-resolution'],
  ]),
  group('Tutorials', [
    ['Tutorial index', 'tutorials/'],
    ['Automated code review', 'tutorials/code-review'],
    ['Custom MCP server', 'tutorials/custom-mcp-server'],
    ['Custom skill', 'tutorials/custom-skill'],
    ['Custom hook', 'tutorials/custom-hook'],
    ['Custom extension', 'tutorials/custom-extension'],
    ['Headless in CI', 'tutorials/headless-ci'],
    ['Parallel worktrees', 'tutorials/parallel-worktrees'],
    ['Custom provider', 'tutorials/custom-provider'],
    ['Sandbox hardening', 'tutorials/sandbox-hardening'],
    ['Remote control via Telegram', 'tutorials/telegram-remote-assistant'],
  ]),
  group('User guide', [
    ['Guides overview', 'guides/'],
    ['Slash commands', 'guides/slash-commands'],
    ['Keybindings', 'guides/keybindings'],
    ['Configuration', 'guides/configuration'],
    ['Approval modes', 'guides/approval-modes'],
    ['Built-in tools', 'guides/tools'],
    ['Sessions and context', 'guides/sessions-and-context'],
    ['Git worktrees', 'guides/worktrees'],
    ['Headless mode', 'guides/headless-mode'],
    ['Best practices', 'guides/best-practices'],
    ['Impact Analysis', 'guides/impact-analysis'],
    ['Voice mode', 'guides/voice-mode'],
    ['Browser Agent', 'guides/browser-agent'],
    ['Retries and rate limits', 'guides/retry-and-rate-limits'],
    ['M31A DevTools inspector', 'guides/devtools'],
    ['Agents and teams', 'guides/agents-and-teams'],
    ['Task tracker', 'guides/task-tracker'],
  ]),
  group('Extending M31A', [
    ['MCP', 'guides/mcp'],
    ['Skills', 'guides/skills'],
    ['Hooks', 'guides/hooks'],
    ['Extensions', 'guides/extensions'],
    ['ACP', 'guides/acp'],
    ['Hub and scheduling', 'guides/hub-and-scheduling'],
    ['Connectors', 'guides/connectors'],
    ['Telegram Remote Assistant', 'integrations/telegram-remote-assistant'],
    ['VS Code companion', 'guides/vscode-extension'],
  ]),
  group('Security', [['Sandboxing and trust', 'guides/sandboxing']]),
  group('Reference', [
    ['CLI', 'reference/cli'],
    ['Tools', 'reference/tools'],
    ['Settings', 'reference/settings'],
    ['Environment variables', 'reference/environment-variables'],
    ['Hook events', 'reference/hook-events'],
    ['Policy format', 'reference/policy-format'],
    ['Session format', 'reference/session-format'],
    ['Extension manifest', 'reference/extension-manifest'],
    ['Output formats', 'reference/output-formats'],
    ['Model configs', 'reference/model-configs'],
    ['MCP config', 'reference/mcp-config'],
    ['Build system', 'reference/build-system'],
    ['Telemetry', 'reference/telemetry'],
    ['Architecture', 'reference/architecture'],
    ['Releases', 'reference/releases'],
    ['Glossary', 'reference/glossary'],
    ['Runbook', 'reference/runbook'],
    ['FAQ', 'reference/faq'],
  ]),
  group('Contributing', [
    ['Development', 'contributing/development'],
    ['Testing', 'contributing/testing'],
    ['Documentation', 'contributing/documentation'],
    ['Security', 'contributing/security'],
  ]),
  {text: 'Troubleshooting', link: '/docs/guides/troubleshooting'},
];

// Translate both sidebar group headings and individual page labels.
const sidebarTranslations = {
  hi: {
    'Overview': 'परिचय', 'Documentation home': 'दस्तावेज़ होम', 'About M31A': 'M31A के बारे में',
    'Getting started': 'शुरुआत करें', 'Installation': 'इंस्टॉलेशन', 'Authentication': 'प्रमाणीकरण', 'Quickstart': 'त्वरित शुरुआत',
    'Concepts': 'अवधारणाएं', 'Concept map': 'अवधारणा मानचित्र', 'Agent loop': 'एजेंट चक्र', 'Context lifecycle': 'कॉन्टेक्स्ट जीवनचक्र',
    'Tool execution': 'टूल निष्पादन', 'Policy evaluation': 'पॉलिसी मूल्यांकन', 'Session storage': 'सेशन संग्रहण', 'Extension model': 'एक्सटेंशन मॉडल', 'Model resolution': 'मॉडल चयन',
    'Tutorials': 'ट्यूटोरियल', 'Tutorial index': 'ट्यूटोरियल सूची', 'Automated code review': 'स्वचालित कोड समीक्षा',
    'Custom MCP server': 'कस्टम MCP सर्वर', 'Custom skill': 'कस्टम स्किल', 'Custom hook': 'कस्टम हुक', 'Custom extension': 'कस्टम एक्सटेंशन',
    'Headless in CI': 'CI में हेडलेस मोड', 'Parallel worktrees': 'पैरेलल वर्कट्री', 'Custom provider': 'कस्टम प्रोवाइडर', 'Sandbox hardening': 'सैंडबॉक्स सुरक्षा', 'Remote control via Telegram': 'Telegram से रिमोट कंट्रोल',
    'User guide': 'उपयोगकर्ता गाइड', 'Guides overview': 'सभी गाइड', 'Slash commands': 'स्लैश कमांड', 'Keybindings': 'कीबाइंडिंग',
    'Configuration': 'कॉन्फ़िगरेशन', 'Approval modes': 'अप्रूवल मोड', 'Built-in tools': 'बिल्ट-इन टूल्स', 'Sessions and context': 'सेशन और कॉन्टेक्स्ट',
    'Git worktrees': 'Git वर्कट्री', 'Headless mode': 'हेडलेस मोड', 'Best practices': 'सर्वोत्तम तरीके', 'Impact Analysis': 'इम्पैक्ट विश्लेषण',
    'Voice mode': 'वॉइस मोड', 'Browser Agent': 'ब्राउज़र एजेंट', 'Retries and rate limits': 'रीट्राई और रेट लिमिट', 'M31A DevTools inspector': 'M31A DevTools निरीक्षक',
    'Agents and teams': 'एजेंट और टीमें', 'Task tracker': 'टास्क ट्रैकर', 'Extending M31A': 'M31A का विस्तार',
    'MCP': 'MCP', 'Skills': 'स्किल्स', 'Hooks': 'हुक्स', 'Extensions': 'एक्सटेंशन्स', 'ACP': 'ACP',
    'Hub and scheduling': 'हब और शेड्यूलिंग', 'Connectors': 'कनेक्टर्स', 'Telegram Remote Assistant': 'Telegram रिमोट असिस्टेंट', 'VS Code companion': 'VS Code सहयोगी',
    'Security': 'सुरक्षा', 'Sandboxing and trust': 'सैंडबॉक्स और भरोसा', 'Reference': 'संदर्भ',
    'CLI': 'CLI', 'Tools': 'टूल्स', 'Settings': 'सेटिंग्स', 'Environment variables': 'एनवायरनमेंट वैरिएबल्स',
    'Hook events': 'हुक इवेंट्स', 'Policy format': 'पॉलिसी प्रारूप', 'Session format': 'सेशन प्रारूप',
    'Extension manifest': 'एक्सटेंशन मेनिफेस्ट', 'Output formats': 'आउटपुट प्रारूप', 'Model configs': 'मॉडल कॉन्फ़िगरेशन',
    'MCP config': 'MCP कॉन्फ़िगरेशन', 'Build system': 'बिल्ड सिस्टम', 'Telemetry': 'टेलीमेट्री',
    'Architecture': 'आर्किटेक्चर', 'Releases': 'रिलीज़', 'Glossary': 'शब्दावली', 'Runbook': 'रनबुक', 'FAQ': 'अक्सर पूछे जाने वाले प्रश्न',
    'Contributing': 'योगदान', 'Development': 'डेवलपमेंट', 'Testing': 'परीक्षण', 'Documentation': 'दस्तावेज़ीकरण',
    'Troubleshooting': 'समस्या निवारण'
  },
  bn: {
    'Overview': 'পরিচিতি', 'Documentation home': 'ডকুমেন্টেশন হোম', 'About M31A': 'M31A সম্পর্কে',
    'Getting started': 'শুরু করুন', 'Installation': 'ইনস্টলেশন', 'Authentication': 'প্রমাণীকরণ', 'Quickstart': 'দ্রুত শুরু',
    'Concepts': 'ধারণা', 'Concept map': 'ধারণার মানচিত্র', 'Agent loop': 'এজেন্ট লুপ', 'Context lifecycle': 'কনটেক্সট জীবনচক্র',
    'Tool execution': 'টুল এক্সিকিউশন', 'Policy evaluation': 'পলিসি মূল্যায়ন', 'Session storage': 'সেশন সংরক্ষণ', 'Extension model': 'এক্সটেনশন মডেল', 'Model resolution': 'মডেল নির্ধারণ',
    'Tutorials': 'টিউটোরিয়াল', 'Tutorial index': 'টিউটোরিয়াল সূচি', 'Automated code review': 'স্বয়ংক্রিয় কোড রিভিউ',
    'Custom MCP server': 'কাস্টম MCP সার্ভার', 'Custom skill': 'কাস্টম স্কিল', 'Custom hook': 'কাস্টম হুক', 'Custom extension': 'কাস্টম এক্সটেনশন',
    'Headless in CI': 'CI-তে হেডলেস', 'Parallel worktrees': 'সমান্তরাল ওয়ার্কট্রি', 'Custom provider': 'কাস্টম প্রোভাইডার', 'Sandbox hardening': 'স্যান্ডবক্স সুরক্ষা', 'Remote control via Telegram': 'Telegram দিয়ে রিমোট কন্ট্রোল',
    'User guide': 'ব্যবহারকারী গাইড', 'Guides overview': 'সব গাইড', 'Slash commands': 'স্ল্যাশ কমান্ড', 'Keybindings': 'কীবাইন্ডিং',
    'Configuration': 'কনফিগারেশন', 'Approval modes': 'অনুমোদন মোড', 'Built-in tools': 'বিল্ট-ইন টুল', 'Sessions and context': 'সেশন ও কনটেক্সট',
    'Git worktrees': 'Git ওয়ার্কট্রি', 'Headless mode': 'হেডলেস মোড', 'Best practices': 'সেরা অনুশীলন', 'Impact Analysis': 'ইমপ্যাক্ট অ্যানালাইসিস',
    'Voice mode': 'ভয়েস মোড', 'Browser Agent': 'ব্রাউজার এজেন্ট', 'Retries and rate limits': 'রিট্রাই ও রেট লিমিট', 'M31A DevTools inspector': 'M31A DevTools ইন্সপেক্টর',
    'Agents and teams': 'এজেন্ট ও টিম', 'Task tracker': 'টাস্ক ট্র্যাকার', 'Extending M31A': 'M31A সম্প্রসারণ',
    'MCP': 'MCP', 'Skills': 'স্কিল', 'Hooks': 'হুক', 'Extensions': 'এক্সটেনশন', 'ACP': 'ACP',
    'Hub and scheduling': 'হাব ও সময়সূচি', 'Connectors': 'কানেক্টর', 'Telegram Remote Assistant': 'Telegram রিমোট অ্যাসিস্ট্যান্ট', 'VS Code companion': 'VS Code সহযোগী',
    'Security': 'নিরাপত্তা', 'Sandboxing and trust': 'স্যান্ডবক্স ও বিশ্বাস', 'Reference': 'রেফারেন্স',
    'CLI': 'CLI', 'Tools': 'টুল', 'Settings': 'সেটিংস', 'Environment variables': 'এনভায়রনমেন্ট ভেরিয়েবল',
    'Hook events': 'হুক ইভেন্ট', 'Policy format': 'পলিসি ফরম্যাট', 'Session format': 'সেশন ফরম্যাট',
    'Extension manifest': 'এক্সটেনশন ম্যানিফেস্ট', 'Output formats': 'আউটপুট ফরম্যাট', 'Model configs': 'মডেল কনফিগারেশন',
    'MCP config': 'MCP কনফিগারেশন', 'Build system': 'বিল্ড সিস্টেম', 'Telemetry': 'টেলিমেট্রি',
    'Architecture': 'আর্কিটেকচার', 'Releases': 'রিলিজ', 'Glossary': 'শব্দকোষ', 'Runbook': 'রানবুক', 'FAQ': 'সাধারণ জিজ্ঞাসা',
    'Contributing': 'অবদান', 'Development': 'ডেভেলপমেন্ট', 'Testing': 'পরীক্ষা', 'Documentation': 'ডকুমেন্টেশন',
    'Troubleshooting': 'সমস্যা সমাধান'
  }
};

const localizeSidebar = (localePrefix, labels) =>
  sidebar.map((entry) => {
    const localized = {...entry, text: labels[entry.text] ?? entry.text};
    if (Array.isArray(entry.items)) {
      localized.items = entry.items.map((item) => ({
        ...item,
        text: labels[item.text] ?? item.text,
        link: item.link.replace(/^\/docs\//, localePrefix + '/docs/'),
      }));
    }
    if (typeof entry.link === 'string') {
      localized.link = entry.link.replace(/^\/docs\//, localePrefix + '/docs/');
    }
    return localized;
  });
const sidebarHi = localizeSidebar('/hi', sidebarTranslations.hi);
const sidebarBn = localizeSidebar('/bn', sidebarTranslations.bn);

export default defineConfig({
  title: 'M31A Docs',
  description:
    'Documentation for M31A, the open-source agentic coding terminal powered by NVIDIA NIM.',
  lang: 'en-US',
  base: '/M31A/',
  cleanUrls: true,
  appearance: 'dark',
  lastUpdated: true,
  srcExclude: ['README.md', '**/README.md'],

  locales: {
    root: {
      label: 'English',
      lang: 'en-US',
      title: 'M31A Docs',
      description: 'Documentation for M31A, the open-source agentic coding terminal powered by NVIDIA NIM.',
      themeConfig: {
        nav: [
          {text: 'Docs', link: '/docs/', activeMatch: '^/docs/'},
          {
            text: 'Learn',
            items: [
              {text: 'Concepts', link: '/docs/concepts/'},
              {text: 'Tutorials', link: '/docs/tutorials/'},
              {text: 'Architecture', link: '/docs/reference/architecture'},
            ],
          },
          {text: 'Reference', link: '/docs/reference/cli'},
          {text: 'Help', link: '/docs/guides/troubleshooting'},
          {text: 'Releases', link: '/docs/reference/releases'},
          {text: 'GitHub', link: repo},
        ],
        sidebar,
        editLink: {
          pattern: `${repo}/edit/master/website/:path`,
          text: 'Edit this page on GitHub',
        },
        lastUpdatedText: 'Last updated',
        footer: {
          message: 'Built with VitePress. Powered by NVIDIA NIM.',
          copyright: 'Copyright © 2026 Eshan Roy · MIT License',
          links: [
            {text: 'npm', link: 'https://www.npmjs.com/package/m31a'},
            {text: 'Issues', link: `${repo}/issues`},
            {text: 'License', link: `${repo}/blob/master/LICENSE`},
          ],
        },
        socialLinks: [{icon: 'github', link: repo}],
        outline: {level: [2, 3], label: 'On this page'},
        docFooter: {prev: 'Previous', next: 'Next'},
      },
    },
    hi: {
      label: 'हिन्दी',
      lang: 'hi-IN',
      title: 'M31A दस्तावेज़',
      description: 'NVIDIA NIM द्वारा संचालित ओपन-सोर्स एजेंटिक कोडिंग टर्मिनल M31A का दस्तावेज़।',
      link: '/hi/',
      themeConfig: {
        nav: [
          {text: 'दस्तावेज़', link: '/hi/docs/', activeMatch: '^/hi/docs/'},
          {
            text: 'सीखें',
            items: [
              {text: 'अवधारणाएं', link: '/hi/docs/concepts/'},
              {text: 'ट्यूटोरियल', link: '/hi/docs/tutorials/'},
              {text: 'आर्किटेक्चर', link: '/hi/docs/reference/architecture'},
            ],
          },
          {text: 'संदर्भ', link: '/hi/docs/reference/cli'},
          {text: 'सहायता', link: '/hi/docs/guides/troubleshooting'},
          {text: 'रिलीज़', link: '/hi/docs/reference/releases'},
          {text: 'GitHub', link: repo},
        ],
        sidebar: sidebarHi,
        editLink: {
          pattern: `${repo}/edit/master/website/:path`,
          text: 'GitHub पर इस पृष्ठ को संपादित करें',
        },
        lastUpdatedText: 'अंतिम अद्यतन',
        footer: {
          message: 'VitePress के साथ निर्मित। NVIDIA NIM द्वारा संचालित।',
          copyright: 'कॉपीराइट © 2026 एशान रॉय · MIT लाइसेंस',
          links: [
            {text: 'npm', link: 'https://www.npmjs.com/package/m31a'},
            {text: 'समस्याएं', link: `${repo}/issues`},
            {text: 'लाइसेंस', link: `${repo}/blob/master/LICENSE`},
          ],
        },
        socialLinks: [{icon: 'github', link: repo}],
        outline: {level: [2, 3], label: 'इस पृष्ठ पर'},
        docFooter: {prev: 'पिछला', next: 'अगला'},
      },
    },
    bn: {
      label: 'বাংলা',
      lang: 'bn-BD',
      title: 'M31A ডকুমেন্টেশন',
      description: 'NVIDIA NIM দ্বারা চালিত ওপেন-সোর্স এজেন্টিক কোডিং টার্মিনাল M31A-এর ডকুমেন্টেশন।',
      link: '/bn/',
      themeConfig: {
        nav: [
          {text: 'ডকুমেন্টেশন', link: '/bn/docs/', activeMatch: '^/bn/docs/'},
          {
            text: 'শিখুন',
            items: [
              {text: 'কনসেপ্ট', link: '/bn/docs/concepts/'},
              {text: 'টিউটোরিয়াল', link: '/bn/docs/tutorials/'},
              {text: 'আর্কিটেকচার', link: '/bn/docs/reference/architecture'},
            ],
          },
          {text: 'রেফারেন্স', link: '/bn/docs/reference/cli'},
          {text: 'সহায়তা', link: '/bn/docs/guides/troubleshooting'},
          {text: 'রিলিজ', link: '/bn/docs/reference/releases'},
          {text: 'GitHub', link: repo},
        ],
        sidebar: sidebarBn,
        editLink: {
          pattern: `${repo}/edit/master/website/:path`,
          text: 'GitHub-এ এই পৃষ্ঠাটি সম্পাদনা করুন',
        },
        lastUpdatedText: 'শেষ আপডেট',
        footer: {
          message: 'VitePress দিয়ে তৈরি। NVIDIA NIM দ্বারা চালিত।',
          copyright: 'কপিরাইট © ২০২৬ ঈশান রায় · MIT লাইসেন্স',
          links: [
            {text: 'npm', link: 'https://www.npmjs.com/package/m31a'},
            {text: 'সমস্যা', link: `${repo}/issues`},
            {text: 'লাইসেন্স', link: `${repo}/blob/master/LICENSE`},
          ],
        },
        socialLinks: [{icon: 'github', link: repo}],
        outline: {level: [2, 3], label: 'এই পৃষ্ঠায়'},
        docFooter: {prev: 'পূর্বের', next: 'পরবর্তী'},
      },
    },
  },

  head: [
    ['link', {rel: 'icon', href: '/M31A/img/favicon.svg'}],
    ['meta', {name: 'theme-color', content: '#8650ed'}],
    [
      'link',
      {rel: 'preconnect', href: 'https://fonts.googleapis.com'},
    ],
    [
      'link',
      {rel: 'preconnect', href: 'https://fonts.gstatic.com', crossorigin: ''},
    ],
    [
      'link',
      {
        rel: 'stylesheet',
        href: 'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;500;600&family=Noto+Sans+Bengali:wght@400;500;600;700;800&family=Noto+Sans+Devanagari:wght@400;500;600;700;800&display=swap',
      },
    ],
  ],

  themeConfig: {
    search: {
      provider: 'local',
      options: {
        miniSearch: {
          searchOptions: {fuzzy: 0.25, prefix: true, boost: {title: 5, text: 2}},
        },
      },
    },
    nav: [
      {text: 'Docs', link: '/docs/', activeMatch: '^/docs/'},
      {
        text: 'Learn',
        items: [
          {text: 'Concepts', link: '/docs/concepts/'},
          {text: 'Tutorials', link: '/docs/tutorials/'},
          {text: 'Architecture', link: '/docs/reference/architecture'},
        ],
      },
      {text: 'Reference', link: '/docs/reference/cli'},
      {text: 'Help', link: '/docs/guides/troubleshooting'},
      {text: 'Releases', link: '/docs/reference/releases'},
      {text: 'GitHub', link: repo},
    ],
    sidebar,
    editLink: {
      pattern: `${repo}/edit/master/website/:path`,
      text: 'Edit this page on GitHub',
    },
    lastUpdatedText: 'Last updated',
    footer: {
      message: 'Built with VitePress. Powered by NVIDIA NIM.',
      copyright: 'Copyright © 2026 Eshan Roy · MIT License',
      links: [
        {text: 'npm', link: 'https://www.npmjs.com/package/m31a'},
        {text: 'Issues', link: `${repo}/issues`},
        {text: 'License', link: `${repo}/blob/master/LICENSE`},
      ],
    },
    socialLinks: [{icon: 'github', link: repo}],
    outline: {level: [2, 3], label: 'On this page'},
    docFooter: {prev: 'Previous', next: 'Next'},
  },

  transformPageData(pageData) {
    const route = pageData.relativePath
      .replace(/index\.md$/, '')
      .replace(/\.md$/, '');
    const canonical = `${site}${route}`;
    pageData.frontmatter.head ??= [];
    pageData.frontmatter.head.push(['link', {rel: 'canonical', href: canonical}]);
  },
});
