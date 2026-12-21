import { expect, it } from "vitest";
import worker from "../src/index.ts";

const base = "https://ping.ctxfile.dev/v1/";
function receiver() {
  const storage = new Map();
  const env = {
    STATS_TOKEN: "fixture",
    PINGS: {
      async list({ prefix }) {
        return {
          list_complete: true,
          keys: Array.from(storage, ([name, entry]) => ({ name, metadata: entry.metadata }))
            .filter(({ name }) => name.startsWith(prefix)),
        };
      },
      async get(key) { return storage.get(key)?.value; },
      async put(key, value, { metadata }) { storage.set(key, { metadata, value }); },
    },
  };
  return {
    storage,
    event: (name, origin = "https://ctxfile.dev") => worker.fetch(new Request(base + "event", {
      method: "POST", headers: { origin }, body: JSON.stringify({ name, label: "home" }),
    }), env),
    stats: (token = "fixture") => worker.fetch(new Request(base + "stats", {
      headers: { authorization: "Bearer " + token },
    }), env),
  };
}

it("measures demo and prompt copies separately and rejects unknown events and origins", async () => {
  const { stats, event } = receiver();
  expect((await event("demo-copied")).status).toBe(204);
  expect((await event("prompt-copied")).status).toBe(204);
  expect((await event("prompt-copied")).status).toBe(204);
  expect((await event("unknown")).status).toBe(400);
  expect((await event("setup-copied", "https://example.org")).status).toBe(403);
  expect((await stats("invalid")).status).toBe(401);
  expect((await (await stats()).json()).siteEvents.last30Days).toEqual({
    "demo-copied:home": 1, "prompt-copied:home": 2,
  });
});

it("separates repeat resumes from distinct threads, legacy clients and inactive installs", async () => {
  const { stats, storage } = receiver();
  const today = new Date().toISOString().slice(0, 10);
  const old = "2020-01-01";
  const add = (name, record) => storage.set("i:" + name, {
    metadata: { f: today, l: today, version: "0.7.0", os: "linux", ...record },
  });
  add("one", { u: [1, 1, 2, 1] });
  add("two", { f: old, u: [2, 2, 2, 1] });
  add("legacy", { f: old });
  add("inactive", { f: old, l: old, u: [3, 3, 3, 3] });
  expect(await (await stats()).json()).toMatchObject({
    weeklyActiveInstalls: 3, returningWeeklyInstalls: 2, knownInstalls: 4,
    gate: {
      reportingInstalls: 2, installsWithCrossVendorThread: 2,
      installsWithRepeatCrossVendorThreads: 1, installsWithRepeatHandoffResumes: 2,
      totals: { handoffs_resumed_cross_vendor_30d: 4 },
    },
  });
});

it("advertises the supported event names without recording any visits or exposing stats", async () => {
  const res = await worker.fetch(new Request("https://ping.ctxfile.dev/healthz"), {});
  expect(res.status).toBe(200);
  const result = await res.json();
  expect(Object.keys(result)).toEqual(["events"]);
  expect(result.events).toEqual(expect.arrayContaining(["prompt-copied", "demo-copied", "setup-copied"]));
});
