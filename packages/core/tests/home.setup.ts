import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll } from "vitest";

// Every test file, and every program it starts, gets a home folder of its own: never the real ~/.ctxfile.
const home = mkdtempSync(path.join(os.tmpdir(), "cb-home-"));
process.env.HOME = home;
process.env.USERPROFILE = home;
afterAll(() => rmSync(home, { recursive: true, force: true }));
