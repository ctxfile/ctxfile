import { isSaid } from "./addresses.js";

/**
 * What agents may do in an app.
 * never: it runs commands, keeps passwords or decides what programs may do, so an agent could lift its own limits there.
 * own: what is typed stays between the user and the app until something is sent.
 * shared: other people may have the same document open and see what is typed right away.
 * page: whoever made the page in it can read what is typed.
 * ask: nobody has looked at it yet. It takes a yes, once for each task.
 */
export type Reach = "never" | "own" | "shared" | "page" | "ask";

const never = [
  // Terminals and code editors
  ...["com.apple.Terminal", "com.googlecode.iterm2", "dev.warp.", "com.mitchellh.ghostty", "net.kovidgoyal.kitty", "org.alacritty", "io.alacritty", "com.github.wez.", "co.zeit.hyper", "org.tabby", "com.cmuxterm.", "com.superset."],
  ...["com.microsoft.VSCode", "com.visualstudio.", "com.vscodium", "com.todesktop.", "com.exafunction.", "dev.zed.", "com.jetbrains.", "com.apple.dt.", "com.sublimetext.", "com.barebones.", "com.panic.", "com.google.android.studio", "org.python.", "org.vim.", "org.gnu.", "com.neovide.", "com.github.atom", "com.postmanlabs.", "com.docker."],
  // Things that start other things
  ...["com.apple.ScriptEditor", "com.apple.Automator", "com.apple.shortcuts", "com.apple.Spotlight", "com.apple.apps.launcher", "com.apple.siri", "com.apple.AppStore", "com.apple.ActivityMonitor", "com.apple.DiskUtility", "com.apple.Console"],
  ...["com.raycast.", "com.runningwithcrayons.", "com.stairways.", "org.hammerspoon.", "org.pqrs.", "com.hegenberg.", "com.contextsformac.", "at.obdev."],
  // Other computers, phones and agents
  ...["com.apple.ScreenSharing", "com.apple.RemoteDesktop", "com.apple.ScreenContinuity", "com.microsoft.rdc", "com.teamviewer.", "com.anydesk.", "com.philandro.", "com.parallels.", "com.vmware.", "com.utmapp.", "org.virtualbox."],
  ...["com.anthropic.", "com.openai.", "com.google.antigravity", "com.google.gemini", "ai.x.", "ai.perplexity.", "ai.opencode.", "com.anysphere.", "com.nousresearch.", "com.block.goose", "com.electron.ollama", "ai.elementlabs.", "com.trycua.", "dev.ctxfile."],
  // Passwords and the system itself
  ...["com.apple.keychainaccess", "com.apple.Passwords", "com.1password.", "com.agilebits.", "com.bitwarden.", "com.lastpass.", "com.dashlane.", "org.keepass", "me.proton.pass"],
  ...["com.apple.systempreferences", "com.apple.SecurityAgent", "com.apple.loginwindow", "com.apple.coreservices.", "com.apple.UserNotificationCenter"],
].map((id) => id.toLowerCase());

const pages: Record<string, string[]> = {
  "com.apple.Safari": ["Safari"],
  "com.google.Chrome": ["Google Chrome", "Chrome"],
  "com.microsoft.edgemac": ["Microsoft Edge", "Edge"],
  "org.mozilla.firefox": ["Firefox"],
  "company.thebrowser.Browser": ["Arc"],
  "company.thebrowser.dia": ["Dia"],
  "com.brave.Browser": ["Brave Browser", "Brave"],
  "com.vivaldi.Vivaldi": ["Vivaldi"],
  "com.operasoftware.Opera": ["Opera"],
  "com.duckduckgo.macos.browser": ["DuckDuckGo"],
  "com.kagi.kagimacOS": ["Orion"],
};
const own: Record<string, string[]> = {
  "com.apple.mail": ["Mail"],
  "com.apple.iCal": ["Calendar"],
  "com.apple.AddressBook": ["Contacts"],
  "com.apple.MobileSMS": ["Messages"],
  "com.apple.FaceTime": ["FaceTime"],
  "com.apple.Maps": ["Maps"],
  "com.apple.Music": ["Music"],
  "com.apple.podcasts": ["Podcasts"],
  "com.apple.TV": ["TV"],
  "com.apple.iBooksX": ["Books"],
  "com.apple.Photos": ["Photos"],
  "com.apple.Preview": ["Preview"],
  "com.apple.TextEdit": ["TextEdit"],
  "com.apple.Stickies": ["Stickies"],
  "com.apple.VoiceMemos": ["Voice Memos", "VoiceMemos"],
  "com.apple.weather": ["Weather"],
  "com.apple.stocks": ["Stocks"],
  "com.apple.news": ["News"],
  "com.apple.clock": ["Clock"],
  "com.apple.calculator": ["Calculator"],
  "com.apple.Dictionary": ["Dictionary"],
  "com.microsoft.Outlook": ["Microsoft Outlook", "Outlook"],
  "com.microsoft.teams2": ["Microsoft Teams", "Teams"],
  "com.tinyspeck.slackmacgap": ["Slack"],
  "us.zoom.xos": ["zoom.us", "Zoom"],
  "com.hnc.Discord": ["Discord"],
  "net.whatsapp.WhatsApp": ["WhatsApp"],
  "ru.keepcoder.Telegram": ["Telegram"],
  "org.whispersystems.signal-desktop": ["Signal"],
  "md.obsidian": ["Obsidian"],
  "com.spotify.client": ["Spotify"],
  "com.culturedcode.ThingsMac": ["Things", "Things3"],
  "com.flexibits.fantastical2.mac": ["Fantastical"],
};
const shared: Record<string, string[]> = {
  "com.apple.Notes": ["Notes"],
  "com.apple.reminders": ["Reminders"],
  "com.apple.freeform": ["Freeform"],
  "com.apple.iWork.Pages": ["Pages"],
  "com.apple.iWork.Numbers": ["Numbers"],
  "com.apple.iWork.Keynote": ["Keynote"],
  "com.microsoft.Word": ["Microsoft Word", "Word"],
  "com.microsoft.Excel": ["Microsoft Excel", "Excel"],
  "com.microsoft.Powerpoint": ["Microsoft PowerPoint", "PowerPoint"],
  "com.microsoft.onenote.mac": ["Microsoft OneNote", "OneNote"],
  "notion.id": ["Notion"],
  "com.figma.Desktop": ["Figma"],
  "com.linear": ["Linear"],
};
const lower = (ids: Record<string, string[]>) => Object.keys(ids).map((id) => id.toLowerCase());
const [ownIDs, sharedIDs, pageIDs] = [lower(own), lower(shared), lower(pages)];
/** Finder opens folders, and anything in them once the user agrees to that. */
const names = new Set([...Object.values(own), ...Object.values(shared), ...Object.values(pages), ["Finder"]].flat().map((name) => name.toLowerCase()));

export function reachOf(bundle: string | undefined): Reach {
  const id = bundle?.toLowerCase();
  if (!id || never.some((start) => id.startsWith(start))) return "never";
  if (ownIDs.includes(id)) return "own";
  if (sharedIDs.includes(id)) return "shared";
  // Other editions of a browser, and websites installed as an app, start with its name.
  return pageIDs.some((page) => id === page || id.startsWith(page + ".")) ? "page" : "ask";
}

/** Whether an app can be opened without asking. Opening one doesn't mean an agent may work in it. */
export const opensFreely = (app: string, task: string) => names.has(app.toLowerCase()) || isSaid(app, task);
