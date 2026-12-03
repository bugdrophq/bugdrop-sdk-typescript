import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@bugdrophq/bugdrop/opt-in': new URL('./packages/browser/src/opt-in.ts', import.meta.url)
        .pathname,
      '@bugdrophq/bugdrop/server/opt-in': new URL(
        './packages/server/src/opt-in.ts',
        import.meta.url
      ).pathname,
      '@bugdrophq/bugdrop/server/adapter': new URL(
        './packages/server/src/adapter.ts',
        import.meta.url
      ).pathname,
      '@bugdrophq/bugdrop/server/node': new URL('./packages/server/src/node.ts', import.meta.url)
        .pathname,
      '@bugdrophq/bugdrop/server': new URL('./packages/server/src/index.ts', import.meta.url)
        .pathname,
      '@bugdrophq/bugdrop': new URL('./packages/browser/src/index.ts', import.meta.url).pathname,
    },
  },
  test: {
    include: ['test/**/*.test.ts'],
    clearMocks: true,
    coverage: {
      include: [
        'packages/*/src/**/*.ts',
        'examples/opt-in-backend/*.ts',
        'examples/v1-backend/*.ts',
      ],
      provider: 'v8',
      reporter: ['text', 'json-summary', 'lcov'],
      thresholds: {
        branches: 80,
        functions: 85,
        lines: 85,
        statements: 85,
      },
    },
  },
});
