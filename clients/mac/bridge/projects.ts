import { lstatSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";

const summary = z.object({ root: z.string().startsWith("/"), count: z.number().int().positive() });

// Core exposes listThreads for a single root. Keep cross-project discovery read-only and separate.
export function listProjects(cache: string): z.infer<typeof summary>[] {
  const file = join(cache, "ingest.db");
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return [];
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const rows = db
      .prepare(
        "SELECT root, COUNT(*) AS count FROM threads WHERE deleted=0 AND private=0 GROUP BY root ORDER BY MAX(last_active) DESC",
      )
      .all();
    return rows.flatMap((row) => {
      const value = summary.safeParse(row);
      if (!value.success || !lstatSync(value.data.root, { throwIfNoEntry: false })?.isDirectory()) return [];
      return [value.data];
    });
  } finally {
    db.close();
  }
}
