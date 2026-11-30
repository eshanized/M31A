// @ts-check
// Docusaurus configuration for the M31A documentation site.
// See https://docusaurus.io/docs/configuration for all available options.

import {themes as prismThemes} from 'prism-react-renderer';

const orgName = 'eshanized';
const repoName = 'M31A';

/** @type {import('@docusaurus/types').Config} */
const config = {
  title: 'M31A Docs',
  tagline: 'An open-source, agentic coding terminal powered by NVIDIA NIM',
  favicon: 'img/favicon.svg',

  // GitHub Pages project site. The repository's Pages configuration redirects
  // the github.io URL to this custom domain, so canonical URLs use it.
  url: 'https://eshanized.is-a.dev',
  baseUrl: `/${repoName}/`,
  trailingSlash: false,
  organizationName: orgName,
  projectName: repoName,
  deploymentBranch: 'gh-pages',

  onBrokenLinks: 'throw',

  markdown: {
    hooks: {
      onBrokenMarkdownLinks: 'warn',
    },
  },

  i18n: {
    defaultLocale: 'en',
    locales: ['en'],
  },

  headTags: [
    {
      tagName: 'meta',
      attributes: {name: 'theme-color', content: '#8650ed'},
    },
    {
      tagName: 'meta',
      attributes: {
        name: 'description',
        content:
          'Documentation for M31A, the open-source agentic coding terminal powered by NVIDIA NIM: installation, guides, concepts, tutorials, and reference.',
      },
    },
    {
      tagName: 'link',
      attributes: {rel: 'preconnect', href: 'https://fonts.googleapis.com'},
    },
    {
      tagName: 'link',
      attributes: {
        rel: 'preconnect',
        href: 'https://fonts.gstatic.com',
        crossorigin: 'anonymous',
      },
    },
  ],

  plugins: [
    [
      'docusaurus-plugin-search-local',
      {
        hashed: true,
        indexDocs: true,
        indexBlog: false,
        indexPages: true,
        docsRouteBasePath: '/docs',
        removeDefaultStopWordFilter: true,
        searchResultLimits: 8,
      },
    ],
  ],

  presets: [
    [
      'classic',
      /** @type {import('@docusaurus/preset-classic').Options} */
      ({
        docs: {
          path: 'docs',
          routeBasePath: 'docs',
          sidebarPath: './sidebars.js',
          editUrl: `https://github.com/${orgName}/${repoName}/edit/master/website/`,
          showLastUpdateAuthor: true,
          showLastUpdateTime: true,
        },
        blog: false,
        theme: {
          customCss: './src/css/custom.css',
        },
      }),
    ],
  ],

  themeConfig:
    /** @type {import('@docusaurus/preset-classic').ThemeConfig} */
    ({
      image: 'img/social-card.svg',
      colorMode: {
        defaultMode: 'dark',
        respectPrefersColorScheme: true,
      },
      navbar: {
        title: 'M31A',
        logo: {
          alt: 'M31A logo',
          src: 'img/logo.svg',
        },
        items: [
          {
            type: 'docSidebar',
            sidebarId: 'docs',
            position: 'left',
            label: 'Docs',
          },
          {
            type: 'dropdown',
            label: 'Learn',
            position: 'left',
            items: [
              {to: '/docs/concepts', label: 'Concepts'},
              {to: '/docs/tutorials', label: 'Tutorials'},
              {to: '/docs/reference/architecture', label: 'Architecture'},
            ],
          },
          {to: '/docs/reference/cli', label: 'Reference', position: 'left'},
          {to: '/docs/guides/troubleshooting', label: 'Help', position: 'left'},
          {type: 'search', position: 'right'},
          {
            to: '/docs/reference/releases',
            label: 'Releases',
            position: 'right',
          },
          {
            href: `https://github.com/${orgName}/${repoName}`,
            label: 'GitHub',
            position: 'right',
          },
          {
            href: 'https://www.npmjs.com/package/m31a',
            label: 'npm',
            position: 'right',
          },
        ],
      },
      footer: {
        style: 'dark',
        links: [
          {
            title: 'Get started',
            items: [
              {label: 'Overview', to: '/docs/intro'},
              {label: 'Installation', to: '/docs/getting-started/installation'},
              {label: 'Authentication', to: '/docs/getting-started/authentication'},
              {label: 'Quickstart', to: '/docs/getting-started/quickstart'},
            ],
          },
          {
            title: 'Learn',
            items: [
              {label: 'Concepts', to: '/docs/concepts'},
              {label: 'Tutorials', to: '/docs/tutorials'},
              {label: 'User guide', to: '/docs/guides/slash-commands'},
              {label: 'Sandboxing', to: '/docs/guides/sandboxing'},
            ],
          },
          {
            title: 'Reference',
            items: [
              {label: 'CLI', to: '/docs/reference/cli'},
              {label: 'Settings', to: '/docs/reference/settings'},
              {label: 'Tools', to: '/docs/reference/tools'},
              {label: 'Releases', to: '/docs/reference/releases'},
            ],
          },
          {
            title: 'Community',
            items: [
              {
                label: 'Issues',
                href: `https://github.com/${orgName}/${repoName}/issues`,
              },
              {
                label: 'Discussions',
                href: `https://github.com/${orgName}/${repoName}/discussions`,
              },
              {
                label: 'Contributing',
                to: '/docs/contributing/development',
              },
              {
                label: 'MIT License',
                href: `https://github.com/${orgName}/${repoName}/blob/master/LICENSE`,
              },
            ],
          },
        ],
        copyright: `Copyright © ${new Date().getFullYear()} Eshan Roy. Built with Docusaurus.`,
      },
      prism: {
        theme: prismThemes.github,
        darkTheme: prismThemes.dracula,
        additionalLanguages: [
          'bash',
          'json',
          'yaml',
          'toml',
          'docker',
          'python',
          'diff',
        ],
      },
    }),
};

export default config;
