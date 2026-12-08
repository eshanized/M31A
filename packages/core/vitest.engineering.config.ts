import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      'src/engineering/workspace.test.ts',
      'src/engineering/lifecycle.test.ts',
      'src/engineering/coverage.test.ts',
      'src/engineering/coverage-edges.test.ts',
      'src/engineering/coverage-final.test.ts',
    ],
    reporters: ['default'],
    setupFiles: ['./test-setup.ts'],
    coverage: {
      enabled: true,
      provider: 'v8',
      include: [
        'src/engineering/**/*.ts',
        'src/tools/engineeringSpaceTools.ts',
        'src/tools/definitions/engineeringTools.ts',
        'src/agents/engineering-agents.ts',
      ],
      exclude: ['**/*.test.ts'],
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
