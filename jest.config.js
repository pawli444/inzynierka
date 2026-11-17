import { readdirSync } from 'node:fs';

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
  setupFiles: ['<rootDir>/libs/testing/src/environment.ts'],
  setupFilesAfterEnv: ['<rootDir>/libs/testing/src/jest-setup.ts'],
  extensionsToTreatAsEsm: ['.ts', '.tsx'],
  transform: typescriptTransform,
  transformIgnorePatterns: ['/node_modules/(?!@nutriplan/)'],
};

export default {
  // jest-circus reads this from GlobalConfig; a project-level value is ignored.
  testTimeout: 10000,
  maxWorkers: 1,
  projects: [
    ...readdirSync('services').map((name) => ({ name, directory: `services/${name}` })),
    { name: 'common', directory: 'libs/common' },
    { name: 'contracts', directory: 'libs/contracts' },
    { name: 'testing', directory: 'libs/testing' },
    { name: 'service-template', directory: 'templates/service' },
  ].map(({ name, directory }) => ({
    ...commonProjectOptions,
    displayName: name,
    testMatch: [`<rootDir>/${directory}/**/__tests__/**/*.test.ts`],
  })),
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
