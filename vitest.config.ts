import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      'packages/*/vitest.config.ts',
      {
        test: {
          name: 'root',
          include: ['sea/**/*.test.js'],
        },
      },
    ],
  },
});
