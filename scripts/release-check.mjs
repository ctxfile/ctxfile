import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const version = name => JSON.parse(readFileSync(new URL("../packages/" + name + "/package.json", import.meta.url))).version;
export const core = version("core");
export const relay = version("relay");

export function preflight(targets, env) {
  const required = [];
  if (targets.npm) required.push("NPM_TOKEN");
  if (targets.relay) required.push("FLY_API_TOKEN");
  if (targets.site || targets.ping) required.push("CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN");
  if (targets.registry) required.push("MCP_PUBLISHER_PRIVATE_KEY");
  return required.filter(name => !env[name]?.trim());
}

export const pages = {
  "/": "ctxfile@latest demo",
  "/docs": "ctxfile@latest demo",
  "/mac": "ctxfile for Mac",
  "/docs/mac": "Set up ctxfile for Mac",
  "/docs/providers": "Provider sign-in",
  "/docs/lead": "Switch leads mid-task",
  "/blog/switching-leads-chatgpt-gemini": "Cedar Pulse",
  "/docs/tasks": "post_task",
  "/docs/clients": "Choose which tools to connect",
  "/docs/cli": "ctxfile demo",
  "/pricing": "ctxfile is free. All of it.",
  "/welcome": "You have everything",
  "/setup.md": "~/.ctxfile/client-backups",
  "/llms.txt": "ctxfile@latest demo",
  "/security": "Security overview",
};

/** Nothing is for sale. A page that still offers something is an old one. */
const OFFER = /polar\.sh|"price":\s*"[1-9]|Get Pro\b/;

export async function verify(targets, request = fetch, prerequisitesOnly = false) {
  const checks = [];
  const check = async (label, url, validate) => {
    try {
      const response = await request(url, { signal: AbortSignal.timeout(15000) });
      if (!response.ok) return label + " unavailable";
      if (!await validate(response)) return label;
      return null;
    } catch {
      return label + " unavailable";
    }
  };
  if (targets.npm || targets.site || targets.registry) {
    checks.push(check("npm ctxfile expected " + core, "https://registry.npmjs.org/ctxfile/latest",
      async res => (await res.json()).version === core));
  }
  if (!prerequisitesOnly) {
    if (targets.npm) checks.push(check("npm relay expected " + relay, "https://registry.npmjs.org/@ctxfile%2Frelay/latest",
      async res => (await res.json()).version === relay));
    if (targets.relay) checks.push(check("relay", "https://ctxfile-relay.fly.dev/healthz", async res => {
      const health = await res.json();
      return health.version === relay && health.key_source === "secret";
    }));
    if (targets.registry) checks.push(check("MCP Registry expected " + core,
      "https://registry.modelcontextprotocol.io/v0.1/servers/dev.ctxfile%2Fctxfile/versions/latest",
      async res => (await res.json()).server?.version === core));
    if (targets.site) {
      for (const [path, marker] of Object.entries(pages)) {
        checks.push(check("ctxfile.dev" + path, "https://ctxfile.dev" + path, async res => {
          const text = await res.text();
          return text.includes(marker) && !OFFER.test(text);
        }));
      }
    }
    if (targets.ping || targets.site) checks.push(check("ping worker", "https://ping.ctxfile.dev/healthz", async res => {
      const { events } = await res.json();
      return ["demo-copied", "prompt-copied"].every(name => events?.includes(name));
    }));
  }
  return (await Promise.all(checks)).filter(Boolean);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mode = process.argv[2];
  const targets = process.env.RELEASE_TARGETS
    ? JSON.parse(process.env.RELEASE_TARGETS)
    : { npm: true, site: true, relay: true, registry: true, ping: true };
  if (!["preflight", "verify", "require-core"].includes(mode)) throw new Error("Select preflight, verify or require-core");
  const failures = mode === "preflight" ? preflight(targets, process.env) : await verify(targets, fetch, mode === "require-core");
  if (failures.length) {
    console.error("Release checks failed\n" + failures.map(failure => "  - " + failure).join("\n"));
    process.exitCode = 1;
  } else console.log("Release checks passed (" + mode + ")");
}
