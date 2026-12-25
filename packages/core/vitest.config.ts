import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    setupFiles: ["./tests/home.setup.ts"],
    testTimeout: 15000,
    hookTimeout: 30000,
  },
});
