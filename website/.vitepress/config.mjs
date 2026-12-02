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
  ]),
  group('User guide', [
    ['Slash commands', 'guides/slash-commands'],
    ['Keybindings', 'guides/keybindings'],
    ['Configuration', 'guides/configuration'],
    ['Approval modes', 'guides/approval-modes'],
    ['Built-in tools', 'guides/tools'],
    ['Sessions and context', 'guides/sessions-and-context'],
    ['Git worktrees', 'guides/worktrees'],
    ['Headless mode', 'guides/headless-mode'],
    ['Best practices', 'guides/best-practices'],
  ]),
  group('Extending M31A', [
    ['MCP', 'guides/mcp'],
    ['Skills', 'guides/skills'],
    ['Hooks', 'guides/hooks'],
    ['Extensions', 'guides/extensions'],
    ['ACP', 'guides/acp'],
    ['Hub and scheduling', 'guides/hub-and-scheduling'],
    ['Connectors', 'guides/connectors'],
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

// Localize grouped items and standalone sidebar links. Some entries
// (such as Troubleshooting) are links rather than groups.
const localizeSidebar = (localePrefix) =>
  sidebar.map((entry) => {
    const localized = {...entry};
    if (Array.isArray(entry.items)) {
      localized.items = entry.items.map((item) => ({
        ...item,
        link: item.link.replace(/^\/docs\//, `${localePrefix}/docs/`),
      }));
    }
    if (typeof entry.link === 'string') {
      localized.link = entry.link.replace(/^\/docs\//, `${localePrefix}/docs/`);
    }
    return localized;
  });
const sidebarHi = localizeSidebar('/hi');
const sidebarBn = localizeSidebar('/bn');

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
          copyright: 'কপিরাইট © ২০২৬ এশান রায় · MIT লাইসেন্স',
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
