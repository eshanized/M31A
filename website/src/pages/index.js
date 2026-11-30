import React from 'react';
import Link from '@docusaurus/Link';
import useDocusaurusContext from '@docusaurus/useDocusaurusContext';
import useBaseUrl from '@docusaurus/useBaseUrl';
import Layout from '@theme/Layout';
import Icon from '../components/Icons';
import CopyCommand from '../components/CopyCommand';
import DocCards from '../components/DocCards';

const features = [
  {
    icon: 'terminal',
    title: 'An agent in your terminal',
    description:
      'Explore, edit, and verify code with read, search, patch, and shell tools. Every action is visible and confirmable.',
    to: 'docs/guides/tools',
    tag: 'Core',
  },
  {
    icon: 'zap',
    title: 'NVIDIA NIM native',
    description:
      'An OpenAI-compatible runtime built around NIM reasoning models, with configurable thinking effort and context limits.',
    to: 'docs/getting-started/authentication',
    tag: 'Models',
  },
  {
    icon: 'shield',
    title: 'Guardrails, not guesswork',
    description:
      'Folder trust, four approval modes, policy rules, Seatbelt profiles, and container sandboxes keep the blast radius small.',
    to: 'docs/guides/sandboxing',
    tag: 'Safety',
  },
  {
    icon: 'blocks',
    title: 'Extensible by design',
    description:
      'MCP servers, skills, hooks, extensions, ACP, and a background hub plug into the same core runtime.',
    to: 'docs/concepts/extension-model',
    tag: 'Extend',
  },
  {
    icon: 'refresh',
    title: 'Context that keeps up',
    description:
      'Project memory, checkpoints, rewind, automatic compaction, and local session search across long-running work.',
    to: 'docs/concepts/context-lifecycle',
    tag: 'Context',
  },
  {
    icon: 'cloud',
    title: 'From TUI to CI',
    description:
      'The same agent runs interactively or headlessly with text, JSON, and streaming JSON output for automation.',
    to: 'docs/tutorials/headless-ci',
    tag: 'Automation',
  },
];

const steps = [
  {
    title: 'Understand',
    text: 'Discover M31A.md instructions, workspace files, MCP tools, and prior sessions before making changes.',
  },
  {
    title: 'Plan',
    text: 'Choose an approval mode, optionally switch to Plan Mode, and let the model outline the work.',
  },
  {
    title: 'Act',
    text: 'Tool calls pass policy checks, hooks, and sandbox boundaries before they touch your files.',
  },
  {
    title: 'Verify',
    text: 'Run tests, inspect the diff, checkpoint the result, or rewind if the direction is wrong.',
  },
];

const explore = [
  {
    icon: 'book',
    title: 'Getting started',
    description: 'Install, authenticate, and finish your first session.',
    to: 'docs/getting-started/installation',
  },
  {
    icon: 'layers',
    title: 'Concepts',
    description: 'Understand the agent loop, context, policies, and sessions.',
    to: 'docs/concepts',
  },
  {
    icon: 'terminal',
    title: 'Tutorials',
    description: 'Build skills, hooks, MCP servers, extensions, and CI jobs.',
    to: 'docs/tutorials',
  },
  {
    icon: 'book',
    title: 'Reference',
    description: 'CLI flags, settings, tools, formats, and file layouts.',
    to: 'docs/reference/cli',
  },
  {
    icon: 'branch',
    title: 'Contributing',
    description: 'Build from source, run the test matrix, and write docs.',
    to: 'docs/contributing/development',
  },
  {
    icon: 'refresh',
    title: 'Releases',
    description: 'Published versions and links to full release notes.',
    to: 'docs/reference/releases',
  },
];

