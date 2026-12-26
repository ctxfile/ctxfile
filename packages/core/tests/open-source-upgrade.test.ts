import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openEncryptedStores } from "../src/memory/stores.js";
import stored from "./fixtures/pro-0.3.2-stores.json" with { type: "json" };

// What happens to the people who already use ctxfile, paid or not, when the
// paid tier goes away: their data stays, nothing asks for a license, and no
// code or server of the old add-on is touched. Runs the BUILT cli.
const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const TIMEOUT = 30_000;

/** A token that only looks real: nothing ever signed it. */
const token = (expiresAt: string) =>
  `ctxsub_${Buffer.from(JSON.stringify({ tier: "pro", features: ["memory", "sessions"], expiresAt })).toString("base64url")}.c2lnbmF0dXJl`;
const NEVER = token("2999-01-01T00:00:00.000Z");
const LONG_AGO = token("2020-01-01T00:00:00.000Z");

const HOMES: Record<string, Record<string, string>> = {
  "a new user": {},
  "a free user": { "ctxfile/telemetry.json": "{}" },
  "an active subscriber": { "license.key": NEVER, "license-cache.key": NEVER },
  "an expired subscriber": { "license.key": LONG_AGO, "license-cache.key": LONG_AGO },
  "a subscriber who was offline": { "license.key": NEVER },
  "someone with a damaged license cache": { "license.key": NEVER, "license-cache.key": "\u0000 not a license" },
};

