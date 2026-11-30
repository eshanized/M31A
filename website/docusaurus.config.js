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
      attributes: {
        name: 'theme-color',
        content: '#8650ed',
      },
    },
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
            label: 'Documentation',
          },
          {to: '/docs/intro', label: 'Overview', position: 'left'},
          {
            to: '/docs/reference/cli',
            label: 'CLI Reference',
            position: 'left',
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
            title: 'Docs',
            items: [
              {label: 'Overview', to: '/docs/intro'},
              {
                label: 'Installation',
                to: '/docs/getting-started/installation',
              },
              {label: 'CLI reference', to: '/docs/reference/cli'},
              {label: 'FAQ', to: '/docs/reference/faq'},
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
            ],
          },
          {
            title: 'More',
            items: [
              {
                label: 'Releases',
                href: `https://github.com/${orgName}/${repoName}/releases`,
              },
              {
                label: 'npm package',
                href: 'https://www.npmjs.com/package/m31a',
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
