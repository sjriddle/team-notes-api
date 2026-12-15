import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    root: './',
    include: ['test/**/*.e2e-spec.ts'],
    globalSetup: ['./test/global-setup.ts'],
    // One database is shared by the suite.
    fileParallelism: false,
    hookTimeout: 30_000,
    testTimeout: 30_000,
    env: {
      DATABASE_URL:
        process.env.TEST_DATABASE_URL ??
        'postgres://notes:notes@localhost:5432/notes_test',
      JWT_SECRET: 'test-secret-test-secret-test-secret-1234',
      // The main suite signs up many users from one address; the limits are
      // exercised on their own in rate-limit.e2e-spec.ts.
      RATE_LIMIT_PER_MINUTE: '100000',
      AUTH_RATE_LIMIT_PER_MINUTE: '100000',
    },
  },
});
