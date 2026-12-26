import { join } from "node:path";
import { defineConfig } from "vitest/config";
import { coreFolder } from "./scripts/core.mjs";

// The same core as in the build. It takes its native modules from here: the repository's may be built for another Node.
const core = coreFolder();
const own = (name) => join(import.meta.dirname, "node_modules", name);

export default defineConfig({
  // Some tests load the phone app's code. Its own settings need packages that only the phone app installs.
  esbuild: { tsconfigRaw: "{}" },
  // Many tests start real programs, which takes a while on a busy machine.
  test: { testTimeout: 20_000 },
  resolve: {
    alias: core
      ? {
          ctxfile: join(core, "dist/index.js"),
          "better-sqlite3": own("better-sqlite3"),
          "@napi-rs/keyring": own("@napi-rs/keyring"),
        }
      : {},
  },
});
