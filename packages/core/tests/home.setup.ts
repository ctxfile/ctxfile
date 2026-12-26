import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll } from "vitest";
import { isolateEnvironment } from "./support/environment.js";

// Every test file, and every program it starts, gets a home folder of its own: never the real ~/.ctxfile.
const home = mkdtempSync(path.join(os.tmpdir(), "cb-home-"));
isolateEnvironment(process.env, home);
afterAll(() => rmSync(home, { recursive: true, force: true }));
