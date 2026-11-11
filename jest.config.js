const typescriptTransform = {
  '^.+\\.[tj]sx?$': [
    '@swc/jest',
    {
      jsc: {
        target: 'es2022',
        parser: { syntax: 'typescript', tsx: true },
        transform: { useDefineForClassFields: true },
      },
      module: { type: 'es6' },
    },
  ],
};

const commonProjectOptions = {
  testEnvironment: 'node',
  extensionsToTreatAsEsm: ['.ts', '.tsx'],
  transform: typescriptTransform,
  transformIgnorePatterns: ['/node_modules/(?!@nutriplan/)'],
};

export default {
  // jest-circus reads this from GlobalConfig; a project-level value is ignored.
  testTimeout: 10000,
  projects: [
    {
      ...commonProjectOptions,
      displayName: 'unit',
      testMatch: ['<rootDir>/**/__tests__/**/*.unit.test.ts'],
    },
    {
      ...commonProjectOptions,
      displayName: 'integration',
      testMatch: ['<rootDir>/**/__tests__/**/*.integration.test.ts'],
    },
  ],
  collectCoverageFrom: [
    'libs/**/*.ts',
    'services/**/*.ts',
    'templates/service/**/*.ts',
    '!**/__tests__/**',
    '!**/index.ts',
  ],
  coverageDirectory: 'coverage',
  coverageReporters: ['text', 'lcov'],
};
