#!/usr/bin/env node

import { execFileSync } from 'node:child_process';

const WORKSPACE_LINT_GROUPS = [
  ['packages/core'],
  ['packages/cli'],
  [
    'packages/genai',
    'packages/devtools',
    'scripts',
    'tests',
    'sea',
    'integrations',
    'esbuild.config.js',
    'vitest.config.ts',
  ],
];

const extraArgs = process.argv.slice(2);
const hasTargetPaths = extraArgs.some((arg) => !arg.startsWith('-'));

const runEslint = (args) => {
  execFileSync('npx', ['eslint', '--cache', '--max-warnings', '0', ...args], {
    stdio: 'inherit',
    env: {
      ...process.env,
      NODE_OPTIONS: process.env.NODE_OPTIONS || '--max-old-space-size=4096',
    },
  });
};

if (hasTargetPaths) {
  runEslint(extraArgs);
} else {
  for (const targets of WORKSPACE_LINT_GROUPS) {
    runEslint([...extraArgs, ...targets]);
  }
}
