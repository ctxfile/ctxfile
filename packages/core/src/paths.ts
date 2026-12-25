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

function beneath(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/** Whether `child` is `parent` or lies beneath it, however both are written. */
export function isWithin(child: string, parent: string): boolean {
  return beneath(child, parent) || beneath(realPath(child), realPath(parent));
}

const loosely = (name: string): string => name.replace(/[^a-zA-Z0-9]+/g, "-").toLowerCase();

function subfolders(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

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
 */
export function hasNamesake(root: string): boolean {
  const own = realPath(root);
  const { root: top } = path.parse(path.resolve(root));
  const look = (dir: string, rest: string): boolean =>
    subfolders(dir).some((entry) => {
      const name = loosely(entry);
      if (name !== rest && !rest.startsWith(`${name}-`)) return false;
      const folder = path.join(dir, entry);
      if (!isFolder(folder)) return false;
      return name === rest ? realPath(folder) !== own : look(folder, rest.slice(name.length + 1));
    });
  return look(top, loosely(path.relative(top, path.resolve(root))));
}
