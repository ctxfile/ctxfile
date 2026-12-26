import path from "node:path";
import type { ResolvedConfig } from "./config.js";
import { futurePath, realPath } from "./paths.js";

/**
 * Tells which folders beneath `base` are ctxfile's own data, "" standing for
 * `base` itself. What walks a project or notes skips them: they hold the
 * user's approval key, chats and memories. Folders are compared by their true
 * place, so no link, spelling or exclude pattern brings them back in. The
 * folder a project's settings name counts before the user agrees to it: older
 * versions kept data there without asking.
 */
export function ownDataIn({ ownDir, cacheDir, askedCacheDir }: Pick<ResolvedConfig, "ownDir" | "cacheDir" | "askedCacheDir">, base: string): (rel: string) => boolean {
  const from = realPath(base);
  const own = new Set([ownDir, cacheDir, askedCacheDir ?? ownDir].map(futurePath));
  return (rel) => own.has(path.join(from, rel));
}
