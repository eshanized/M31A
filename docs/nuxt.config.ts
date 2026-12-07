export default defineNuxtConfig({
  modules: ['@nuxtjs/i18n'],
  telemetry: false,
  site: {
    name: 'M31A',
    url: 'https://eshanized.is-a.dev',
  },
  image: {
    provider: 'none',
  },
  app: {
    baseURL: '/M31A/',
    head: {
      meta: [
        { name: 'theme-color', content: '#8ccf7e' },
      ],
      link: [
        { rel: 'icon', type: 'image/svg+xml', href: '/M31A/img/favicon.svg' },
        { rel: 'preconnect', href: 'https://fonts.googleapis.com' },
        {
          rel: 'preconnect',
          href: 'https://fonts.gstatic.com',
          crossorigin: '',
        },
        {
          rel: 'stylesheet',
          href: 'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;500;600&family=Noto+Sans+Bengali:wght@400;500;600;700&family=Noto+Sans+Devanagari:wght@400;500;600;700&display=swap',
        },
      ],
    },
  },
  robots: {
    robotsTxt: false,
  },
  mcp: {
    enabled: false,
  },
  i18n: {
    defaultLocale: 'en',
    locales: [
      { code: 'en', language: 'en-US', name: 'English' },
      { code: 'bn', language: 'bn-BD', name: 'বাংলা' },
      { code: 'hi', language: 'hi-IN', name: 'हिन्दी' },
    ],
  },
})
