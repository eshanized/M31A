import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.mjs'],
    environment: 'node',
    coverage: {
      include: ['src/**/*.js'],
      exclude: ['src/index.js'],
    },
  },
});
