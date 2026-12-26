const word = /[\p{L}\p{N}]+/gu;
/** One space, or one mark with a space around it at most. */
const plainly = /^(?: | ?[.,:;!?'"’“”()@/&+_=-] ?)?$/;
const sameWord = (word: string, said: string) => {
  const small = said.toLowerCase();
  return word === said || word === small || word === small.charAt(0).toUpperCase() + small.slice(1);
};

const wordsIn = (text: string) => text.match(word) ?? [];
/** Whether the user said all of these words, in this order. Each word they said counts once. */
function inOrder(used: string[], task: string): boolean {
  const said = wordsIn(task);
  let next = 0;
  return used.every((item) => {
    const at = said.findIndex((other, index) => index >= next && sameWord(item, other));
    next = at + 1;
    return at >= 0;
  });
}

/**
 * Whether a text is nothing but words the user said, in the order they said them. Anything else may be
 * something an agent read on screen, and odd marks, capitals or repeated words can spell that out too.
 */
export function isSaid(text: string, task: string): boolean {
  if (!text) return true;
  const used = wordsIn(text);
  return used.length > 0 && inOrder(used, task) && text.split(word).every((gap) => plainly.test(gap) || task.includes(gap));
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

/** The part of a host the user named themselves, if they did. */
function named(host: string, task: string): string | undefined {
  const text = task.toLowerCase();
  const spelled = (text.match(/[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu) ?? [])
    // "2.5" would become an address in the user's own network.
    .filter((site) => /\p{L}/u.test(site) || site.split(".").length === 4)
    .flatMap((site) => address(site)?.hostname.replace(/^www\./, "") ?? []);
  const known = Object.entries(brands).flatMap(([name, sites]) => (new RegExp("(?<![\\p{L}\\p{N}])" + name + "(?![\\p{L}\\p{N}])", "u").test(text) ? sites : []));
  return [...spelled, ...known].filter((site) => host === site || host.endsWith("." + site)).sort((a, b) => b.length - a.length)[0];
}

const searches = /^(?:google\.[a-z.]{2,6}|bing\.com|duckduckgo\.com|ecosia\.org)$/;
/** Parts of everyday addresses that say nothing, as long as there is only one of them in each place. */
const plain = new Set(["mail", "authuser", "inbox", "search", "q", "home"]);
/** Long enough to hold more than the name of a page. */
const LONG = 60;

/** Without the first part that says nothing. A row of them could spell something. */
function telling(parts: string[]): string[] {
  const at = parts.findIndex((part) => plain.has(part));
  return parts.filter((part, index) => part && index !== at);
}
/** A project often has the name of its owner, so two equal parts next to each other count as one, once. */
function once(parts: string[]): string[] {
  const at = parts.findIndex((part, index) => index > 0 && part === parts[index - 1]);
  return parts.filter((_, index) => index !== at);
}

/**
 * An address can carry off what an agent just read, in any part of it. Once it has read something, only what
 * the user said goes without asking. Before that, only the parts that can hold a message are looked at.
 */
export function carries(url: URL, { task, read }: { task: string; read: boolean }): boolean {
  const said = (value: string) => isSaid(decoded(value), task);
  if (url.protocol === "mailto:") return !!url.search || (read && !said(url.pathname));
  const host = url.hostname.replace(/^www\./, "");
  const [keys, values] = [[...url.searchParams.keys()], [...url.searchParams.values(), url.hash.slice(1)]];
  if (searches.test(host) && url.pathname === "/search" && !url.port && !url.hash && keys.join() === "q" && (!read || values.every(said))) return false;
  const site = named(host, task);
  // A number instead of a name is usually something in the user's own network.
  if (!site && (read || /^[\d.]+$/.test(host))) return true;
  const beside = site ? host.slice(0, -site.length) : host;
  if (!read) {
    // The name of a value can hold a message as well as the value.
    if (![...keys, ...values].every((part) => plain.has(part) || said(part))) return true;
    return beside.length + url.pathname.length > LONG && !said(beside + url.pathname);
  }
  // Each part may be the user's words, and all of them together, again and again or in another order, still spell something.
  const parts = once([beside, url.port, ...telling(url.pathname.split("/")), ...telling(keys), ...telling(values)].filter(Boolean));
  return !parts.every(said) || !inOrder(parts.flatMap((part) => wordsIn(decoded(part))), task);
}
