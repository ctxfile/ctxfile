import { existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { isStarted } from "./started.mjs";

const repository = join(import.meta.dirname, "../../../packages/core");
const parts = ["package.json", "dist/cli.js", "dist/index.js", "dist/index.cjs", "ui-dist"];

/**
 * The built ctxfile core that the app, its tests and the station use: the one in this repository, or the one that
 * CTXFILE_CORE_DIR names. The published package can be older than the code here, and miss what keeps private
 * threads private. So it is used only with CTXFILE_PUBLISHED_CORE=1, and then this is undefined.
 */
export function coreFolder(env = process.env, own = repository) {
  if (!env.CTXFILE_CORE_DIR && env.CTXFILE_PUBLISHED_CORE === "1") return undefined;
  const folder = resolve(env.CTXFILE_CORE_DIR || own);
  if (parts.some((part) => !existsSync(join(folder, part))))
    throw new Error("The ctxfile core isn’t built in " + folder + ".\nBuild it first, in the main folder of the repository: npm ci && npm run build");
  return folder;
}

/** Whether its sources changed after it was built. */
export function isStale(folder) {
  const built = statSync(join(folder, "dist/cli.js")).mtimeMs;
  const sources = join(folder, "src");
  return existsSync(sources) && readdirSync(sources, { recursive: true }).some((file) => statSync(join(sources, file)).mtimeMs > built);
}

if (isStarted(import.meta.filename)) {
  try {
    const folder = coreFolder();
    if (folder && isStale(folder)) console.error("Its sources changed after the ctxfile core was built. If that wasn’t only a checkout, build it again.");
    console.log(folder ?? "");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
