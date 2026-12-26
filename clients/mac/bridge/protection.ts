import { lstatSync, readdirSync, realpathSync, statSync, type Dirent } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import { isDeniedPath, redactContent } from "ctxfile";

export function clean(text: string): string {
  return redactContent(text).text.replace(/\b(?:xai-|AIza|ctxsub_)[\w-]{18,}/g, "[REDACTED:token]");
}

export function projectRoot(directory: string): string {
  const root = realpathSync(directory);
  if (
    root === "/" ||
    root === homedir() ||
    lstatSync(join(root, ".gitignore"), { throwIfNoEntry: false })?.isSymbolicLink()
  ) {
    throw new Error("Choose a project");
  }
  if (!lstatSync(root).isDirectory()) throw new Error("Not a folder");
  return root;
}

const secretNames = [
  ...[".env*", ".netrc", ".npmrc", "credentials", "credentials.json", ".credentials.json"],
  ...["*.pem", "*.key", "*.p8", "*.p12", "*.pfx", "*.ppk", "*.jks", "*.keystore"],
  ...["id_rsa*", "id_dsa*", "id_ecdsa*", "id_ed25519*"],
];
/** Whole folders of source code have such names too, so these are only about files wherever a client can tell. */
const secretWords = ["*credentials*", "*Credentials*"];
/** Files no agent may open, whatever it was asked or read somewhere. `*` stands for any characters. */
export const secretFiles = [...secretNames, ...secretWords];
/** The same for folders in the user's home. */
export const secretFolders = [".ssh", ".aws", ".gnupg", ".kube", ".config/gh", ".ctxfile"];
/** What clients sign in with, in the user's home. No agent has a reason to open one, not even its own. */
export const signIns: Record<string, string> = { claude: ".claude/.credentials.json", codex: ".codex/auth.json", grok: ".grok/auth.json" };

const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const expression = (pattern: string) => pattern.split("*").map(literal).join("[^/]*");
const matching = (patterns: string[], flags?: string) => new RegExp("^(?:" + patterns.map(expression).join("|") + ")$", flags);
const [secret, asListed, secretLink] = [matching(secretFiles, "i"), matching(secretFiles), matching(secretNames, "i")];
/** What ctxfile never reads itself is closed to agents as well. */
export const isSecret = (name: string) => isDeniedPath(name) || secret.test(name);

/** Filled by tools only, and often with tens of thousands of folders. */
const generated = new Set(["node_modules", ".git", ".build", "DerivedData", "Pods", "target"]);
const slashed = (path: string) => (path.endsWith(sep) ? path : path + sep);
/** Whether this is the folder itself or something in it. */
const within = (path: string, folder: string) => slashed(path).startsWith(slashed(folder));
/** The most folders that are ever closed one by one. */
const CLOSED = 300;

export const real = (path: string) => {
  try {
    // The spelling on disk, so a folder named in other capitals is still the same one.
    return realpathSync.native(path);
  } catch {
    return path;
  }
};

const folderAt = (path: string) => !!statSync(path, { throwIfNoEntry: false })?.isDirectory();

/** Folders in the user's home that are links, by where they really are. Limits often look at that place only. */
export const linkedFolders = (home = homedir()) =>
  secretFolders.flatMap((folder) => {
    const path = join(real(home), folder);
    return real(path) === path ? [] : [real(path)];
  });

/**
 * Full paths of the protected files in a project, with those their links lead to, for clients whose
 * rules don't take patterns. "skipped" are generated folders and links to other ones, "unseen" are
 * folders that couldn't be searched.
 */
