import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { leaks, violations } from "./check-public-safe.mjs";
import { pages, preflight, verify, core, relay } from "./release-check.mjs";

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

test("every page the release looks at still says what the release looks for", () => {
  const site = new URL("../apps/web/", import.meta.url);
  const text = ["app", "components", "data", "public"].flatMap(folder =>
    readdirSync(new URL(folder + "/", site), { recursive: true })
      .filter(file => /\.(tsx?|md|txt)$/.test(file))
      .map(file => readFileSync(new URL(folder + "/" + file, site), "utf8"))).join("\n");
  assert.deepEqual(Object.entries(pages).filter(([, marker]) => !text.includes(marker)), []);
});

test("a site that still sells something does not pass", async () => {
  const everything = Object.values(pages).join(" ");
  const site = extra => async url => url.includes("npmjs") ? Response.json({ version: core })
    : url.includes("healthz") ? Response.json({ events: ["demo-copied", "prompt-copied"] })
    : new Response(everything + (new URL(url).pathname === "/pricing" ? extra : ""));
  assert.deepEqual(await verify({ site: true }, site("")), []);
  for (const offer of ["https://buy.polar.sh/x", "https://polar.sh/checkout/x", '"price":"12"', "Get Pro via Polar"]) {
    assert.deepEqual(await verify({ site: true }, site(offer)), ["ctxfile.dev/pricing"], offer);
  }
});

test("the publish guard refuses private files and lets the program through", () => {
  for (const file of ["packages/pro/src/index.ts", "FOUNDER-ACTIONS.md", "docs/TESTING.md", ".env", "dist/.env.production",
    "signing/app.p12", "keys/release.txt", "certs/dev.pem", "build/ctxfile.mobileprovision", "android/upload.keystore",
    "android/release.jks", "fulfillment/worker.ts", "billing/customers.csv", "dist/license-issuer.js", "scripts/issue-license.mjs"]) {
    assert.equal(violations([file]).length, 1, file);
  }
  assert.deepEqual(violations(["dist/cli.js", "dist/index.d.ts", "ui-dist/assets/keyboard.js", "LICENSE", "README.md",
    "package.json", "behaviors/canonical.md", "ui-dist/THIRD-PARTY-LICENSES.txt"]), []);
});

test("the publish guard reads the files too: no secrets, no paths of the person who built them, no shop", () => {
  const fake = parts => parts.join("");
  for (const text of [fake(["-----BEGIN ", "PRIVATE KEY-----\nMIIE"]), fake(["sk-ant-", "api03-", "a".repeat(40)]), fake(["gh", "p_", "a1B2".repeat(9)]),
    fake(["npm", "_", "a1B2".repeat(9)]), fake(["AK", "IA", "ABCDEFGHIJKLMNOP"]), "sources: /Users/someone/projects/ctxfile/src/a.ts",
    "/home/someone/ctxfile/a.ts", "C:\\\\Users\\\\someone\\\\ctxfile", "https://buy.polar.sh/x", "https://ctxfile-fulfillment.fly.dev/pro/download"]) {
    assert.equal(leaks(text).length, 1, text);
  }
  for (const token of [["github", "_pat_", "11ABCDE0Y0", "a1B2".repeat(12)], ["sk", "-", "a1B2".repeat(12)], ["sk", "-svcacct-", "a1B2".repeat(12)],
    ["sk", "-", "a1b2".repeat(8)], ["gh", "s_", "a1B2".repeat(12)], ["ct", "x_", "a1B2".repeat(10), "a1B"], ["nt", "n_", "a1B2".repeat(11)],
    ["xo", "xb-", "123456789012-", "a1B2".repeat(6)], ["ey", "JhbGciOiJIUzI1NiJ9.", "eyJzdWIiOiIxMjM0In0.", "a1B2".repeat(10)]]) {
    assert.deepEqual(leaks(`"value":"${fake(token)}"`), ["an access token"], token[0] + token[1]);
  }
  assert.equal(leaks(fake(["MC4CAQAwBQYDK2Vw", "BCIEI", "a1B2".repeat(10), "a1B"])).length, 1);
  assert.deepEqual(leaks("const KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----/; // sk-..., ghp_..., /Users/me, /Users/you/app"), []);
  assert.deepEqual(leaks('.sk-loading-placeholder-with-a-long-name{} "ctx_threads" /\\bgithub_pat_[A-Za-z0-9_]{20,}/ "sk-your-key-goes-here-please"'), []);
});
