<script setup>
import {useData, withBase} from 'vitepress';

const {localeIndex} = useData();
const localePath = path =>
  withBase(localeIndex.value === 'root' ? path : `/${localeIndex.value}${path}`);

const paths = {
  terminal: 'M4 17l6-6-6-6M12 17h8',
  layers: 'M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5',
  branch: 'M6 3a3 3 0 100 6 3 3 0 000-6zM18 15a3 3 0 100 6 3 3 0 000-6zM6 9v6a3 3 0 003 3h6',
  zap: 'M13 2L3 14h9l-1 8 10-12h-9l1-8z',
  shield: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z',
  book: 'M4 19.5A2.5 2.5 0 016.5 17H20M6.5 2H20v20H6.5A2.5 2.5 0 014 19.5v-15A2.5 2.5 0 016.5 2z',
  refresh: 'M21 12a9 9 0 11-3-6.7L21 8M21 3v5h-5',
  cloud: 'M18 10h-1.3A8 8 0 109 20h9a5 5 0 000-10z',
};

const items = [
  {
    icon: 'terminal',
    title: 'Getting started',
    tag: 'Start here',
    to: '/docs/getting-started/installation',
    description: 'Install M31A, authenticate with NVIDIA NIM, and finish a first session.',
  },
  {
    icon: 'layers',
    title: 'Concepts',
    tag: 'Understand',
    to: '/docs/concepts/',
    description: 'The agent loop, context lifecycle, tools, policies, sessions, and model resolution.',
  },
  {
    icon: 'branch',
    title: 'Tutorials',
    tag: 'Build',
    to: '/docs/tutorials/',
    description: 'Create skills, hooks, MCP servers, extensions, worktree workflows, and CI jobs.',
  },
  {
    icon: 'zap',
    title: 'User guide',
    tag: 'Use',
    to: '/docs/guides/slash-commands',
    description: 'Slash commands, keybindings, configuration, approval modes, tools, and headless output.',
  },
  {
    icon: 'shield',
    title: 'Security',
    tag: 'Protect',
    to: '/docs/guides/sandboxing',
    description: 'Workspace trust, Seatbelt profiles, container sandboxes, and proxied networking.',
  },
  {
    icon: 'book',
    title: 'Reference',
    tag: 'Look up',
    to: '/docs/reference/cli',
    description: 'CLI flags, settings, tools, formats, schemas, build pipeline, and releases.',
  },
  {
    icon: 'refresh',
    title: 'Contributing',
    tag: 'Contribute',
    to: '/docs/contributing/development',
    description: 'Build from source, run the test matrix, and maintain this documentation site.',
  },
  {
    icon: 'cloud',
    title: 'GitHub releases',
    tag: 'External',
    href: 'https://github.com/eshanized/M31A/releases',
    description: 'Published binaries, tarballs, and full release notes.',
  },
];
</script>

<template>
  <div class="m31-doc-cards">
    <a
      v-for="item in items"
      :key="item.title"
      class="m31-doc-card"
      :href="item.href || localePath(item.to)">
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
          aria-hidden="true">
          <path :d="paths[item.icon]" />
        </svg>
      </span>
      <span class="m31-doc-card-tag">{{ item.tag }}</span>
      <h3>{{ item.title }}</h3>
      <p>{{ item.description }}</p>
      <span class="m31-doc-card-more">{{ item.href ? 'Open link' : 'Read more' }} →</span>
    </a>
  </div>
</template>
