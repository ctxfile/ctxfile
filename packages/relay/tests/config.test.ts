import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { relayPublicUrl } from "../src/config.js";

describe("the address a relay gives to others", () => {
  const at = { host: "127.0.0.1", port: 5959 };

  it("is what its owner set, without a slash at the end", () => {
    expect(relayPublicUrl(at, { CTXFILE_RELAY_PUBLIC_URL: "https://relay.example/", FLY_APP_NAME: "mine" })).toBe("https://relay.example");
  });

  it("is its own app's address on Fly", () => {
    expect(relayPublicUrl(at, { FLY_APP_NAME: "my-relay" })).toBe("https://my-relay.fly.dev");
  });

  it("is where it listens otherwise", () => {
    expect(relayPublicUrl(at, {})).toBe("http://127.0.0.1:5959");
    expect(relayPublicUrl(at, { CTXFILE_RELAY_PUBLIC_URL: "" })).toBe("http://127.0.0.1:5959");
  });

  it.each(["::1", "::", "fe80::1"])("is one that can be opened, also for %s", (host) => {
    const url = relayPublicUrl({ host, port: 5959 }, {});
    expect(url).toBe(`http://[${host}]:5959`);
    expect(new URL(`${url}/mcp`).port).toBe("5959");
  });

  it("is never somebody else's in the settings that people copy", () => {
    const settings = readFileSync(path.join(__dirname, "..", "fly.toml"), "utf8").replace(/^\s*#.*$/gm, "");
    expect(settings).not.toContain("sync.ctxfile.dev");
  });
});
