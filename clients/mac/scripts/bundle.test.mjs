import { afterEach, beforeEach, test } from "vitest";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { missingTools, packagesToAdd, strayModules, tools } from "./bundle.mjs";

test("misses the tools that needed a license in the core published before", () => {
  const old = ["get_context", "save_session", "continue_thread", "list_threads", "ingest_memory", "ingest_context", "list_tasks", "post_task", "update_task"];
  assert.deepEqual(missingTools(old), ["remember", "recall", "forget", "consult", "distill_playbook", "list_playbooks", "get_playbook", "rm_playbook", "transcribe_voice"]);
  assert.deepEqual(missingTools([...tools, "something_new"]), []);
});

test("takes a core that needs fewer packages than the app brings, but none that needs another one or another version", () => {
  const brought = { zod: "^4.0.0", ignore: "^7.0.0" };
  assert.deepEqual(packagesToAdd(brought, brought), []);
  assert.deepEqual(packagesToAdd({ zod: "^4.0.0" }, brought), []);
  assert.deepEqual(packagesToAdd({ zod: "^5.0.0", ignore: "^7.0.0", ws: "^8.0.0" }, brought), ["zod", "ws"]);
});

// A real native module, so the system says where it was loaded from.
const native = join(import.meta.dirname, "../node_modules/better-sqlite3/build/Release/better_sqlite3.node");
let folder;
const install = (root, name, content) => {
  const target = join(root, "node_modules", name);
  mkdirSync(target, { recursive: true });
  if (content) writeFileSync(join(target, "index.js"), content);
  else cpSync(native, join(target, "index.node"));
};
beforeEach(() => (folder = realpathSync(mkdtempSync(join(tmpdir(), "ctxfile-bundle-")))));
afterEach(() => rmSync(folder, { recursive: true, force: true }));

test("finds a native module that only the computer that built the app has", () => {
  const app = join(folder, "dist/ctxfile.app/Contents/Resources");
  install(app, "keychain", 'module.exports = require("keychain-binding/index.node");');
  // The build folder is inside the project, so its own packages are found from the app too.
  install(folder, "keychain-binding");
  const outside = join(folder, "node_modules/keychain-binding/index.node");
  assert.deepEqual(strayModules({ node: process.execPath, folder: app, names: ["keychain"] }), [outside]);
  install(app, "keychain-binding");
  assert.deepEqual(strayModules({ node: process.execPath, folder: app, names: ["keychain"] }), []);
});

test("doesn't take a module that can't be loaded, or has nothing native, for a good one", () => {
  assert.throws(() => strayModules({ node: process.execPath, folder, names: ["keychain"] }));
  install(folder, "keychain", "module.exports = {};");
  assert.throws(() => strayModules({ node: process.execPath, folder, names: ["keychain"] }), /native/);
});
