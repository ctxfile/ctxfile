import { randomUUID } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isWithin, realPath } from "./paths.js";
import { UserError } from "./user-error.js";

/**
 * Writing into a project. Whoever wrote the project can have put a link where
 * ctxfile writes, leading to a file of the user's elsewhere. So every step of
 * the way is looked at before anything is written.
 */

/** Which links are followed, always only inside the project: none, those that stand for a folder, or also one Markdown file for another. */
type Links = "none" | "folders" | "markdown";

export interface PlaceOptions {
  links?: Links;
  /** What is there already must be this. */
  kind?: "file" | "folder";
}

/** Where a link in the project leads when that is in the project too; null otherwise. */
export function followInProject(link: string, root: string): string | null {
  const top = realPath(root);
  try {
    const real = realpathSync.native(link);
    const inside = path.relative(top, real);
    return isWithin(real, top) && inside.split(path.sep)[0]?.toLowerCase() !== ".git" ? real : null;
  } catch {
    return null; // leads nowhere
  }
}

/** The true path of `file`, given from the project's root, whether it exists yet or not. Refuses links that aren't accepted. */
export function placeInProject(root: string, file: string, { links = "none", kind = "file" }: PlaceOptions = {}): string {
  const top = realPath(root);
  const names = path.normalize(file).split(/[\\/]/).filter((name) => name !== "" && name !== ".");
  let place = top;
  for (const [index, name] of names.entries()) {
    const next = path.join(place, name);
    const found = lstatSync(next, { throwIfNoEntry: false });
    if (found === undefined) return path.join(place, ...names.slice(index));
    const wanted = index === names.length - 1 ? kind : "folder";
    if (found.isSymbolicLink()) {
      const accepted = links === "markdown" || (links === "folders" && wanted === "folder");
      const real = accepted ? followInProject(next, top) : null;
      if (real === null || (wanted === "file" && !/\.(md|markdown)$/i.test(real))) {
        throw new UserError(`${next} is a link. ctxfile doesn't write through it, because it can lead to other files of yours. Put a real ${wanted} there and try again.`);
      }
      place = real;
    } else place = next;
    const status = statSync(place);
    if (!(wanted === "file" ? status.isFile() : status.isDirectory())) throw new UserError(`${next} is not a ${wanted}, so ctxfile can't write there.`);
  }
  return place;
}

/** The mode a file is made with is cut down by the user's umask; this isn't. */
function setRights(file: string, rights: number): void {
  try {
    chmodSync(file, rights);
  } catch {
    // some file systems keep no rights
  }
}

/** Puts a finished new file in place in one step. A link at `target` is replaced, never written through. */
export function replaceFile(target: string, content: string, mode?: number): void {
  const before = lstatSync(target, { throwIfNoEntry: false });
  const rights = mode ?? (before?.isFile() ? before.mode & 0o777 : undefined);
  mkdirSync(path.dirname(target), { recursive: true });
  const draft = path.join(path.dirname(target), `.${path.basename(target)}.${randomUUID()}.tmp`);
  try {
    writeFileSync(draft, content, { flag: "wx", ...(rights === undefined ? {} : { mode: rights }) });
    if (rights !== undefined) setRights(draft, rights);
    renameSync(draft, target);
  } finally {
    rmSync(draft, { force: true });
  }
}
