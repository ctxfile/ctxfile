module.exports = {
  preset: "jest-expo",
  resolver: "react-native-reanimated/jest/resolver",
  setupFilesAfterEnv: ["./tests/support/setup.js"],
  // The shared protocol sits one folder up and uses this app's packages.
  modulePaths: ["<rootDir>/node_modules"],
  testMatch: ["<rootDir>/tests/**/*.test.{ts,tsx}"],
  // These packages ship untranspiled modules.
  transformIgnorePatterns: ["node_modules/(?!((jest-)?react-native|@react-native(-community)?|expo(nent)?|@expo(nent)?|@noble|webgpu|test-renderer))"],
};
