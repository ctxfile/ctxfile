import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";

const clients = JSON.parse(readFileSync(new URL("../apps/web/lib/clients.json", import.meta.url)));
const ids = new Set(clients.map(client => client.id));
function isPair(key) {
  if (!key.startsWith("setup-copied:")) return false;
  const [start, end, extra] = key.slice("setup-copied:".length).split(" ");
  return extra === undefined && ids.has(start) && ids.has(end) && start !== end;
}

function siteActions(events, supported = []) {
  if (!events) return null;
  const total = name => Object.entries(events)
    .filter(([key]) => key === name || key.startsWith(name + ":"))
    .reduce((sum, [, count]) => sum + count, 0);
  return {
    interactiveResumes: total("demo-opened:handoff"),
    demoCopies: supported.includes("demo-copied") ? total("demo-copied") : null,
    setupCopies: total("setup-copied"),
    savePromptCopies: supported.includes("prompt-copied") ? total("prompt-copied:save") : null,
    resumePromptCopies: supported.includes("prompt-copied") ? total("prompt-copied:resume") : null,
    checkoutClicks: total("pricing-cta"),
    setupByPair: Object.fromEntries(Object.entries(events).filter(([key]) => isPair(key))),
  };
}

export async function report({ token, now = Date.now(), request = fetch } = {}) {
  const daysAgo = days => new Date(now - days * 86_400_000).toISOString().slice(0, 10);
  const period = daysAgo(30) + ":" + daysAgo(1);
  async function get(url, headers) {
    try {
      const response = await request(url, { headers, signal: AbortSignal.timeout(10000), redirect: "error" });
      return response.ok ? await response.json() : null;
    } catch {
      return null;
    }
  }
  const [github, npm, stats] = await Promise.all([
    get("https://api.github.com/repos/ctxfile/ctxfile"),
    get("https://api.npmjs.org/downloads/point/" + period + "/ctxfile"),
    token ? get("https://ping.ctxfile.dev/v1/stats", { authorization: "Bearer " + token }) : null,
  ]);
  return {
    asOf: daysAgo(0),
    githubStars: github?.stargazers_count ?? null,
    npmPeriod: period,
    npmDownloads: npm?.downloads ?? null,
    site: siteActions(stats?.siteEvents?.last30Days, stats?.supportedEvents),
    optIn: stats ? {
      weeklyActiveInstalls: stats.weeklyActiveInstalls ?? null,
      returningWeeklyInstalls: stats.returningWeeklyInstalls ?? null,
      reportingUsage: stats.gate?.reportingInstalls ?? null,
      withCrossVendorThread: stats.gate?.installsWithCrossVendorThread ?? null,
      repeatThreads: stats.gate?.installsWithRepeatCrossVendorThreads ?? null,
      repeatHandoffResumes: stats.gate?.installsWithRepeatHandoffResumes ?? null,
    } : null,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const token = process.env.CTXFILE_STATS_TOKEN;
  const data = await report({ token });
  process.stdout.write(JSON.stringify(data, null, 2) + "\n");
  if (!token) console.error("Site actions and opt-in usage require CTXFILE_STATS_TOKEN. Unavailable metrics appear as null.");
  if (data.githubStars === null || data.npmDownloads === null || (token && !data.optIn)) {
    console.error("Some services did not return data. Check access and try again.");
    process.exitCode = 1;
  }
}
