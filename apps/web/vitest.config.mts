import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL(".", import.meta.url)) } },
  esbuild: { jsx: "automatic" },
  test: {
    environment: "jsdom",
    include: ["tests/**/*.test.{ts,tsx}"],
    // The tests describe the site without a Mac download, and set these where they
    // need one. A release runs them with the real values set.
    env: { NEXT_PUBLIC_MAC_DMG_URL: "", NEXT_PUBLIC_MAC_SHA256: "" },
  },
});
