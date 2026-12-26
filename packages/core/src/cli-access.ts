import { existsSync, lstatSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "./config.js";
import { confirmOnTerminal } from "./cli-tasks.js";
import {
  allowSettings,
  changeSessionSources,
  everywhereSources,
  SESSION_SOURCES,
  sessionSources,
  type SessionSource,
  wholeAllowed,
  wholeRequest,
} from "./permissions.js";

/**
 * What only the user decides: which tools' chats ctxfile may read, and whether
 * a project's settings may reach services and programs. Allowing more takes a
 * yes on a terminal, like approving a task (see cli-tasks.ts for what that is
 * worth). Everything here goes to stderr.
 */

export const ACCESS_USAGE = `sessions (chats you had about this project in your other AI tools):
  (no subcommand)   Show which tools ctxfile may read, for this project
  on [<tool>...]    Read their chats from now on (asks to confirm; no tool means all)
  off [<tool>...]   Stop reading them
                    --everywhere sets it for every project without its own choice
                    tools: ${SESSION_SOURCES.join(", ")}

allow:
  Show what this project's .ctxfile.json asks for beyond the project (services, programs,
  Notion pages, notes elsewhere, another data folder, the usage ping, who may connect to
  ctxfile serve), and say yes to it (asks to confirm). None of it happens before that

cleanup [--yes]:
  Show the license and add-on files of the former paid version; --yes removes them.
  Your memory, playbooks, keys and vault are never touched
`;

export interface AccessDeps {
  homedir?: string;
  confirm?: (question: string) => Promise<boolean>;
  out?: (text: string) => void;
}

interface AccessArgs {
  root?: string;
  configPath?: string;
  flags: Set<string>;
  words: string[];
}

function parse(argv: string[], known: string[]): AccessArgs {
  const args: AccessArgs = { flags: new Set(), words: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--root" || arg === "--config") {
      const value = argv[(i += 1)];
      if (!value) throw new Error(`${arg} requires a value`);
      if (arg === "--root") args.root = value;
      else args.configPath = value;
    } else if (known.includes(arg)) args.flags.add(arg);
    else if (arg.startsWith("--")) throw new Error(`unknown option "${arg}" (see 'ctxfile --help')`);
    else args.words.push(arg);
  }
  return args;
}

const say = (text: string): void => console.error(text);

export async function runAllow(argv: string[], { homedir, confirm = confirmOnTerminal, out = say }: AccessDeps = {}): Promise<void> {
  const args = parse(argv, []);
  const config = loadConfig({ root: args.root, configPath: args.configPath });
  const request = wholeRequest(config);
  if (request === null) {
    out("ctxfile: this project asks for nothing that needs your OK.");
    return;
  }
  out(`This project wants to:\n${request.asks.map((ask) => `  - ${ask}`).join("\n")}`);
  if (wholeAllowed(config, homedir)) {
    out("ctxfile: you already said yes to this. If these settings change, ctxfile asks again.");
    return;
  }
  if (!(await confirm("Allow this for this project?"))) {
    out("ctxfile: nothing changed.");
    return;
  }
  allowSettings(config, request.hash, homedir);
  out("ctxfile: allowed. If these settings change, ctxfile asks again.");
  if (config.askedCacheDir !== null) out("ctxfile: restart ctxfile where it is running, so it uses the new data folder.");
}

export async function runSessions(argv: string[], { homedir, confirm = confirmOnTerminal, out = say }: AccessDeps = {}): Promise<void> {
  const args = parse(argv, ["--everywhere"]);
  const [command = "list", ...named] = args.words;
  const everywhere = args.flags.has("--everywhere");
  const { root } = loadConfig({ root: args.root, configPath: args.configPath });
  const where = everywhere ? "every project" : root;
  if (command === "list") {
    const before = everywhere ? everywhereSources(homedir) : sessionSources(root, homedir);
    out(`Chats ctxfile may read about ${where}:\n${SESSION_SOURCES.map((tool) => `  ${tool.padEnd(12)} ${before.includes(tool) ? "on" : "off"}`).join("\n")}`);
    return;
  }
  if (command !== "on" && command !== "off") throw new Error(`unknown command "${command}"; use on, off or no command (see 'ctxfile --help')`);

  const chosen = named.length === 0 ? [...SESSION_SOURCES] : named.map(toSource);
  if (command === "on" && !(await confirm(`Let ctxfile read your chats from ${chosen.join(", ")} about ${where}? Excerpts then go to the AI tools that use ctxfile here, with the secrets it recognizes taken out.`))) {
    out("ctxfile: nothing changed.");
    return;
  }
  // The question can stay open for long, so the change is made to the choice as it is now.
  const now = changeSessionSources(everywhere ? "everywhere" : root, { [command]: chosen }, homedir);
  out(`ctxfile: ${command === "on" ? "reading" : "no longer reading"} chats from ${chosen.join(", ")} for ${where}. On now: ${now.join(", ") || "none"}.`);
}

