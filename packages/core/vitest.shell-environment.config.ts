import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/services/shellEnvironmentService.test.ts'],
    testTimeout: 60_000,
    coverage: {
      enabled: true,
      provider: 'v8',
      include: ['src/services/shellEnvironmentService.ts'],
      reporter: ['text'],
      thresholds: {
        statements: 100,
        branches: 100,
        functions: 100,
        lines: 100,
      },
    },
  },
});
