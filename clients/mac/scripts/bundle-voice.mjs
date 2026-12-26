import { join } from "node:path";
import { build } from "esbuild";
import { coreFolder } from "./core.mjs";

// For running the station from here. The core goes into the file, because Node would only find the published one.
const core = coreFolder();
await build({
  absWorkingDir: join(import.meta.dirname, ".."),
  entryPoints: ["bridge/voice/main.ts"],
  bundle: true,
  platform: "node",
  target: "node24",
  format: "cjs",
  external: ["zod", ...(core ? ["better-sqlite3", "@napi-rs/keyring"] : ["ctxfile"])],
  alias: core ? { ctxfile: join(core, "dist/index.cjs") } : {},
  outfile: "dist/voice.cjs",
  logLevel: "warning",
});
