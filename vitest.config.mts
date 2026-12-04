import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    root: '.',
    include: ['tests/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/cli.ts'],
      // Ratchet: raise these as coverage grows, never lower them. Set a little
      // below the measured values (91.5 / 82.8 / 78.0 when last raised).
      thresholds: {
        lines: 90,
        functions: 80,
        branches: 75,
      },
    },
  },
});