function TerminalWindow() {
  const lines = [
    {kind: 'cmd', text: 'npx m31a', delay: '0.05s'},
    {kind: 'muted', text: '? Trust this workspace?  Yes', delay: '0.2s'},
    {kind: 'cmd', text: '> Add a health endpoint and run the tests', delay: '0.35s'},
    {kind: 'work', text: '◈  reading  packages/cli/src/m31a.tsx', delay: '0.5s'},
    {kind: 'work', text: '✎  patch    src/routes/health.ts', delay: '0.65s'},
    {kind: 'ok', text: '✓  12 tests passed · 0 failed', delay: '0.8s'},
    {kind: 'muted', text: '◆  checkpoint saved · 3 files changed', delay: '0.95s'},
  ];
  return (
    <div className="m31-terminal" aria-label="Example M31A session">
      <div className="m31-terminal-bar">
        <span className="m31-dot m31-dot--red" />
        <span className="m31-dot m31-dot--amber" />
        <span className="m31-dot m31-dot--green" />
        <span className="m31-terminal-title">m31a — ~/projects/app</span>
      </div>
      <div className="m31-terminal-body">
        {lines.map((line) => (
          <div
            key={line.text}
            className={`m31-line m31-line--${line.kind}`}
            style={{animationDelay: line.delay}}>
            {line.text}
          </div>
        ))}
        <div className="m31-caret" />
      </div>
    </div>
  );
}