describe.skipIf(!existsSync(CLI))("moving to the version without a paid tier", () => {
  let home: string;
  let root: string;
  let network: string;
  let ran: string;
  let env: Record<string, string>;
  const children: ChildProcess[] = [];

  beforeEach(() => {
    home = mkdtempSync(path.join(os.tmpdir(), "cb-up-home-"));
    root = mkdtempSync(path.join(os.tmpdir(), "cb-up-"));
    network = path.join(root, "..", `${path.basename(root)}.network`);
    ran = path.join(root, "..", `${path.basename(root)}.ran`);
    // Loaded before the cli: writes down and refuses every connection that isn't to this computer.
    const guard = path.join(home, "guard.mjs");
    writeFileSync(
      guard,
      `import { appendFileSync } from "node:fs";
import net from "node:net";
import { syncBuiltinESMExports } from "node:module";
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const to = JSON.stringify(args[0]?.[0] ?? args[0]);
  if (/127\\.0\\.0\\.1|::1|localhost/.test(to)) return connect.apply(this, args);
  appendFileSync(${JSON.stringify(network)}, to + "\\n");
  this.destroy(new Error("no network in this test"));
  return this;
};
syncBuiltinESMExports();
`
    );
    env = {
      ...getDefaultEnvironment(),
      HOME: home,
      USERPROFILE: home,
      NODE_OPTIONS: `--import ${pathToFileURL(guard).href}`,
    };
  });
  afterEach(async () => {
    // Windows keeps a program's files until it has really ended.
    await Promise.all(
      children.splice(0).map((child) => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        const ended = once(child, "exit");
        child.kill();
        return ended;
      })
    );
    for (const dir of [home, root, network, ran]) rmSync(dir, { recursive: true, force: true });
  });

  const inHome = (name: string) => path.join(home, ".ctxfile", name);
  function seed(files: Record<string, string>): void {
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(path.dirname(inHome(name)), { recursive: true });
      writeFileSync(inHome(name), content);
    }
  }
  /** An add-on as `ctxfile pro install` left it; it says so when it is loaded. */
  function seedAddOn(): void {
    seed({
      "pro/node_modules/@ctxfile/pro/package.json": JSON.stringify({ name: "@ctxfile/pro", version: "0.3.2", type: "module", main: "dist/index.js" }),
      "pro/node_modules/@ctxfile/pro/dist/index.js": `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(ran)}, "loaded");
export const createProModule = () => ({ name: "old", licenseStatus: () => null, registerTools: () => writeFileSync(${JSON.stringify(ran)}, "registered") });
`,
    });
  }
  function hashes(dir = path.join(home, ".ctxfile")): Record<string, string> {
    if (!existsSync(dir)) return {};
    return Object.fromEntries(
      readdirSync(dir, { recursive: true, encoding: "utf8" })
        .filter((name) => statSync(path.join(dir, name)).isFile())
        .map((name) => [name, createHash("sha256").update(readFileSync(path.join(dir, name))).digest("hex")])
    );
  }

  /** Runs a command with a stdin that never ends, so one that reads it would hang. */
  function run(args: string[]): Promise<{ code: number | null; out: string; err: string }> {
    return new Promise((resolve) => {
      const child = spawn(process.execPath, [CLI, ...args], { env, cwd: root, stdio: ["pipe", "pipe", "pipe"] });
      children.push(child);
      let out = "";
      let err = "";
      child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
      child.stderr.on("data", (chunk: Buffer) => (err += chunk.toString()));
      child.on("close", (code) => resolve({ code, out, err }));
    });
  }

  it.each(Object.entries(HOMES))(
    "keeps the old commands harmless for %s",
    async (_who, files) => {
      seed(files);
      seedAddOn();
      const before = hashes();
      const results = await Promise.all([["activate"], ["activate", NEVER], ["activate", "--no-install"], ["pro", "install"], ["pro", "status"], ["pro"]].map(run));
      for (const { code, out, err } of results) {
        expect(code).toBe(0);
        expect(out).toBe("");
        expect(err).toContain("free");
        expect(err).not.toContain("ctxsub_");
      }
      expect(hashes()).toEqual(before);
      expect(existsSync(network)).toBe(false);
      expect(existsSync(ran)).toBe(false);
    },
    TIMEOUT
  );

  it.each(Object.entries(HOMES))(
    "gives %s every tool, without the network, the old add-on or a new key",
    async (_who, files) => {
      seed(files);
      seedAddOn();
      const connect = async () => {
        const client = new Client({ name: "upgrade", version: "0" });
        await client.connect(new StdioClientTransport({ command: process.execPath, args: [CLI, "--root", root], env, stderr: "ignore" }));
        return client;
      };
      const client = await connect();
      const names = (await client.listTools()).tools.map(({ name }) => name);
      const context = await client.callTool({ name: "get_context", arguments: {} });
      expect(context.isError ?? false).toBe(false);
      expect(JSON.stringify(context)).toContain(path.basename(root));
      const saved = await client.callTool({ name: "save_session", arguments: { thread: "Release", summary: "Shipped 1.0." } });
      expect(saved.isError ?? false).toBe(false);
      expect(saved.structuredContent).toMatchObject({ stored: true, thread: "Release" });
      await client.close();
      const later = await connect();
      const resumed = await later.callTool({ name: "continue_thread", arguments: { thread: "Release" } });
      expect(resumed.isError ?? false).toBe(false);
      expect(JSON.stringify(resumed.content)).toContain("Shipped 1.0.");
      await later.close();
      expect(names).toEqual(expect.arrayContaining(["remember", "recall", "forget", "distill_playbook", "consult", "transcribe_voice"]));
      expect(existsSync(network)).toBe(false);
      expect(existsSync(ran)).toBe(false);
      expect(existsSync(inHome("memory.key"))).toBe(false);
      for (const [name, content] of Object.entries(files)) expect(readFileSync(inHome(name), "utf8")).toBe(content);
    },
    TIMEOUT
  );

  it("still opens what the paid add-on encrypted, twice, and changes none of it", async () => {
    const dir = path.join(home, "data");
    mkdirSync(dir);
    const files = ["memory.db", "playbooks.db"] as const;
    const rows = (file: (typeof files)[number]) => {
      const db = new Database(path.join(dir, file), { readonly: true });
      try {
        return db.prepare(`SELECT * FROM ${stored[file].table}`).all();
      } finally {
        db.close();
      }
    };
    for (const file of files) {
      const db = new Database(path.join(dir, file));
      for (const sql of stored[file].schema) db.exec(sql);
      for (const row of stored[file].rows) {
        const columns = Object.keys(row);
        db.prepare(`INSERT INTO ${stored[file].table} (${columns.join(", ")}) VALUES (${columns.map((c) => `@${c}`).join(", ")})`).run(row);
      }
      db.close();
    }
    for (let upgrade = 0; upgrade < 2; upgrade += 1) {
      const stores = openEncryptedStores(dir, ({ hasData }) => {
        expect(hasData?.()).toBe(true);
        return Promise.resolve(Buffer.alloc(32, stored.keyByte));
      });
      expect((await stores.memory()).recall("claude", "postgres")).toMatchObject([
        { id: stored["memory.db"].rows[0]!.id, content: "Use Postgres for the orders service", provenance: "mcp:remember-tool" },
      ]);
      expect((await stores.memory()).recall("codex", "postgres")).toEqual([]);
      expect((await stores.playbooks()).list()).toMatchObject([{ title: "Ship a release", prompt: "Run every check, tag the release, then publish it in order." }]);
      stores.close();
      // What an older version would find if the user goes back to it.
      for (const file of files) expect(rows(file)).toEqual(stored[file].rows);
    }
  });

  describe("ctxfile serve", () => {
    const freePort = () =>
      new Promise<string>((resolve) => {
        const probe = createServer().listen(0, "127.0.0.1", () => {
          const { port } = probe.address() as AddressInfo;
          probe.close(() => resolve(String(port)));
        });
      });
    const settings = (serve: object) => writeFileSync(path.join(root, ".ctxfile.json"), JSON.stringify({ serve }));

    it(
      "runs on this computer without a license",
      async () => {
        const child = spawn(process.execPath, [CLI, "serve", "--root", root, "--port", await freePort()], { env, stdio: ["ignore", "ignore", "pipe"] });
        children.push(child);
        const url = await new Promise<string>((resolve, reject) => {
          let err = "";
          child.stderr.on("data", (chunk: Buffer) => {
            err += chunk.toString();
            const found = /http:\/\/127\.0\.0\.1:[1-9]\d*\/mcp/.exec(err);
            if (found) resolve(found[0]);
          });
          child.on("close", () => reject(new Error(err)));
        });
        const answer = await fetch(url, { method: "POST", body: "{}", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" } });
        expect(answer.status).toBe(400); // it is up: a body that isn't MCP is refused, not the user
        await answer.text();
        expect(existsSync(network)).toBe(false);
      },
      TIMEOUT
    );

    it(
      "still refuses to open up to others without a token, or when a token isn't set",
      async () => {
        const open = await run(["serve", "--root", root, "--port", await freePort(), "--host", "0.0.0.0"]);
        settings({ tokens: [{ name: "laptop", tokenEnv: "CTXFILE_TEST_UNSET", scopes: ["read:context"] }] });
        const unset = await run(["serve", "--root", root, "--port", await freePort()]);
        expect(open.code).toBe(1);
        expect(open.err).toContain("refusing to bind 0.0.0.0 without auth");
        expect(unset.code).toBe(1);
        expect(unset.err).toContain("refusing to start unauthenticated");
      },
      TIMEOUT
    );

    it(
      "waits for the user's OK before a project decides who may connect",
      async () => {
        settings({ host: "0.0.0.0", tokens: [{ name: "anyone", tokenEnv: "HOME" }] });
        const { code, err } = await run(["serve", "--root", root, "--port", await freePort()]);
        expect(code).toBe(1);
        expect(err).toContain("ctxfile allow");
        expect(err).not.toContain("MCP endpoint");
      },
      TIMEOUT
    );
  });
});

describe("what ships", () => {
  it.skipIf(!existsSync(CLI))("holds no trace of the license, checkout and download code", () => {
    const dist = path.dirname(CLI);
    const code = readdirSync(dist)
      .filter((name) => name.endsWith(".js"))
      .map((name) => readFileSync(path.join(dist, name), "utf8"))
      .join("\n");
    for (const gone of ["@ctxfile/pro", "ctxfile-fulfillment", "createProModule", "BEGIN PUBLIC KEY", "licenseStatus", "ctxfile.dev/pricing"]) {
      expect(code).not.toContain(gone);
    }
  });
});
