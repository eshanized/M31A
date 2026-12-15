import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      'packages/core/vitest.config.ts',
      'packages/cli/vitest.config.ts',
      {
        test: {
          name: '@m31a/genai',
          include: ['packages/genai/**/*.test.ts'],
        },
      },
      {
        test: {
          name: '@m31a/devtools',
          include: ['packages/devtools/**/*.test.ts'],
        },
      },
      {
        test: {
          name: 'root',
          include: ['sea/**/*.test.js'],
        },
      },
    ],
  },
});