export default function Home() {
  const {siteConfig} = useDocusaurusContext();
  const baseUrl = useBaseUrl('/');
  const route = (path) => `${baseUrl}${path.replace(/^\//, '')}`;
  const installCommand = 'npm install -g m31a';
  const authCommand = 'export NVIDIA_API_KEY="nvapi-..."';

  return (
    <Layout
      title={siteConfig.title}
      description="M31A — an open-source, agentic coding terminal powered by NVIDIA NIM. Terminal-first, extensible, and safe by default.">
      <section className="m31-hero">
        <div className="m31-hero-grid" />
        <div className="m31-orb m31-orb--one" />
        <div className="m31-orb m31-orb--two" />
        <div className="container m31-hero-inner">
          <div className="m31-hero-copy">
            <span className="m31-eyebrow">
              <span className="m31-pulse" /> v0.2.0 · MIT licensed · Node 20+
            </span>
            <h1 className="m31-hero-title">
              Code at the speed of thought.
              <br />
              <span className="m31-gradient-text">With guardrails.</span>
            </h1>
            <p className="m31-hero-subtitle">
              M31A is an open-source agentic coding terminal powered by NVIDIA
              NIM. It explores your codebase, makes changes, runs tests, and
              hands control back to you at every step.
            </p>
            <div className="m31-hero-actions">
              <Link className="m31-button m31-button--primary" to={route('docs/getting-started/quickstart')}>
                Start building <Icon name="arrow" size={18} />
              </Link>
              <Link className="m31-button m31-button--ghost" to={route('docs/intro')}>
                Explore the docs
              </Link>
              <a
                className="m31-button m31-button--ghost"
                href="https://github.com/eshanized/M31A">
                GitHub
              </a>
            </div>
            <div className="m31-hero-commands">
              <CopyCommand command={installCommand} />
              <CopyCommand command={authCommand} />
            </div>
          </div>
          <div className="m31-hero-visual">
            <TerminalWindow />
            <div className="m31-float m31-float--one">
              <Icon name="shield" size={18} /> Policy checked
            </div>
            <div className="m31-float m31-float--two">
              <Icon name="zap" size={18} /> nemotron-3-ultra
            </div>
          </div>
        </div>
      </section>

      <section className="m31-stats">
        <div className="container m31-stats-inner">
          <div><strong>46</strong><span>built-in slash commands</span></div>
          <div><strong>5</strong><span>workspace packages</span></div>
          <div><strong>11</strong><span>hook events</span></div>
          <div><strong>4</strong><span>approval modes</span></div>
          <div><strong>MIT</strong><span>open source license</span></div>
        </div>
      </section>

      <main>
        <section className="container m31-section">
          <div className="m31-section-head">
            <span className="m31-kicker">Why M31A</span>
            <h2>Built for real codebases, not demos</h2>
            <p>
              A capable agent is only useful when you can trust what it does.
              M31A pairs NIM-powered reasoning with explicit, inspectable
              controls.
            </p>
          </div>
          <div className="m31-bento">
            {features.map((feature, index) => (
              <Link
                key={feature.title}
                className={`m31-bento-card m31-bento-card--${index + 1}`}
                to={route(feature.to)}>
                <span className="m31-bento-icon">
                  <Icon name={feature.icon} size={24} />
                </span>
                <span className="m31-bento-tag">{feature.tag}</span>
                <h3>{feature.title}</h3>
                <p>{feature.description}</p>
                <span className="m31-bento-more">
                  Learn more <Icon name="arrow" size={16} />
                </span>
              </Link>
            ))}
          </div>
        </section>

        <section className="m31-band">
          <div className="container">
            <div className="m31-section-head m31-section-head--light">
              <span className="m31-kicker">How it works</span>
              <h2>One loop, four checkpoints</h2>
              <p>
                Every turn follows the same pipeline, so you always know where
                the agent is and what it can do next.
              </p>
            </div>
            <div className="m31-steps">
              {steps.map((step, index) => (
                <div className="m31-step" key={step.title}>
                  <span className="m31-step-number">0{index + 1}</span>
                  <h3>{step.title}</h3>
                  <p>{step.text}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="container m31-section">
          <div className="m31-split">
            <div>
              <span className="m31-kicker">Under the hood</span>
              <h2>A monorepo with clear boundaries</h2>
              <p>
                The CLI owns interaction and workflow. Core owns the agent loop,
                tools, policies, and services. Structural types and developer
                tooling live in their own workspaces, so extension points stay
                small and testable.
              </p>
              <Link className="m31-inline-link" to={route('docs/reference/architecture')}>
                Read the architecture guide <Icon name="arrow" size={16} />
              </Link>
            </div>
            <div className="m31-architecture">
              <div className="m31-arch-node m31-arch-node--cli">
                <strong>@m31a/cli</strong>
                <span>Ink UI · commands · ACP · hub</span>
              </div>
              <div className="m31-arch-arrow">↓</div>
              <div className="m31-arch-node m31-arch-node--core">
                <strong>@m31a/core</strong>
                <span>Agent loop · tools · policy · hooks · skills</span>
              </div>
              <div className="m31-arch-row">
                <div className="m31-arch-node m31-arch-node--small">
                  <strong>@m31a/genai</strong>
                  <span>types</span>
                </div>
                <div className="m31-arch-node m31-arch-node--small">
                  <strong>@m31a/devtools</strong>
                  <span>inspector</span>
                </div>
                <div className="m31-arch-node m31-arch-node--small">
                  <strong>test-utils</strong>
                  <span>harness</span>
                </div>
              </div>
              <div className="m31-arch-node m31-arch-node--provider">
                <strong>NVIDIA NIM</strong>
                <span>OpenAI-compatible endpoint</span>
              </div>
            </div>
          </div>
        </section>

        <section className="container m31-section">
          <div className="m31-section-head">
            <span className="m31-kicker">Find your way</span>
            <h2>Documentation for every depth</h2>
            <p>
              Start with a guided session, then go as deep as you need —
              concepts, tutorials, and source-grounded reference material.
            </p>
          </div>
          <DocCards items={explore} />
        </section>

        <section className="m31-cta">
          <div className="container m31-cta-inner">
            <div>
              <h2>Ready to ship?</h2>
              <p>One command gets you into a real, guardrailed coding session.</p>
            </div>
            <CopyCommand command="npx m31a" />
            <Link className="m31-button m31-button--light" to={route('docs/getting-started/quickstart')}>
              Read the quickstart <Icon name="arrow" size={18} />
            </Link>
          </div>
        </section>
      </main>
    </Layout>
  );
}
