import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    // config.ts requires these; unit tests never touch the database or a model.
    env: { DATABASE_URL: 'postgres://unused', JWT_SECRET: 'test-only' },
  },
});
