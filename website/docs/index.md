---
id: index
slug: /
title: M31A documentation
sidebar_label: Documentation home
description: Browse the M31A documentation by getting started, concepts, tutorials, guides, and reference.
---

import DocCards from '@site/src/components/DocCards';

# Documentation home

Welcome. These docs are organized by intent: start with a guided session, learn
how the runtime thinks, follow a hands-on tutorial, or look up an exact flag,
setting, or file format.

<DocCards items={[
  {
    icon: 'terminal',
    title: 'Getting started',
    tag: 'Start here',
    to: 'docs/getting-started/installation',
    description: 'Install M31A, authenticate with NVIDIA NIM, and finish a first session.'
  },
  {
    icon: 'layers',
    title: 'Concepts',
    tag: 'Understand',
    to: 'docs/concepts',
    description: 'The agent loop, context lifecycle, tool execution, policies, sessions, and model resolution.'
  },
  {
    icon: 'branch',
    title: 'Tutorials',
    tag: 'Build',
    to: 'docs/tutorials',
    description: 'Create skills, hooks, MCP servers, extensions, worktree workflows, and CI jobs.'
  },
  {
    icon: 'zap',
    title: 'User guide',
    tag: 'Use',
    to: 'docs/guides/slash-commands',
    description: 'Slash commands, keybindings, configuration, approval modes, tools, and headless output.'
  },
  {
    icon: 'shield',
    title: 'Security',
    tag: 'Protect',
    to: 'docs/guides/sandboxing',
    description: 'Workspace trust, Seatbelt profiles, container sandboxes, and proxied networking.'
  },
  {
    icon: 'book',
    title: 'Reference',
    tag: 'Look up',
    to: 'docs/reference/cli',
    description: 'CLI flags, settings, tools, formats, schemas, build pipeline, and releases.'
  },
  {
    icon: 'refresh',
    title: 'Contributing',
    tag: 'Contribute',
    to: 'docs/contributing/development',
    description: 'Build from source, run the test matrix, and maintain this documentation site.'
  },
  {
    icon: 'cloud',
    title: 'GitHub releases',
    tag: 'External',
    href: 'https://github.com/eshanized/M31A/releases',
    description: 'Published binaries, tarballs, and full release notes.'
  }
]} />

## How to read these docs

- **New to M31A?** Follow [Installation](./getting-started/installation.md),
  [Authentication](./getting-started/authentication.md), and the
  [Quickstart](./getting-started/quickstart.md) in order.
- **Want to know why the agent behaves a certain way?** Read
  [Concepts](./concepts/index.md).
- **Want to build something?** Pick a [Tutorial](./tutorials/index.md).
- **Need an exact value?** Use [Reference](./reference/cli.md).

## Version and license

These docs describe M31A `0.2.0`, released under the MIT License. The source is
available at [github.com/eshanized/M31A](https://github.com/eshanized/M31A).
