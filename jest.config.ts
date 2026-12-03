import type { Config } from 'jest';

const config: Config = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  rootDir: '.',
  roots: ['<rootDir>/src', '<rootDir>/test'],
  moduleFileExtensions: ['js', 'json', 'ts'],
  // Mirror the tsconfig "@/*" -> "src/*" path alias for Jest.
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
  },
  testRegex: '.*\\.spec\\.ts$',
  testPathIgnorePatterns: ['/node_modules/', '\\.integration\\.spec\\.ts$'],
  transform: {
    '^.+\\.ts$': [
      'ts-jest',
      {
        // tsconfig.spec.json = tsconfig.json minus isolatedModules — see the
        // comment there (guarded decorator-metadata emit breaks the 100%
        // branch gate under per-file transpilation).
        tsconfig: 'tsconfig.spec.json',
      },
    ],
  },
  clearMocks: true,
  restoreMocks: true,
  coverageDirectory: 'coverage',
  collectCoverageFrom: [
    'src/**/*.ts',
    '!src/**/*.spec.ts',
    '!src/**/*.d.ts',
    '!src/**/*.fixture.ts', // test-only fixtures, excluded from the build too
    // Explicit exclusions (never silent gaps): pure bootstrap files whose only
    // job is wiring an already-tested app — no branching logic worth mocking
    // NestFactory for.
    '!src/main.ts', // HTTP bootstrap (adapter, global pipes/filters, listen)
    '!src/openapi/generate-openapi.ts', // headless CLI bootstrap; document building itself is tested via src/openapi/openapi.ts
  ],
  // The template gate: 100% or CI fails. New code ships with its tests; carve
  // genuinely untestable bootstrap out via collectCoverageFrom above (with a
  // comment), never by lowering these numbers.
  coverageThreshold: {
    global: {
      statements: 100,
      branches: 100,
      functions: 100,
      lines: 100,
    },
  },
};

export default config;
