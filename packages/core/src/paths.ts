import { readdirSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

/** The one true spelling of a path: links followed and, where the file system ignores case, the case on disk. */
export function realPath(file: string): string {
  try {
    return realpathSync.native(file);
  } catch {
    return path.resolve(file);
  }
}

/** The true path of something that may not exist yet: links are followed as far as it does. */
export function futurePath(file: string): string {
  const parent = path.dirname(file);
  if (parent === file) return file;
  try {
    return realpathSync.native(file);
  } catch {
    return path.join(futurePath(parent), path.basename(file));
  }
}

function beneath(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/** Whether `child` is `parent` or lies beneath it, however both are written. */
export function isWithin(child: string, parent: string): boolean {
  return beneath(child, parent) || beneath(realPath(child), realPath(parent));
}

/** What is left of a name or path when separators, punctuation and case don't count. */
export const loosely = (name: string): string => name.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase();

const MAX_DEPTH = 64;

function isFolder(file: string): boolean {
  try {
    return statSync(file).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Whether another folder on this computer turns into the same name as `root`
 * once its separators and punctuation become dashes, as in x/my-app and
 * x/my/app. Only folders whose name begins like the root's are looked into.
 * True as well when that can't be told.
 */
export function hasNamesake(root: string): boolean {
  const own = realPath(root);
  const { root: top } = path.parse(path.resolve(root));
  const wanted = path.relative(top, path.resolve(root)).split(path.sep).map(loosely).filter((name) => name !== "").join("-");
  const found = new Set<string>();
  const look = (dir: string, rest: string, depth: number): void => {
    if (depth > MAX_DEPTH) throw new Error("too deep to tell");
    for (const entry of readdirSync(dir)) {
      const name = loosely(entry);
      if (name !== "" && name !== rest && !rest.startsWith(`${name}-`)) continue;
      const folder = path.join(dir, entry);
      if (!isFolder(folder)) continue;
      if (name === rest) found.add(realPath(folder));
      else look(folder, name === "" ? rest : rest.slice(name.length + 1), depth + 1);
    }
  };
  try {
    look(top, wanted, 0);
  } catch {
    return true;
  }
  return found.size !== 1 || !found.has(own);
}
