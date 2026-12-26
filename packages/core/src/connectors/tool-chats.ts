import os from "node:os";
import path from "node:path";
import { futurePath, isWithin, realPath } from "../paths.js";
import { defaultCodexHome } from "./sessions/codex.js";
import { defaultCursorUserDir } from "./sessions/cursor.js";
import { defaultHermesHome } from "./sessions/hermes.js";
import { defaultStateDir } from "./sessions/openclaw.js";
import { defaultDataDir } from "./sessions/opencode.js";

/**
 * Tells which files are other tools' chats, so that whatever walks a project
 * or notes leaves them out: only the session connectors read chats, each once
 * the user allowed that tool.
 */

/** Where in its own folder each tool keeps chats. The folder goes by this name unless the user moved it. */
const CHATS = {
  ".claude": ["projects", "history.jsonl"],
  ".codex": ["sessions", "archived_sessions", "history.jsonl"],
  ".cursor": ["projects"],
  ".gemini": ["tmp"],
  ".hermes": ["sessions", "state.db"],
  ".openclaw": ["agents"],
};
const USUAL_PLACES = Object.entries(CHATS).flatMap(([folder, names]) => names.map((name) => `/${folder}/${name}/`));

/** Aider's files lie in the project itself; the other name is what Codex gives a chat. */
const CHAT_NAME = /^(\.aider.*|rollout-\d{4}-\d\d-\d\dT.*\.jsonl)$/i;

function toolFolders(env: NodeJS.ProcessEnv): { folder: string; chats: string[] }[] {
  const home = os.homedir();
  return [
    { folder: env["CLAUDE_CONFIG_DIR"]?.trim() || path.join(home, ".claude"), chats: CHATS[".claude"] },
    { folder: defaultCodexHome(env), chats: CHATS[".codex"] },
    { folder: path.join(home, ".cursor"), chats: CHATS[".cursor"] },
    { folder: defaultCursorUserDir(), chats: ["globalStorage", "workspaceStorage"] },
    { folder: path.join(home, ".gemini"), chats: CHATS[".gemini"] },
    { folder: defaultHermesHome(env), chats: CHATS[".hermes"] },
    { folder: defaultStateDir(env), chats: CHATS[".openclaw"] },
    { folder: defaultDataDir(env), chats: ["storage"] },
  ];
}

/** Whether a file or folder beneath `base`, given from there, holds chats. Of a tool's folder only the chats count when it is `base` itself. */
export function toolChatsIn(base: string, env: NodeJS.ProcessEnv = process.env): (rel: string) => boolean {
  const from = realPath(base);
  const places = toolFolders(env).flatMap(({ folder, chats }) => {
    const real = futurePath(path.resolve(folder));
    return isWithin(from, real) ? chats.map((name) => path.join(real, name)) : [real];
  });
  const inside = places.some((place) => isWithin(from, place));
  return (rel) => {
    const file = path.join(from, rel);
    const spelled = `${file.replaceAll("\\", "/").toLowerCase()}/`;
    return inside || CHAT_NAME.test(path.basename(file)) || places.includes(file) || USUAL_PLACES.some((place) => spelled.includes(place));
  };
}

/** Whether a text is Aider's history, which the user can have it keep under any name. */
export function isAiderHistory(text: string): boolean {
  return /^\s*# aider chat started at \d/.test(text);
}
