import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      // Allow tests to run on a clean checkout where gitignored config.js is absent.
      './config.js': path.resolve(__dirname, 'tgcloud/lib/config.example.js'),
    },
  },
  test: {
    include: ['tests/**/*.test.mjs'],
    environment: 'node',
    coverage: {
      include: ['tgcloud/**/*.js'],
      exclude: ['tgcloud/lib/config.example.js'],
    },
  },
});
