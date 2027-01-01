const expoPreset = require('jest-expo/jest-preset');

/** @type {import('jest').Config} */
module.exports = {
  // The first render in a cold worker loads React Native and the router, which can take
  // several seconds on a busy machine.
  testTimeout: 20000,
  projects: [
    {
      displayName: 'app',
      preset: 'jest-expo',
      roots: ['<rootDir>/src', '<rootDir>/test'],
      testPathIgnorePatterns: ['/node_modules/', '<rootDir>/test/jsdom/'],
      moduleNameMapper: {
        '^@/(.*)$': '<rootDir>/src/$1',
      },
    },
    {
      // No jest-expo preset: React Native's setup redefines window, which jsdom forbids.
      displayName: 'jsdom',
      testEnvironment: 'jsdom',
      roots: ['<rootDir>/test/jsdom'],
      transform: expoPreset.transform,
    },
  ],
};
