import type { Config } from 'jest';

/**
 * Repository tests that run against a real database (MCP Rules § Database /
 * § Tests: "Do not mock Prisma or PrismaService in repository tests").
 * Excluded from the default `npm test`/coverage run (jest.config.ts ignores
 * `*.integration.spec.ts`) because they need a running Postgres — see
 * docker-compose.yml's `db` service, or the CI `test-integration` job's
 * service container.
 *
 * Deliberately does NOT import jest.config.ts (jest's TS config loader
 * resolves each config file standalone, not as part of one module graph;
 * `import ... from './jest.config'` fails with ERR_MODULE_NOT_FOUND) — the
 * handful of shared settings are duplicated instead.
 */
const config: Config = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  rootDir: '.',
  roots: ['<rootDir>/src'],
  moduleFileExtensions: ['js', 'json', 'ts'],
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
  },
  testRegex: '.*\\.integration\\.spec\\.ts$',
  testPathIgnorePatterns: ['/node_modules/'],
  transform: {
    '^.+\\.ts$': ['ts-jest', { tsconfig: 'tsconfig.spec.json' }],
  },
  clearMocks: true,
  restoreMocks: true,
  collectCoverage: false,
};

export default config;
