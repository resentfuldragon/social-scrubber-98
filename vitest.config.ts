import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/tests/**/*.test.ts', 'apps/*/tests/**/*.test.ts', 'tests/**/*.test.ts'],
    environment: 'node',
    // DOM-driven suites opt in with `// @vitest-environment jsdom`.
    testTimeout: 15000,
    restoreMocks: true,
  },
});
