import assert from "node:assert/strict";
import test from "node:test";
import { report } from "./traction.mjs";

test("public report uses the last 30 complete UTC days and keeps private metrics unknown", async () => {
  const calls = [];
  const result = await report({
    now: Date.parse("2026-02-02T03:00Z"),
    request: async (url, options) => {
      calls.push(url);
      assert.equal(options.headers?.authorization, undefined);
      return Response.json({ downloads: 201, stargazers_count: 10 });
    },
  });
  assert.equal(calls.length, 2);
  assert.ok(calls.some(url => url.endsWith("2026-01-03:2026-02-01/ctxfile")));
  assert.equal(result.npmDownloads, 201);
  assert.equal(result.githubStars, 10);
  assert.equal(result.optIn, null);
  assert.equal(result.site, null);
});

test("authorized report separates first-party actions from installs and handles incomplete stats", async () => {
  const result = await report({ token: "private", request: async (url, options) => {
    if (url === "https://ping.ctxfile.dev/v1/stats") {
      assert.equal(options.headers.authorization, "Bearer private");
      return Response.json({
        supportedEvents: ["prompt-copied", "demo-copied"], weeklyActiveInstalls: 12,
        gate: { reportingInstalls: 9, installsWithRepeatCrossVendorThreads: 3 },
        siteEvents: { last30Days: {
          "setup-copied:Claude Code": 2, "setup-copied:cursor codex": 12, "setup-copied:codex cursor": 7,
          "prompt-copied:resume": 4, "pricing-cta:Pro": 1,
        } },
      });
    }
    assert.equal(options.headers?.authorization, undefined);
    throw new Error("offline");
  }});
  assert.equal(result.githubStars, null);
  assert.equal(result.optIn.weeklyActiveInstalls, 12);
  assert.equal(result.optIn.repeatThreads, 3);
  assert.equal(result.optIn.returningWeeklyInstalls, null);
  assert.equal(result.site.setupCopies, 21);
  assert.equal(Object.keys(result.site.setupByPair).length, 2);
  assert.equal(result.site.resumePromptCopies, 4);
  assert.ok(!("checkoutClicks" in result.site), "nothing is sold any more");
  assert.ok(!JSON.stringify(result).includes("private"));
});

test("legacy receivers have no evidence of demo or prompt copy volume", async () => {
  const result = await report({ token: "fixture", request: async () => Response.json({ siteEvents: { last30Days: {} } }) });
  assert.equal(result.site.demoCopies, null);
  assert.equal(result.site.resumePromptCopies, null);
});