function toSource(name: string): SessionSource {
  const source = SESSION_SOURCES.find((tool) => tool === name);
  if (!source) throw new Error(`unknown tool "${name}"; use ${SESSION_SOURCES.join(", ")}`);
  return source;
}

/** What the former add-on's installer wrote into its folder. */
const ADD_ON_NAME = "ctxfile-pro-install";
const ADD_ON_ARCHIVE = "ctxfile-pro.tgz";
/** Where it prepared an update, or put the version before that; left behind when it was stopped. */
const ADD_ON_FOLDER = /^pro(-staging-[A-Za-z0-9]{6}(-previous)?)?$/;

const isAddOnManifest = (file: string): boolean => {
  try {
    return (JSON.parse(readFileSync(file, "utf8")) as { name?: unknown } | null)?.name === ADD_ON_NAME;
  } catch {
    return false;
  }
};

function isAddOnFile(folder: string, name: string): boolean {
  const file = path.join(folder, name);
  if (name === ADD_ON_ARCHIVE) return true;
  if (name === "node_modules") return existsSync(path.join(file, "@ctxfile"));
  return (name === "package.json" || name === "package-lock.json") && isAddOnManifest(file);
}

/** What the former paid version left behind, its folders that hold nothing else, and what in them isn't from it. */
function findLeftovers(homedir: string): { ours: string[]; folders: string[]; theirs: string[] } {
  const base = path.join(homedir, ".ctxfile");
  const names = existsSync(base) ? readdirSync(base) : [];
  const ours = ["license.key", "license-cache.key"].filter((name) => names.includes(name)).map((name) => path.join(base, name));
  const [folders, theirs]: [string[], string[]] = [[], []];
  for (const folder of names.filter((name) => ADD_ON_FOLDER.test(name)).map((name) => path.join(base, name))) {
    if (isLink(folder)) ours.push(folder);
    else if (statSync(folder).isDirectory()) {
      const inside = readdirSync(folder);
      const known = inside.filter((name) => isAddOnFile(folder, name));
      ours.push(...known.map((name) => path.join(folder, name)));
      const others = inside.filter((name) => !known.includes(name));
      if (others.length === 0) folders.push(folder);
      else if (known.length > 0) theirs.push(...others.map((name) => path.join(folder, name)));
    }
  }
  return { ours, folders, theirs };
}

const list = (files: string[]): string => files.map((file) => `  ${file}`).join("\n");

export async function runCleanup(argv: string[], { homedir = os.homedir(), out = say }: AccessDeps = {}): Promise<void> {
  const args = parse(argv, ["--yes"]);
  if (args.words.length > 0) throw new Error("cleanup takes no arguments (see 'ctxfile --help')");
  const { ours, folders, theirs } = findLeftovers(homedir);
  const found = list([...ours, ...folders]);
  const kept = theirs.length === 0 ? "" : `\nThese are not from ctxfile, so they stay:\n${list(theirs)}`;
  if (found === "") out("ctxfile: Nothing left from the former paid version.");
  else if (args.flags.has("--yes")) {
    // Never follows links: an add-on linked to a folder elsewhere loses the link, not the folder.
    for (const file of ours) rmSync(file, { recursive: true, force: true });
    for (const folder of folders) rmdirSync(folder); // goes only when it is empty
    out(`ctxfile: removed\n${found}${kept}`);
  } else {
    out(`Left from the former paid version, no longer used:\n${found}${kept}\nRemove them with: ctxfile cleanup --yes`);
  }
}

function isLink(file: string): boolean {
  try {
    return lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
}

/** 'activate' and 'pro' stay for one release, so an old habit or script gets an answer and does no harm. */
export function explainRetiredCommand(): void {
  say(
    "ctxfile is free now, with everything that used to be in Pro built in. There is nothing to activate or install,\n" +
      "and nothing on this computer was changed. Your saved memory and playbooks work as before.\n" +
      "  To let ctxfile read the chats of your other AI tools:  ctxfile sessions on\n" +
      "  To see the old license files you can remove:           ctxfile cleanup"
  );
}
