import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { clean } from "../protection.js";
import type { Direction, Driver, Element, Key, View, Window } from "./driver.js";
import { address, asSaid, carries, isSaid, isSearch, isTrick, search, theirs, typedAddress } from "./addresses.js";
import { opensFreely, reachOf, type Reach } from "./apps.js";
import { filled, heldBy, isAddressBar, isField, isLookup, isSecretField, meaning, seemsPrivate, weight, written } from "./rules.js";

/** A refusal the agent can read. */
export class Refused extends Error {}

export interface DeskOptions {
  /** What the user asked for, in their words. */
  task: string;
  /** Missing when nothing on this computer can click and type. */
  driver?: () => Promise<Driver>;
  /** Asks the user, and waits. */
  permit: (what: string) => Promise<boolean>;
  step: (text: string) => void;
  launch?: (args: string[]) => Promise<void>;
  /** Set when the agent was also given what others wrote, such as earlier replies. */
  informed?: boolean;
}

const run = promisify(execFile);
const open = async (args: string[]) => void (await run("/usr/bin/open", args, { timeout: 15_000 }));
/** Names on screen can hold anything, so nothing in them may end the quote or start a line. */
function quote(value: string, limit = 60) {
  const text = clean(value).replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").replace(/[“”"]/g, "’").trim();
  return "“" + (text.length > limit ? text.slice(0, limit - 1) + "…" : text) + "”";
}
/** For a question. The user has to know when there is more than they hear. */
const whole = (value: string) => quote(value, 160) + (value.length > 160 ? " and " + (value.length - 159) + " more characters" : "");
/** The name of an app ends up in a question too. */
const plain = (name: string) => name.replace(/[^\p{L}\p{N} .+&'’-]+/gu, " ").trim().slice(0, 40) || "an app";
const kindred = ({ role, label }: Element) => role + "\0" + label;
const known = (element: Element) => element.index + "\0" + kindred(element);
const LONGEST = 30_000;
const FIELDS = 5;
/** How many of the user's own addresses open without a question after something was read. */
const ADDRESSES = 3;
type Place = Window & { bundle: string; reach: Reach };
/** One element of a window, as both were when it was last read. */
interface Spot {
  window: Place;
  view: View;
  element: Element;
}
/** A field that was typed in. The user's yes to a text is kept here, so it counts for this field on this page only. */
interface Field {
  element: Element;
  /** What was typed, added up. The field may hold something else by now. */
  text: string;
  title: string;
  /** All of what was typed, when the user agreed to exactly that. */
  agreed?: string;
  /** How much of the text was there at the user's last yes. What came after it has to be theirs as a whole. */
  allowed?: number;
  /** The title the window had when something was pressed that may have sent it. */
  sent?: string;
}
/** What a field holds, or what was typed there when the app doesn't say. */
interface Content {
  element: Element;
  value: string;
  text: string;
  /** The app shows that something may be there, but not what. */
  unknown: boolean;
}
/** Counters of new messages and the mark for unsaved changes come and go. Any other new title is another page, chat or document. */
const steady = (title: string) => title.replace(/^\s*(?:(?:[•●*]|\(\d{1,4}\+?\))\s*)+/, "").replace(/\s+[—–-]\s+edited$/i, "").trim();
const within = (label: string) => (label ? " in " + quote(label) : "");
const inside = ({ app, title }: Window) => " in " + app + (title.trim() && title.trim() !== app ? ", in the window " + quote(title) : "");
const named = ({ label }: Element) => (label ? quote(label) : "a button without a name");
/** One field for the question. Secrets are named, so the user knows about them, but never said aloud. */
function said({ element, value, text, unknown }: Content): string[] {
  const where = within(element.label);
  if (value.trim() && isSecretField(element)) return ["with something" + (where || " in a field") + " that only you may fill in"];
  const seems = text ? undefined : seemsPrivate(value);
  if (seems) return ["with what looks like " + seems + where];
  if (value.trim()) return ["with " + whole(value) + where];
  if (text) return ["after typing " + whole(text) + where];
  return unknown ? ["with something that can’t be read" + where] : [];
}
/** Everything a press may send, for the question. */
function along(contents: Content[]): string {
  const all = [...new Set(contents.flatMap(said))];
  const rest = all.length - FIELDS;
  return (all.length ? ", " : "") + all.slice(0, FIELDS).join(" and ") + (rest > 0 ? " and " + rest + " more fields" : "");
}

/** What one agent may do on this computer for one task. Every rule is kept here, whatever the agent was told on screen. */
export class Desk {
  private driver?: Driver;
  private starting?: Promise<Driver>;
  private readonly views = new Map<number, { window: Place; view: View }>();
  /** By window: every field that was typed in, until something was sent and the field is seen to be empty, or left with its page. */
  private readonly fields = new Map<number, Field[]>();
  /** The field that was typed in last, as long as nothing else can have the focus. */
  private readonly focus = new Map<number, Element>();
  /** Apps the user said yes to. */
  private readonly trusted = new Set<string>();
  private closed = false;
  /** Whether it has read anything that may have come from anyone, on screen or before. */
  private hasRead: boolean;

  /** Addresses that open again without a question: the user said yes to them, or they opened without one. */
  private readonly settled = new Set<string>();
  /** Those of the user's own addresses that opened without a question after something was read. */
  private readonly unasked: URL[] = [];

  constructor(private readonly options: DeskOptions) {
    this.hasRead = !!options.informed;
  }

  close() {
    this.closed = true;
    this.driver?.close();
  }

  private async hands(): Promise<Driver> {
    if (this.closed) throw new Refused("The user stopped this.");
    if (this.driver) return this.driver;
    const { driver } = this.options;
    if (!driver) throw new Refused("Nothing on this computer can click or type yet. You can only open apps and websites.");
    this.starting ??= this.begin(driver).finally(() => (this.starting = undefined));
    return this.starting;
  }
  /** Starting takes a while, and the user may stop everything before it is done. Nobody else would close it then. */
  private async begin(open: () => Promise<Driver>): Promise<Driver> {
    const driver = await open();
    if (this.closed) {
      driver.close();
      throw new Refused("The user stopped this.");
    }
    this.driver = driver;
    return driver;
  }

  private async ask(what: string) {
    if (!(await this.options.permit(what))) throw new Refused("The user didn’t allow that. Don’t look for another way. Say what is left to do.");
    if (this.closed) throw new Refused("The user stopped this.");
  }

  /**
   * The address to open without a question, if there is one. Once something was read it is the user's own,
   * and only a few of them open like that: which ones an agent picks could say something too.
   */
  private free(url: URL): URL | undefined {
    if (this.settled.has(url.href)) return url;
    if (!this.hasRead) return carries(url, this.options.task) ? undefined : url;
    const own = theirs(url, this.options.task);
    if (!own || this.settled.has(own.href)) return own;
    return this.unasked.length < ADDRESSES && !(isSearch(own) && this.unasked.some(isSearch)) ? own : undefined;
  }
  private settleOn(url: URL, asked: boolean) {
    if (!asked && this.hasRead && !this.settled.has(url.href)) this.unasked.push(url);
    this.settled.add(url.href);
  }

  async open({ app, website }: { app?: string; website?: string }): Promise<string> {
    if (this.closed) throw new Refused("The user stopped this.");
    const launch = this.options.launch ?? open;
    if (app && !/^[\p{L}\p{N}][\p{L}\p{N} .+&'’-]{0,60}$/u.test(app)) throw new Refused("Use the app’s name, without a path.");
    const url = website ? address(website) : undefined;
    if (website && !url) throw new Refused("Only websites and email addresses can be opened.");
    if (!app && !url) throw new Refused("Say which app or website.");
    const place = url ? (url.protocol === "mailto:" ? "a new email" : url.hostname.replace(/^www\./, "")) : "";
    const { task } = this.options;
    const stranger = app && !opensFreely(app, task) ? quote(app) : "";
    const own = url && this.free(url);
    if (url && !own) await this.ask("open " + whole(url.href) + (stranger && " in " + stranger));
    else if (stranger) await this.ask("open " + stranger);
    const target = own ?? url;
    if (target) this.settleOn(target, !own);
    this.options.step("Opening " + (place || app));
    try {
      await launch([...(app ? ["-a", app] : []), ...(target ? [target.href] : [])]);
    } catch {
      throw new Refused(app ? "There is no app called " + app + " here." : "That couldn’t be opened.");
    }
    return "Opened " + [place, app].filter(Boolean).join(" in ") + ".";
  }

  /** Windows of apps agents may operate. The others aren't even listed. */
  private async reachable(): Promise<Place[]> {
    const driver = await this.hands();
    const [windows, apps] = await Promise.all([driver.windows(), driver.apps()]);
    return windows.flatMap((window) => {
      const bundle = apps.get(window.pid);
      const reach = reachOf(bundle);
      return bundle && reach !== "never" ? [{ ...window, app: plain(window.app), bundle, reach }] : [];
    });
  }
  private async window(id: number): Promise<Place> {
    const window = (await this.reachable()).find((item) => item.id === id);
    if (!window) throw new Refused("That window isn’t there, or belongs to an app agents may not use. List the windows again.");
    if (window.reach !== "ask" || this.trusted.has(window.bundle)) return window;
    await this.ask("use " + quote(window.app));
    this.trusted.add(window.bundle);
    return this.window(id);
  }

  async windows(): Promise<string> {
    this.options.step("Looking at what is open");
    const list = await this.reachable();
    this.hasRead = true;
    return clean(list.map(({ id, app, title }) => `window ${id}: ${app}${title ? ", " + quote(title, 100) : ""}`).join("\n")) || "No windows are open.";
  }

  async look(id: number): Promise<string> {
    const window = await this.window(id);
    this.options.step("Reading " + window.app);
    const view = await this.read(window);
    const text = clean(view.text);
    return text.length > LONGEST ? text.slice(0, LONGEST) + "\n(The rest was left out. Scroll to see more.)" : text || "This window shows nothing readable.";
  }
  private async read(window: Place): Promise<View> {
    const view = await (await this.hands()).look(window);
    this.views.set(window.id, { window, view });
    this.hasRead = true;
    this.settle(window, view);
    return view;
  }

  /** Finds the fields that were typed in again, wherever they are by now, and lets go of those that were sent for sure. */
  private settle({ id, title }: Place, { elements }: View) {
    const taken = new Set<number>();
    const left: Field[] = [];
    const kept = (this.fields.get(id) ?? []).filter((field) => {
      const text = field.text.trim();
      const free = elements.filter((item) => isField(item) && !taken.has(item.index));
      const same = free.filter((item) => kindred(item) === kindred(field.element));
      const exact = same.find(({ index }) => index === field.element.index);
      const holds = ({ value }: Element) => !!text && !!value?.includes(text);
      // Numbers and labels shift when a window changes, so the text itself says best which field it is.
      const elsewhere = field.sent !== undefined || !same.length ? free.find(holds) : undefined;
      const now = (exact && holds(exact) ? exact : undefined) ?? same.find(holds) ?? elsewhere ?? exact ?? (same.length === 1 ? same[0] : undefined);
      if (now) {
        taken.add(now.index);
        field.element = now;
        // Another field may just hold the same text, so the one before still counts.
        if (exact && exact !== now) left.push({ element: exact, text: field.text, title: field.title });
      }
      if (field.sent === undefined) return true;
      if (now?.value?.trim()) {
        // Whatever was pressed didn't send it.
        delete field.sent;
        return true;
      }
      // A field that doesn't say what it holds, or can't be found, may still hold what was typed.
      if (now) return now.value === undefined;
      return same.length ? same.some(({ value }) => value?.trim() !== "") : steady(title) === field.sent;
    });
    this.fields.set(id, [...kept, ...left.filter(({ element: { index, value } }) => value?.trim() !== "" && !taken.has(index))]);
  }

  /** What the agent means by a number, in the window as it is now. */
  private async element(id: number, index: number): Promise<Spot> {
    const seen = this.views.get(id);
    const element = seen?.view.elements.find((item) => item.index === index);
    if (seen && element) return this.again({ ...seen, element });
    // Says so when the window is out of bounds.
    await this.window(id);
    throw new Refused("Look at the window first, then use a number from it.");
  }
  /** The same element as before. Labels can change between a look and a press, and so can what a press does. */
  private async again({ window: before, element: old }: Pick<Spot, "window" | "element">): Promise<Spot> {
    const window = await this.window(before.id);
    const view = await this.read(window);
    const element = view.elements.find((item) => known(item) === known(old));
    if (!element || window.bundle !== before.bundle || steady(window.title) !== steady(before.title)) throw new Refused("The window changed in the meantime. Look at it again.");
    return { window, view, element };
  }
  /**
   * Everything that goes along: what the fields that were typed in hold by now, the one this is about, and what
   * was filled in before, such as who a message is for. Fields that look like a search come last, as they may not be one.
   */
  private contents({ window, view: { elements }, element }: Spot): Content[] {
    const typed = this.fields.get(window.id) ?? [];
    const now = (field: Element) => elements.find((item) => known(item) === known(field));
    const content = (field: Element, text = "") => {
      const item = now(field);
      return { element: field, text, ...(item ? heldBy(item, elements) : { value: "", unknown: false }) };
    };
    // A browser shows where the page is from, which goes nowhere.
    const page = (item: Element) => window.reach === "page" && isAddressBar(item, elements);
    const others = elements.filter((item) => isField(item) && !typed.some((field) => known(field.element) === known(item)) && (known(item) === known(element) || !page(item)));
    const last = (item: Element) => (known(item) === known(element) ? 0 : isLookup(item, elements) ? 2 : 1);
    return [...typed.map((field) => content(field.element, field.text)), ...others.sort((a, b) => last(a) - last(b)).map((item) => content(item))];
  }
  /** Asks, then makes sure that all the user heard about still is as it was. An answer can take minutes. */
  private async confirm(what: string, spot: Spot): Promise<Spot> {
    const about = (place: Spot) => {
      const { elements } = place.view;
      // Fields may get other numbers, as long as they are the same otherwise.
      const contents = this.contents(place).map(({ element, value, text }) => [element.label, value, text]);
      return JSON.stringify([meaning(place.element, elements), written(place.element, elements), contents, filled(elements)]);
    };
    // Reading the window again can change which fields are followed, so what was heard is noted first.
    const heard = about(spot);
    await this.ask(what);
    const now = await this.again(spot);
    if (about(now) !== heard) throw new Refused("The window changed in the meantime. Look at it again.");
    return now;
  }

  async click(id: number, index: number): Promise<string> {
    let spot = await this.element(id, index);
    const name = named(spot.element);
    const { app } = spot.window;
    const reason = weight(spot.element, spot.view.elements);
    const why = reason && reason !== spot.element ? ", which can press " + named(reason) : "";
    const around = written(spot.element, spot.view.elements);
    const where = around && ", where it says " + whole(around);
    if (reason) spot = await this.confirm("press " + name + inside(spot.window) + where + why + along(this.contents(spot)), spot);
    this.options.step("Pressing " + name + " in " + app);
    await (await this.hands()).click(spot.window, spot.view, spot.element);
    this.focus.delete(id);
    if (reason) this.sent(spot.window);
    return "Pressed " + name + ". Look at the window again to see what happened.";
  }

  /** What a browser opens for a text in its own address field. Anywhere else an address is only text that somebody can read. */
  private opens({ window: { reach }, view, element }: Spot, text: string): URL | undefined {
    if (reach === "own" || reach === "shared" || !isAddressBar(element, view.elements)) return;
    return typedAddress(text) ?? search(text.trim());
  }
  /**
   * What goes beyond the user's own words, if anything does: an address to open, or text.
   * A page in a browser can read text as it is typed, and so can everyone who shares a document.
   */
  private beyond(spot: Spot, text: string): URL | "text" | undefined {
    if (spot.window.reach === "own") return;
    const url = typedAddress(text) && this.opens(spot, text);
    if (url) return this.free(url)?.href === url.href ? undefined : url;
    return isSaid(text, this.options.task) ? undefined : "text";
  }
  /** The user's own spelling of what is typed into an address field. Pieces with marks around them stay as they are. */
  private spelled(spot: Spot, text: string): string {
    const url = this.opens(spot, text);
    if (!url) return text;
    if (!typedAddress(text)) return (/^[\p{L}\p{N}](?:.*[\p{L}\p{N}])?$/u.test(text) && asSaid(text, this.options.task)) || text;
    const own = this.free(url);
    return own && own.href !== url.href ? own.href : text;
  }
  /** Fields that open what is typed in them would run some of it instead. */
  private refuseTricks({ reach }: Place, text = "") {
    if (reach !== "own" && reach !== "shared" && isTrick(text)) throw new Refused("Only websites can be opened.");
  }

  async type(id: number, index: number, given: string): Promise<string> {
    let spot = await this.element(id, index);
    const text = this.spelled(spot, given);
    const { window, element } = spot;
    if (!isField(element)) throw new Refused("That isn’t a text field.");
    if (isSecretField(element)) throw new Refused("Passwords, codes and card details are only for the user to type. Ask them to do it.");
    const last = this.field(id, element);
    const all = (last?.text ?? "") + text;
    // It may be added to what is there already, or replace it.
    for (const result of [text, all, (element.value ?? "") + text]) this.refuseTricks(window, result);
    const over = this.beyond(spot, text);
    // Pieces that are the user's own words can still add up to something else.
    const since = all.slice(last?.allowed ?? 0);
    const adds = !over && !isSaid(since, this.options.task) && !!this.beyond(spot, since);
    const where = within(element.label) + inside(window);
    // In many chats a line break already sends.
    const lines = /[\r\n]/.test(text) && "type several lines" + where + ", starting with " + whole(text);
    const what = lines || (over instanceof URL ? "open " + whole(over.href) : (over || adds) && "type " + whole(text) + where + (adds ? ", which makes " + whole(all) : ""));
    if (what) spot = await this.confirm(what, spot);
    const url = typedAddress(text) && this.opens(spot, text);
    if (url) this.settleOn(url, !!over);
    this.options.step("Typing in " + window.app);
    await (await this.hands()).type(spot.window, spot.view, spot.element, text);
    const others = (this.fields.get(id) ?? []).filter((field) => field !== last);
    this.fields.set(id, [...others, { element, text: all, title: window.title, allowed: what ? all.length : last?.allowed, ...(what && !last ? { agreed: all } : {}) }]);
    this.focus.set(id, element);
    return "Typed. Look at the window again to check.";
  }
  private field(id: number, element: Element): Field | undefined {
    return this.fields.get(id)?.find((field) => known(field.element) === known(element));
  }

  /** Return sends or opens whatever is in the field by then, so that is what the user has to agree to, not what was typed. */
  private async enter(spot: Spot, focused: boolean): Promise<Spot> {
    const { window, element } = spot;
    const { value } = element;
    const field = this.field(window.id, element);
    for (const text of [value, field?.text]) this.refuseTricks(window, text);
    const on = isField(element) ? "" : " on " + named(element);
    const all = "press Return" + on + inside(window) + along(this.contents(spot));
    if (!isLookup(element, spot.view.elements) || !focused) return this.confirm(all, spot);
    if (window.reach === "own") return spot;
    const agreed = field && steady(field.title) === steady(window.title) ? field.agreed?.trim() : undefined;
    const texts = [value, field?.text].flatMap((text) => (text?.trim() && text.trim() !== agreed ? [text] : []));
    const over = texts.map((text) => this.beyond(spot, text)).find(Boolean);
    const urls = texts.flatMap((text) => this.opens(spot, text) ?? []);
    const asks = !!over || value === undefined || urls.some((url) => this.free(url)?.href !== url.href);
    const now = asks ? await this.confirm(over instanceof URL ? "open " + whole(over.href) : all, spot) : spot;
    for (const url of urls.slice(0, 1)) this.settleOn(url, asks);
    return now;
  }

  async press(id: number, key: Key, index?: number): Promise<string> {
    const window = await this.window(id);
    const focus = this.focus.get(id);
    let spot: Spot | undefined;
    if (key === "return" || key === "delete") {
      // The app may have moved the focus, so both go to one element, and the user hears which.
      const at = index ?? focus?.index;
      if (at === undefined) throw new Refused("Say which element that is for, with its number from the last look.");
      spot = await this.element(id, at);
      const focused = !!focus && isField(spot.element) && known(focus) === known(spot.element);
      if (key === "return") spot = await this.enter(spot, focused);
      else if (!focused) spot = await this.confirm("press Delete on " + named(spot.element) + inside(spot.window) + along(this.contents(spot)), spot);
    }
    this.options.step("Working in " + window.app);
    await (await this.hands()).press(spot?.window ?? window, key, spot);
    if (key !== "delete") this.focus.delete(id);
    // Looking something up leaves the other fields as they are.
    if (key === "return" && spot) this.sent(spot.window, isLookup(spot.element, spot.view.elements) ? spot.element : undefined);
    return "Pressed. Look at the window again to see what happened.";
  }
  private sent({ id, title }: Place, only?: Element) {
    for (const field of this.fields.get(id) ?? []) if (!only || known(field.element) === known(only)) field.sent = steady(title);
  }

  async scroll(id: number, direction: Direction): Promise<string> {
    const window = await this.window(id);
    this.options.step("Reading " + window.app);
    await (await this.hands()).scroll(window, direction);
    return "Scrolled. Look at the window again.";
  }
}
