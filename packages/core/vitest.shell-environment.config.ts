import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      'src/services/shellEnvironmentService.test.ts',
      'src/services/shellCredentialAccess.test.ts',
      'src/sandbox/utils/proactivePermissions.test.ts',
    ],
    testTimeout: 60_000,
    coverage: {
      enabled: true,
      provider: 'v8',
      include: [
        'src/services/shellEnvironmentService.ts',
        'src/services/shellCredentialAccess.ts',
        'src/sandbox/utils/proactivePermissions.ts',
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
