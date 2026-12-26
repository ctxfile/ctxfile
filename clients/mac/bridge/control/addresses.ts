const word = /[\p{L}\p{N}]+/gu;
/** One space, or one mark with a space around it at most. */
const plainly = /^(?: | ?[.,:;!?'"’“”()@/&+_=-] ?)?$/;
const sameWord = (word: string, said: string) => {
  const small = said.toLowerCase();
  return word === said || word === small || word === small.charAt(0).toUpperCase() + small.slice(1);
};

const wordsIn = (text: string) => text.match(word) ?? [];
/** Where the user said these words, if they said all of them in this order. Each word they said counts once. */
function placesOf(used: string[], said: string[]): number[] | undefined {
  let next = 0;
  const places = used.map((item) => {
    const at = said.findIndex((other, index) => index >= next && sameWord(item, other));
    next = at + 1;
    return at;
  });
  return places.includes(-1) ? undefined : places;
}

/**
 * Whether a text is nothing but words the user said, in the order they said them. Anything else may be
 * something an agent read on screen, and odd marks, capitals or repeated words can spell that out too.
 */
export function isSaid(text: string, task: string): boolean {
  if (!text) return true;
  const used = wordsIn(text);
  return used.length > 0 && !!placesOf(used, wordsIn(task)) && text.split(word).every((gap) => plainly.test(gap) || task.includes(gap));
}
/** The same words with the user's own capitals and marks, or nothing if the user didn't say them. */
export function asSaid(text: string, task: string): string | undefined {
  const [said, gaps] = [wordsIn(task), task.split(word)];
  const places = isSaid(text, task) ? (placesOf(wordsIn(text), said) ?? []) : [];
  const spelled = places.map((place, index) => (index === 0 ? "" : place === (places[index - 1] ?? 0) + 1 ? gaps[place] : " ") + (said[place] ?? ""));
  return spelled.join("").replace(/\s+/g, " ") || undefined;
}

function decoded(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** A web or email address, or nothing if it isn't one to open. */
export function address(value: string): URL | undefined {
  const text = /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : "https://" + value;
  if (!URL.canParse(text)) return;
  const url = new URL(text);
  if (url.protocol === "mailto:") return url;
  return /^https?:$/.test(url.protocol) && url.hostname.includes(".") && !url.username && !url.password ? url : undefined;
}

/** What a browser would take for an address when it is typed and Return follows. */
export function typedAddress(text: string): URL | undefined {
  const value = text.trim();
  return /\s/.test(value) || !/^https?:|^[^/?#]*\.\p{L}{2,}(?:[:/?#]|$)|^\d+(?:\.\d+){3}/iu.test(value) ? undefined : address(value);
}
/** Addresses that run something or open a file instead of a page. */
export const isTrick = (text: string) => /^\s*(?:javascript|data|file|blob|vbscript|view-source|about|chrome|edge|brave|[a-z.-]+-extension):/i.test(text);

/** What people say instead of an address. A site that isn't here has to be named in full. */
const brands: Record<string, string[]> = {
  gmail: ["mail.google.com"],
  google: ["google.com"],
  "google calendar": ["calendar.google.com"],
  "google docs": ["docs.google.com"],
  "google drive": ["drive.google.com"],
  "google maps": ["maps.google.com"],
  youtube: ["youtube.com"],
  outlook: ["outlook.live.com", "outlook.office.com"],
  icloud: ["icloud.com"],
  apple: ["apple.com"],
  microsoft: ["microsoft.com"],
  github: ["github.com"],
  gitlab: ["gitlab.com"],
  twitter: ["x.com"],
  facebook: ["facebook.com"],
  instagram: ["instagram.com"],
  linkedin: ["linkedin.com"],
  reddit: ["reddit.com"],
  whatsapp: ["web.whatsapp.com"],
  telegram: ["web.telegram.org"],
  discord: ["discord.com"],
  slack: ["slack.com", "app.slack.com"],
  zoom: ["zoom.us"],
  notion: ["notion.so", "notion.com"],
  figma: ["figma.com"],
  linear: ["linear.app"],
  vercel: ["vercel.com"],
  cloudflare: ["dash.cloudflare.com", "cloudflare.com"],
  stripe: ["dashboard.stripe.com", "stripe.com"],
  paypal: ["paypal.com"],
  dropbox: ["dropbox.com"],
  amazon: ["amazon.com"],
  ebay: ["ebay.com"],
  netflix: ["netflix.com"],
  spotify: ["open.spotify.com", "spotify.com"],
  wikipedia: ["wikipedia.org", "en.wikipedia.org"],
  chatgpt: ["chatgpt.com"],
  claude: ["claude.ai"],
  grok: ["grok.com"],
  gemini: ["gemini.google.com"],
};

const bare = (host: string) => host.replace(/^www\./, "");
/** Every address the user gave, by its name or in full, and the front page of each site. */
function given(task: string): URL[] {
  const spelled = (task.match(/(?:https?:\/\/)?[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+(?::\d+)?(?:[/?#][^\s"“”<>]*)?/giu) ?? []).flatMap((found) => {
    const site = found.replace(/[.,:;!?)\]'’]+$/, "");
    const [host = ""] = site.replace(/^https?:\/\//i, "").split(/[:/?#]/);
    if (/\p{L}/u.test(host)) return address(site) ?? [];
    // "2.5" would become an address in the user's own network. What really is there rarely has a certificate.
    return host.split(".").length === 4 ? (address(host === site ? "http://" + site : site) ?? []) : [];
  });
  const people = (task.match(/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu) ?? []).flatMap((person) => address("mailto:" + person) ?? []);
  const known = Object.entries(brands).flatMap(([name, sites]) => (new RegExp("(?<![\\p{L}\\p{N}])" + name + "(?![\\p{L}\\p{N}])", "iu").test(task) ? sites : []));
  return [...[...spelled, ...known.map((site) => new URL("https://" + site))].flatMap((url) => [url, new URL("/", url)]), ...people];
}

const searches = /^(?:google\.[a-z.]{2,6}|bing\.com|duckduckgo\.com|ecosia\.org)$/;
const engines: Record<string, string> = { google: "https://www.google.com/search", bing: "https://www.bing.com/search", duckduckgo: "https://duckduckgo.com/", ecosia: "https://www.ecosia.org/search" };
export function search(words: string, engine = "google"): URL | undefined {
  const url = address(engines[engine] ?? "");
  url?.searchParams.set("q", words);
  return url;
}
export const isSearch = (url: URL) => searches.test(bare(url.hostname)) && url.searchParams.has("q");

/**
 * What still opens without a question once an agent has read something: an address the user gave, the front
 * page of its site, or a search for their words. It is always put together from what the user said, because
 * every other way to write it could carry off what was read.
 */
export function theirs(url: URL, task: string): URL | undefined {
  const same = ({ host, pathname, search, hash }: URL) => (bare(host) + pathname.replace(/\/$/, "") + search + hash).toLowerCase();
  const own = given(task).find((other) => other.protocol.startsWith("http") === url.protocol.startsWith("http") && same(other) === same(url));
  if (own || !isSearch(url)) return own;
  const words = url.searchParams.size === 1 && !url.port && !url.hash && /^\/(?:search)?$/.test(url.pathname) ? asSaid(url.searchParams.get("q") ?? "", task) : undefined;
  return words ? search(words, bare(url.hostname).split(".")[0]) : undefined;
}

/** Parts of everyday addresses that say nothing. */
const plain = new Set(["mail", "authuser", "inbox", "search", "q", "home"]);
/** Long enough to hold more than the name of a page. */
const LONG = 60;

/** Whether an address has a part that can hold a message. This is only enough as long as an agent has read nothing. */
export function carries(url: URL, task: string): boolean {
  if (url.protocol === "mailto:") return !!url.search;
  const said = (value: string) => isSaid(decoded(value), task);
  const host = bare(url.hostname);
  const keys = [...url.searchParams.keys()];
  if (searches.test(host) && url.pathname === "/search" && !url.port && !url.hash && keys.join() === "q") return false;
  // The part of the host the user named themselves, if they did.
  const site = given(task)
    .map(({ hostname }) => bare(hostname))
    .filter((name) => name && (host === name || host.endsWith("." + name)))
    .sort((a, b) => b.length - a.length)[0];
  // A number instead of a name is usually something in the user's own network.
  if (!site && /^[\d.]+$/.test(host)) return true;
  // The name of a value can hold a message as well as the value.
  if (![...keys, ...url.searchParams.values(), url.hash.slice(1)].every((part) => plain.has(part) || said(part))) return true;
  const rest = (site ? host.slice(0, -site.length) : host) + url.pathname;
  return rest.length > LONG && !said(rest);
}
