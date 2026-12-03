<script setup>
import {ref} from 'vue';
import {useData, withBase} from 'vitepress';

const {localeIndex} = useData();
const localePath = path =>
  withBase(localeIndex.value === 'root' ? path : `/${localeIndex.value}${path}`);

const copied = ref('');

const copy = async (text, key) => {
  try {
    await navigator.clipboard.writeText(text);
    copied.value = key;
    setTimeout(() => (copied.value = ''), 1600);
  } catch {
    copied.value = '';
  }
};

const transcript = [
  {kind: 'cmd', text: 'npx m31a'},
  {kind: 'muted', text: '? Trust this workspace?  Yes'},
  {kind: 'cmd', text: '> Add a health endpoint and run the tests'},
  {kind: 'work', text: '◈  reading  packages/cli/src/m31a.tsx'},
  {kind: 'work', text: '✎  patch    src/routes/health.ts'},
  {kind: 'ok', text: '✓  12 tests passed · 0 failed'},
  {kind: 'muted', text: '◆  checkpoint saved · 3 files changed'},
];

const features = [
  {
    icon: 'M4 17l6-6-6-6M12 17h8',
    title: 'An agent in your terminal',
    text: 'Explore, edit, and verify code with read, search, patch, and shell tools. Every action is visible and confirmable.',
    to: '/docs/guides/tools',
  },
  {
    icon: 'M13 2L3 14h9l-1 8 10-12h-9l1-8z',
    title: 'NVIDIA NIM native',
    text: 'An OpenAI-compatible runtime built around NIM reasoning models, with configurable thinking effort and context limits.',
    to: '/docs/getting-started/authentication',
  },
  {
    icon: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z',
    title: 'Guardrails, not guesswork',
    text: 'Folder trust, four approval modes, policy rules, Seatbelt profiles, and container sandboxes keep the blast radius small.',
    to: '/docs/guides/sandboxing',
  },
  {
    icon: 'M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5',
    title: 'Extensible by design',
    text: 'MCP servers, skills, hooks, extensions, ACP, and a background hub plug into the same core runtime.',
    to: '/docs/concepts/extension-model',
  },
  {
    icon: 'M21 12a9 9 0 11-3-6.7L21 8M21 3v5h-5',
    title: 'Context that keeps up',
    text: 'Project memory, checkpoints, rewind, automatic compaction, and local session search across long-running work.',
    to: '/docs/concepts/context-lifecycle',
  },
  {
    icon: 'M18 10h-1.3A8 8 0 109 20h9a5 5 0 000-10z',
    title: 'From TUI to CI',
    text: 'The same agent runs interactively or headlessly with text, JSON, and streaming JSON output for automation.',
    to: '/docs/tutorials/headless-ci',
  },
];

const steps = [
  ['Understand', 'Discover M31A.md instructions, workspace files, MCP tools, and prior sessions before making changes.'],
  ['Plan', 'Choose an approval mode, optionally switch to Plan Mode, and let the model outline the work.'],
  ['Act', 'Tool calls pass policy checks, hooks, and sandbox boundaries before they touch your files.'],
  ['Verify', 'Run tests, inspect the diff, checkpoint the result, or rewind if the direction is wrong.'],
];
</script>

<template>
  <div>
    <section class="m31-section">
      <div class="m31-section-head">
        <span class="m31-kicker">Illustrative example</span>
        <h2>A sample session, start to finish</h2>
        <p>
          This illustrative transcript shows the shape of a typical workflow:
          a prompt, tool activity, verification, and a saved checkpoint.
        </p>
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
        <a class="m31-cmd" href="#" @click.prevent="copy('npm install -g m31a', 'install')">
          <code><span class="m31-cmd-prompt">$</span> npm install -g m31a</code>
          <button class="m31-cmd-copy" type="button">{{ copied === 'install' ? 'Copied' : 'Copy' }}</button>
        </a>
        <a class="m31-cmd" href="#" @click.prevent="copy('npx m31a', 'run')">
          <code><span class="m31-cmd-prompt">$</span> npx m31a</code>
          <button class="m31-cmd-copy" type="button">{{ copied === 'run' ? 'Copied' : 'Copy' }}</button>
        </a>
      </div>
    </section>

    <section class="m31-section" style="padding-top: 0">
      <div class="m31-section-head">
        <span class="m31-kicker">Why M31A</span>
        <h2>Built for real codebases, not demos</h2>
        <p>
          A capable agent is only useful when you can trust what it does. M31A
          pairs NIM-powered reasoning with explicit, inspectable controls.
        </p>
      </div>
      <div class="m31-bento">
        <a v-for="feature in features" :key="feature.title" class="m31-bento-card" :href="localePath(feature.to)">
          <span class="m31-bento-icon">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path :d="feature.icon" />
            </svg>
          </span>
          <h3>{{ feature.title }}</h3>
          <p>{{ feature.text }}</p>
        </a>
      </div>
    </section>

    <section class="m31-band">
      <div class="m31-section">
        <div class="m31-section-head">
          <span class="m31-kicker">How it works</span>
          <h2>One loop, four checkpoints</h2>
          <p>Every turn follows the same pipeline, so you always know where the agent is.</p>
        </div>
        <div class="m31-steps">
          <div v-for="(step, index) in steps" :key="step[0]" class="m31-step">
            <span class="m31-step-number">0{{ index + 1 }}</span>
            <h3>{{ step[0] }}</h3>
            <p>{{ step[1] }}</p>
          </div>
        </div>
      </div>
    </section>

    <section class="m31-section">
      <div class="m31-section-head">
        <span class="m31-kicker">Under the hood</span>
        <h2>A monorepo with clear boundaries</h2>
        <p>
          The CLI owns interaction and workflow. Core owns the agent loop, tools,
          policies, and services. Types and developer tooling live in their own
          workspaces.
        </p>
        <p><a :href="localePath('/docs/reference/architecture')">Read the architecture guide →</a></p>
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
        <h2>Ready to ship?</h2>
        <p>One command gets you into a real, guardrailed coding session.</p>
        <div class="m31-hero-actions">
          <a class="m31-cmd" href="#" @click.prevent="copy('npx m31a', 'cta')">
            <code><span class="m31-cmd-prompt">$</span> npx m31a</code>
            <button class="m31-cmd-copy" type="button">{{ copied === 'cta' ? 'Copied' : 'Copy' }}</button>
          </a>
          <a :href="localePath('/docs/getting-started/quickstart')"><strong>Read the quickstart →</strong></a>
        </div>
      </div>
    </section>
  </div>
</template>
