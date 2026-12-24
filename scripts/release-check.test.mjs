import assert from "node:assert/strict";
import test from "node:test";
import { preflight, verify, core, relay } from "./release-check.mjs";

test("preflight reports all missing credentials for selected services without revealing values", () => {
  const missing = preflight({ npm: true, site: true, registry: true, relay: false }, { CLOUDFLARE_API_TOKEN: "private" });
  assert.deepEqual(missing.sort(), ["CLOUDFLARE_ACCOUNT_ID", "MCP_PUBLISHER_PRIVATE_KEY", "NPM_TOKEN"]);
  assert.deepEqual(preflight({ ping: true }, { CLOUDFLARE_API_TOKEN: "private", CLOUDFLARE_ACCOUNT_ID: "id" }), []);
  assert.deepEqual(preflight({ relay: true }, { FLY_API_TOKEN: " " }), ["FLY_API_TOKEN"]);
});

test("a site-only or registry-only release requires the advertised npm package first", async () => {
  for (const targets of [{ site: true }, { registry: true }]) {
    const errors = await verify(targets, async () => Response.json({ version: "0.6.0" }), true);
    assert.deepEqual(errors, ["npm ctxfile expected " + core]);
  }
});

test("a successful HTTP status for stale content does not pass verification", async () => {
  const errors = await verify({ site: true }, async url => url.includes("npmjs")
    ? Response.json({ version: core })
    : new Response("ctxfile connect"));
  assert.ok(errors.some(message => message.includes("/setup.md")));
  assert.ok(errors.some(message => message.includes("/docs/tasks")));
});

test("a partial release checks only the selected targets", async () => {
  const urls = [];
  const errors = await verify({ npm: true, relay: true, registry: true }, async url => {
    urls.push(url);
    if (url.includes("modelcontextprotocol")) return Response.json({ server: { version: core } });
    if (url.includes("healthz")) return Response.json({ version: relay, key_source: "secret" });
    return Response.json({ version: url.includes("relay") ? relay : core });
  });
  assert.deepEqual(errors, []);
  assert.equal(urls.length, 4);
});

test("network errors fail checks without leaking details", async () => {
  assert.deepEqual(await verify({ relay: true }, async () => { throw new Error("private"); }), ["relay unavailable"]);
});

test("site deployments require a receiver that accepts both new event names", async () => {
  const errors = await verify({ ping: true }, async () => Response.json({ events: ["demo-copied"] }));
  assert.deepEqual(errors, ["ping worker"]);
});
