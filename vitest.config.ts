import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    exclude: ['tests/package/**', 'node_modules/**'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      include: ['src/**/*.ts'],
      exclude: [
        'node_modules/',
        'tests/',
        'website/',
        'examples/',
        'scripts/',
        '*.config.*',
        '**/*.d.ts',
        '**/dist/**',
        'src/index.ts',           // Barrel file - just re-exports
        'src/types.ts',           // Type definitions only
        'src/plugins/index.ts',   // Plugin barrel file
      ],
      all: true,
      thresholds: {
        lines: 99,
        functions: 98.5,
        branches: 96,
        statements: 99,
      },
    },
    testTimeout: 10000,
  },
});
