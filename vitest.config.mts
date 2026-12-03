import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    root: '.',
    include: ['tests/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/cli.ts'],
      // Baseline under vitest 5. v4+ remaps V8 coverage through the AST (many more
      // branches counted) and includes files no test loads, so the same code
      // scores lower than under vitest 2 (80/80/70). Ratchet these up, never down.
      thresholds: {
        lines: 78,
        functions: 76,
        branches: 60,
      },
    },
  },
});
