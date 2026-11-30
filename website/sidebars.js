/**
 * Sidebar structure for the M31A documentation.
 * Each string is a document ID relative to website/docs.
 */

/** @type {import('@docusaurus/plugin-content-docs').SidebarsConfig} */
const sidebars = {
  docs: [
    'index',
    'intro',
    {
      type: 'category',
      label: 'Getting started',
      collapsed: false,
      items: [
        'getting-started/installation',
        'getting-started/authentication',
        'getting-started/quickstart',
      ],
    },
    {
      type: 'category',
      label: 'Concepts',
      items: [
        'concepts/index',
        'concepts/agent-loop',
        'concepts/context-lifecycle',
        'concepts/tool-execution',
        'concepts/policy-evaluation',
        'concepts/session-storage',
        'concepts/extension-model',
        'concepts/model-resolution',
      ],
    },
    {
      type: 'category',
      label: 'Tutorials',
      items: [
        'tutorials/index',
        'tutorials/code-review',
        'tutorials/custom-mcp-server',
        'tutorials/custom-skill',
        'tutorials/custom-hook',
        'tutorials/custom-extension',
        'tutorials/headless-ci',
        'tutorials/parallel-worktrees',
        'tutorials/custom-provider',
        'tutorials/sandbox-hardening',
      ],
    },
    {
      type: 'category',
      label: 'User guide',
      items: [
        'guides/slash-commands',
        'guides/keybindings',
        'guides/configuration',
        'guides/approval-modes',
        'guides/tools',
        'guides/sessions-and-context',
        'guides/worktrees',
        'guides/headless-mode',
        'guides/best-practices',
      ],
    },
    {
      type: 'category',
      label: 'Extending M31A',
      items: [
        'guides/mcp',
        'guides/skills',
        'guides/hooks',
        'guides/extensions',
        'guides/acp',
        'guides/hub-and-scheduling',
        'guides/connectors',
        'guides/vscode-extension',
      ],
    },
    {
      type: 'category',
      label: 'Security',
      items: ['guides/sandboxing'],
    },
    {
      type: 'category',
      label: 'Reference',
      items: [
        'reference/cli',
        'reference/tools',
        'reference/settings',
        'reference/environment-variables',
        'reference/hook-events',
        'reference/policy-format',
        'reference/session-format',
        'reference/extension-manifest',
        'reference/output-formats',
        'reference/model-configs',
        'reference/mcp-config',
        'reference/build-system',
        'reference/telemetry',
        'reference/architecture',
        'reference/releases',
        'reference/glossary',
        'reference/runbook',
        'reference/faq',
      ],
    },
    {
      type: 'category',
      label: 'Contributing',
      items: [
        'contributing/development',
        'contributing/testing',
        'contributing/documentation',
        'contributing/security',
      ],
    },
    'guides/troubleshooting',
  ],
};

export default sidebars;
