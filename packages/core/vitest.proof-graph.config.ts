import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      'src/impact/lcov.test.ts',
      'src/impact/executionCoverage.test.ts',
      'src/agents/team/semanticCoordination.test.ts',
      'src/agents/behaviorGraph.test.ts',
      'src/agents/team/semanticConflicts.test.ts',
    ],
    reporters: ['default'],
    coverage: {
      enabled: true,
      provider: 'v8',
      include: [
        'src/impact/lcov.ts',
        'src/impact/executionCoverage.ts',
        'src/agents/team/semanticCoordination.ts',
        'src/agents/behaviorGraph.ts',
        'src/agents/team/semanticConflicts.ts',
      ],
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
