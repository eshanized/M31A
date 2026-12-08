import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/commands/space.test.ts'],
    reporters: ['default'],
    coverage: {
      enabled: true,
      provider: 'v8',
      include: [
        'src/commands/space.ts',
        'src/ui/commands/spaceCommand.ts',
        'src/ui/components/EngineeringSpaceDialog.tsx',
        'src/acp/commands/space.ts',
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
