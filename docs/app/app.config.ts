export default defineAppConfig({
  docus: {
    locale: 'en',
    colorMode: '',
  },
  seo: {
    title: 'M31A — Agentic coding terminal',
    titleTemplate: '%s · M31A',
    description:
      'An open-source, MIT-licensed agentic coding terminal powered by NVIDIA NIM. Terminal-first, extensible, and safe by default.',
  },
  header: {
    title: 'M31A',
    logo: {
      light: '/M31A/img/logo.svg',
      dark: '/M31A/img/logo.svg',
      alt: 'M31A logo',
    },
  },
  github: {
    url: 'https://github.com/eshanized/M31A',
    branch: 'master',
    rootDir: 'docs',
  },
  socials: {
    github: 'https://github.com/eshanized/M31A',
  },
  toc: {
    title: 'On this page',
    bottom: {
      title: 'Resources',
      links: [
        {
          icon: 'i-lucide-tag',
          label: 'GitHub Releases',
          to: 'https://github.com/eshanized/M31A/releases',
          target: '_blank',
        },
        {
          icon: 'i-lucide-bug',
          label: 'Report an issue',
          to: 'https://github.com/eshanized/M31A/issues/new/choose',
          target: '_blank',
        },
      ],
    },
  },
  ui: {
    colors: {
      primary: 'violet',
      neutral: 'zinc',
    },
  },
})
