import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { sep } from "node:path";

/** Every tool that comes with ctxfile, free and without a license. */
export const tools = [
  "get_context", "save_session", "continue_thread", "list_threads", "ingest_memory", "ingest_context",
  "list_tasks", "post_task", "update_task",
  "remember", "recall", "forget", "consult", "distill_playbook", "list_playbooks", "get_playbook", "rm_playbook", "transcribe_voice",
];
export const missingTools = (names) => tools.filter((name) => !names.includes(name));

/** The packages a core needs that the app doesn't bring, or brings in another version. Both are "dependencies" of a package.json. */
export const packagesToAdd = (needed, brought) => Object.keys(needed).filter((name) => needed[name] !== brought[name]);

/**
 * Loads modules the way the app in "folder" would, and returns the native files that came from anywhere else.
 * Those exist on this computer only. Loading the keychain module asks the system for nothing; only using a key does.
 */
export function strayModules({ node, folder, names, env = {} }) {
  const script = `for (const name of ${JSON.stringify(names)}) await import(name);
    process.report.excludeNetwork = true;
    console.log(JSON.stringify(process.report.getReport().sharedObjects));`;
  const loaded = JSON.parse(execFileSync(node, ["--input-type=module", "--eval", script], { cwd: folder, env, encoding: "utf8" }));
  const native = loaded.filter((file) => file.endsWith(".node")).map((file) => realpathSync(file));
  if (native.length < names.length) throw new Error("A native module is missing: " + names.join(", "));
  return native.filter((file) => !file.startsWith(realpathSync(folder) + sep));
}
