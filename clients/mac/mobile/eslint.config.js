const { defineConfig } = require("eslint/config");
const expo = require("eslint-config-expo/flat");

module.exports = defineConfig([
  expo,
  { ignores: ["ios/*", "android/*", "dist/*", ".expo/*", ".scratch/*"] },
  {
    files: ["**/*.ts", "**/*.tsx"],
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      // Bundled pictures can only be named this way.
      "@typescript-eslint/no-require-imports": "off",
    },
  },
]);
