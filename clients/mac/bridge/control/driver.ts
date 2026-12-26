import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";

export interface Window {
  id: number;
  pid: number;
  app: string;
  title: string;
}
export interface Element {
  index: number;
  role: string;
  label: string;
  /** What a field holds. Missing when the app doesn't say. */
  value?: string;
  /** The element around it. */
  parent?: number;
  /** Points at exactly this element, as long as the window hasn't been read again. */
  token?: string;
}
export interface View {
  text: string;
  elements: Element[];
  snapshot?: string;
}
export interface Place {
  view: View;
  element: Element;
}
export type Key = "return" | "tab" | "escape" | "up" | "down" | "left" | "right" | "delete" | "pageup" | "pagedown";
export type Direction = "up" | "down" | "left" | "right";

/** A program on this computer that can read windows, click and type. ctxfile brings none of its own. */
export interface Driver {
  /** Whether the system lets it. Never brings up a question. */
  allowed(): Promise<boolean>;
  windows(): Promise<Window[]>;
  /** Bundle identifiers of the apps that are running, by process. */
  apps(): Promise<Map<number, string>>;
  look(window: Window): Promise<View>;
  click(window: Window, view: View, element: Element): Promise<void>;
  type(window: Window, view: View, element: Element, text: string): Promise<void>;
  /** With a place, the key goes to that element, whatever has the focus by then. */
  press(window: Window, key: Key, place?: Place): Promise<void>;
  scroll(window: Window, direction: Direction): Promise<void>;
  close(): void;
}

const windows = z.object({
  windows: z.array(
    z.object({ window_id: z.number(), pid: z.number(), app_name: z.string().catch(""), title: z.string().nullish(), is_on_screen: z.boolean().catch(false) }),
  ),
});
const apps = z.object({ apps: z.array(z.object({ pid: z.number(), bundle_id: z.string().nullish() })) });
const state = z.object({
  tree_markdown: z.string().catch(""),
  snapshot_id: z.string().optional().catch(undefined),
  elements: z.array(
    z.object({
      element_index: z.number(),
      element_token: z.string().optional().catch(undefined),
      role: z.string().catch(""),
      label: z.string().nullish(),
      value: z.string().nullish().catch(undefined),
      parent_index: z.number().optional().catch(undefined),
    }),
  ),
});
const grants = z.object({ accessibility: z.boolean() });

/** Large apps have tens of thousands of elements. An agent needs a fraction of them. */
const MOST = 700;

/** Cua Driver, an open source program people install themselves: https://github.com/trycua/cua */
export class CuaDriver implements Driver {
  private constructor(private readonly client: Client) {}

  static find(home = homedir()): string | undefined {
    const places = [join(home, ".local/bin/cua-driver"), "/usr/local/bin/cua-driver", "/opt/homebrew/bin/cua-driver", "/Applications/CuaDriver.app/Contents/MacOS/cua-driver"];
    return places.find((path) => {
      try {
        accessSync(path, constants.X_OK);
        return true;
      } catch {
        return false;
      }
    });
  }

  static async open(command: string, home = homedir()): Promise<CuaDriver> {
    const client = new Client({ name: "ctxfile", version: "1.0.0" });
    const env = { HOME: home, PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "en_US.UTF-8", CUA_DRIVER_RS_TELEMETRY_ENABLED: "false" };
    await client.connect(new StdioClientTransport({ command, args: ["mcp"], env, stderr: "ignore" }), { timeout: 20_000 });
    return new CuaDriver(client);
  }

  private async call<Shape extends z.ZodType>(name: string, input: Record<string, unknown>, shape: Shape): Promise<z.infer<Shape>> {
    const result = await this.client.callTool({ name, arguments: input }, undefined, { timeout: 30_000 });
    if (result.isError) throw new Error("The driver refused " + name);
    return shape.parse(result.structuredContent);
  }

  async allowed() {
    return (await this.call("check_permissions", { prompt: false }, grants)).accessibility;
  }
  async windows() {
    const found = await this.call("list_windows", { on_screen_only: true }, windows);
    return found.windows.filter((item) => item.is_on_screen).map((item) => ({ id: item.window_id, pid: item.pid, app: item.app_name, title: item.title ?? "" }));
  }
  async apps() {
    const { apps: list } = await this.call("list_apps", {}, apps);
    return new Map(list.flatMap((app) => (app.pid && app.bundle_id ? [[app.pid, app.bundle_id] as const] : [])));
  }
  async look(window: Window) {
    const found = await this.call("get_window_state", { ...at(window), include_screenshot: false, max_elements: MOST }, state);
    const elements = found.elements.map((item) => ({ index: item.element_index, role: item.role, label: item.label ?? "", value: item.value ?? undefined, parent: item.parent_index, token: item.element_token }));
    return { text: found.tree_markdown, elements, snapshot: found.snapshot_id };
  }
  async click(window: Window, view: View, element: Element) {
    await this.call("click", { ...at(window), ...on(view, element) }, z.unknown());
  }
  async type(window: Window, view: View, element: Element, text: string) {
    await this.call("type_text", { ...at(window), ...on(view, element), text }, z.unknown());
  }
  async press(window: Window, key: Key, place?: Place) {
    await this.call("press_key", { ...at(window), ...(place ? on(place.view, place.element) : {}), key }, z.unknown());
  }
  async scroll(window: Window, direction: Direction) {
    await this.call("scroll", { ...at(window), direction, by: "page" }, z.unknown());
  }
  close() {
    this.client.close().catch(() => console.error("The driver didn't close"));
  }
}

const at = ({ pid, id }: Window) => ({ pid, window_id: id });
const on = (view: View, { index, token }: Element) => (token ? { element_token: token } : { element_index: index, ...(view.snapshot ? { snapshot_id: view.snapshot } : {}) });
