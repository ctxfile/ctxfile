import { afterEach, beforeEach, test } from "vitest";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { coreFolder, isStale } from "./core.mjs";

let folder;
const put = (file) => {
  mkdirSync(join(folder, file, ".."), { recursive: true });
  writeFileSync(join(folder, file), "");
};
const build = () => ["package.json", "dist/cli.js", "dist/index.js", "dist/index.cjs", "ui-dist/index.html"].forEach(put);
beforeEach(() => (folder = realpathSync(mkdtempSync(join(tmpdir(), "ctxfile-core-")))));
afterEach(() => rmSync(folder, { recursive: true, force: true }));

test("uses the core of this repository unless another one, or the published one, is asked for", () => {
  build();
  assert.equal(coreFolder({}, folder), folder);
  assert.equal(coreFolder({ CTXFILE_CORE_DIR: "" }, folder), folder);
  assert.equal(coreFolder({ CTXFILE_CORE_DIR: folder }, "/nowhere"), folder);
  assert.equal(coreFolder({ CTXFILE_CORE_DIR: folder, CTXFILE_PUBLISHED_CORE: "1" }, "/nowhere"), folder);
  assert.equal(coreFolder({ CTXFILE_PUBLISHED_CORE: "1" }, folder), undefined);
  assert.equal(coreFolder({ CTXFILE_PUBLISHED_CORE: "" }, folder), folder);
});

test("says how to build the core when that wasn't done, or only halfway", () => {
  const hint = /isn’t built[\s\S]*npm ci && npm run build/;
  assert.throws(() => coreFolder({}, folder), hint);
  build();
  rmSync(join(folder, "ui-dist"), { recursive: true });
  assert.throws(() => coreFolder({}, folder), hint);
  assert.throws(() => coreFolder({ CTXFILE_CORE_DIR: join(folder, "missing") }, folder), hint);
});

test("notices sources that changed since the build", () => {
  build();
  assert.equal(isStale(folder), false);
  put("src/storage/store.ts");
  const at = (file, seconds) => utimesSync(join(folder, file), seconds, seconds);
  for (const file of ["src/storage/store.ts", "src/storage", "src"]) at(file, 1_000);
  assert.equal(isStale(folder), false);
  at("src/storage/store.ts", Date.now() / 1000 + 60);
  assert.equal(isStale(folder), true);
});

test("tells the build script, which stops when there is nothing to use", () => {
  build();
  const run = (env) => spawnSync(process.execPath, [resolve(import.meta.dirname, "core.mjs")], { encoding: "utf8", env });
  assert.deepEqual([run({ CTXFILE_CORE_DIR: folder }).stdout, run({ CTXFILE_CORE_DIR: folder }).status], [folder + "\n", 0]);
  assert.deepEqual([run({ CTXFILE_PUBLISHED_CORE: "1" }).stdout, run({ CTXFILE_PUBLISHED_CORE: "1" }).status], ["\n", 0]);
  const missing = run({ CTXFILE_CORE_DIR: join(folder, "missing") });
  assert.equal(missing.status, 1);
  assert.equal(missing.stdout, "");
  assert.match(missing.stderr, /isn’t built/);
  assert.doesNotMatch(missing.stderr, /at .*core\.mjs/);
});
