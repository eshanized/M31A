---
layout: home
title: M31A — Agentic coding terminal
description: An open-source, MIT-licensed agentic coding terminal powered by NVIDIA NIM. Terminal-first, extensible, and safe by default.
hero:
  name: M31A
  text: Code at the speed of thought. With guardrails.
  tagline: An open-source agentic coding terminal powered by NVIDIA NIM. It explores your codebase, makes changes, runs tests, and hands control back to you at every step.
  image:
    src: /img/logo.svg
    alt: M31A logo
  actions:
    - theme: brand
      text: Start building
      link: /docs/getting-started/quickstart
    - theme: alt
      text: Explore the docs
      link: /docs/
    - theme: alt
      text: GitHub
      link: https://github.com/eshanized/M31A
features:
  - icon: ⌘
    title: Agentic coding in your terminal
    details: Explore, edit, and verify code with read, search, patch, and shell tools. Every action is visible and confirmable.
    link: /docs/guides/tools
    linkText: See the tools
  - icon: ⚡
    title: NVIDIA NIM native
    details: An OpenAI-compatible runtime built around NIM reasoning models, with configurable thinking effort and context limits.
    link: /docs/getting-started/authentication
    linkText: Set up authentication
  - icon: 🛡
    title: Safe by default
    details: Folder trust, four approval modes, policy rules, Seatbelt profiles, and container sandboxes keep changes contained.
    link: /docs/guides/sandboxing
    linkText: Read the security guide
  - icon: 🧩
    title: Extensible by design
    details: MCP servers, skills, hooks, extensions, ACP, and a background hub plug into the same core runtime.
    link: /docs/concepts/extension-model
    linkText: Explore extension points
  - icon: ⟳
    title: Context that keeps up
    details: Project memory, checkpoints, rewind, automatic compaction, and local session search across long-running work.
    link: /docs/concepts/context-lifecycle
    linkText: Learn about context
  - icon: ☁
    title: From TUI to CI
    details: The same agent runs interactively or headlessly with text, JSON, and streaming JSON output for automation.
    link: /docs/tutorials/headless-ci
    linkText: Automate a review
---

<TerminalShowcase />