export function secretsIn(root: string, { most = 300, folders = 4_000 } = {}): { files: string[]; skipped: string[]; unseen: string[] } {
  // The usual names are always there, since a client may look for them before anyone creates them.
  const files = new Set([".env", ".env.local"].map((name) => join(root, name)));
  const skipped: string[] = [];
  let unseen: string[] = [];
  const open = [root];
  const tops = new Set([root]);
  const project = real(root);
  for (const [index, folder] of open.entries()) {
    if (index >= folders) {
      unseen.push(...open.slice(index));
      break;
    }
    let entries: Dirent[];
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch {
      unseen.push(folder);
      continue;
    }
    const found: string[] = [];
    const inside: string[] = [];
    for (const entry of entries) {
      const path = join(folder, entry.name);
      const target = entry.isSymbolicLink() ? real(path) : path;
      const closed = target !== path && folderAt(target) ? (name: string) => secretLink.test(name) : isSecret;
      if (entry.isDirectory()) (generated.has(entry.name) ? skipped : inside).push(path);
      else if (closed(entry.name) || closed(basename(target))) found.push(path, target);
      else if (target !== path && folderAt(target)) {
        skipped.push(path);
        // Somewhere else, so nothing here would search it. One that contains the project never ends.
        if (within(target, project) || within(project, target) || tops.has(target)) continue;
        tops.add(target);
        inside.push(target);
      }
    }
    if (files.size + found.length > most) {
      unseen.push(folder);
      continue;
    }
    for (const path of found) files.add(path);
    open.push(...inside);
  }
  // Closing the folder above closes more than needed, but never less. The project itself has to stay open.
  const above = (folder: string) => (tops.has(folder) || dirname(folder) === root ? folder : dirname(folder));
  while (unseen.length > Math.min(most, CLOSED) && unseen.some((folder) => above(folder) !== folder)) unseen = [...new Set(unseen.map(above))];
  return { files: [...files], skipped, unseen };
}

/**
 * What to close besides the usual names inside a project: where its links lead, since the system only
 * looks at that place, and folders that couldn't be searched for links. One that contains the project
 * is left alone.
 */
export function places(root: string, folders = 20_000): string[] {
  const project = real(root);
  const { files, unseen } = secretsIn(project, { most: Infinity, folders });
  // Some clients only find the usual names in the capitals they are listed with.
  const usual = (path: string) => within(path, project) && asListed.test(basename(path));
  return [...files.filter((path) => !usual(path)), ...unseen].filter((path) => !within(project, path));
}

/** Patterns for all that is around a project. One that also means a folder on the way there would close the project itself. */
export const secretFilesAround = (root: string) => secretFiles.filter((pattern) => !real(root).split(sep).some((folder) => matching([pattern], "i").test(folder)));

/** Whether work in one folder can touch files of the other. */
export function overlap(one: string, other: string): boolean {
  const [a, b] = [real(one), real(other)];
  return within(a, b) || within(b, a);
}

/**
 * Limits for macOS to put around a client. It then refuses the protected files itself, no matter
 * how a client reads its own rules. A client that already limits itself this way can't be put in here.
 * It covers the whole client, so the one named here can still sign in.
 */
export function boundary(root: string, home: string, client?: string): string {
  const quoted = (path: string) => '"' + path.replace(/["\\]/g, "\\$&") + '"';
  const capitals = (pattern: string) => expression(pattern).replace(/[a-z]/g, (letter) => "[" + letter + letter.toUpperCase() + "]");
  const rules = (patterns: string[]) => patterns.map((pattern) => '(regex #"/' + capitals(pattern.toLowerCase()) + '$")').join(" ");
  const names = `${rules(secretNames)} (require-all (require-not (vnode-type DIRECTORY)) (require-any ${rules(secretWords)}))`;
  // Other projects have such files too. Clients keep what they sign in with in hidden folders and in Library.
  const beside = dirname(real(root));
  const around = `(subpath ${quoted(within(real(home), beside) ? real(root) : beside)})`;
  const elsewhere = `(require-all (subpath ${quoted(real(home))}) (require-not (regex #"^${literal(real(home))}/([.][^/]+|Library)/")))`;
  const others = Object.entries(signIns).flatMap(([name, file]) => (name === client ? [] : [join(real(home), file)]));
  const closed = [...secretFolders.map((folder) => join(real(home), folder)), ...others, ...linkedFolders(home), ...places(root)];
  const folders = closed.map((path) => "(subpath " + quoted(path) + ")").join(" ");
  return [
    "(version 1)",
    "(allow default)",
    `(deny file-read-data file-write* (require-all (require-any ${around} ${elsewhere}) (require-any ${names})))`,
    `(deny file-read-data file-write* ${folders})`,
  ].join("\n");
}
