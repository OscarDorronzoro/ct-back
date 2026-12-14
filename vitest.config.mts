import { defineConfig } from 'vitest/config';

// Two projects:
// - unit (npm test): pure logic, next to the code (src/**/*.test.*). Fast, no database.
// - integration (npm run test:integration): the API and the jobs against a real PostgreSQL +
//   PostGIS in Docker, with the schema of production and deploy.sql (test/integration/globalSetup).
// npm run test:coverage runs both: the coverage of the code by all the tests.
export default defineConfig({
  test: {
    environment: 'node',
    // Spies created with vi.spyOn are undone after each test
    restoreMocks: true,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{js,ts}'],
      exclude: ['src/**/*.test.{js,ts}', 'src/shared/testing/**', 'src/**/*.d.ts'],
    },
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: ['src/**/*.test.{js,ts}'],
        },
      },
      {
        extends: true,
        test: {
          name: 'integration',
          include: ['test/integration/**/*.test.ts'],
          globalSetup: ['test/integration/globalSetup.ts'],
          setupFiles: ['test/integration/setup.ts'],
          // One database: the files one after another
          fileParallelism: false,
          testTimeout: 30_000,
          hookTimeout: 180_000,
        },
      },
    ],
  },
});
