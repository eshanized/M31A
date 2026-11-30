/**
 * Sidebar structure for the M31A documentation.
 * Each string is a document ID relative to website/docs.
 */

/** @type {import('@docusaurus/plugin-content-docs').SidebarsConfig} */
const sidebars = {
  docs: [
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
        'reference/settings',
        'reference/environment-variables',
        'reference/architecture',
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
