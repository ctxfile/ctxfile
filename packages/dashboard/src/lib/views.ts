import type { ProFeatures } from "./types";

export type ViewId =
  | "overview"
  | "context"
  | "git"
  | "sessions"
  | "memory"
  | "map"
  | "tasks"
  | "playbooks"
  | "consult"
  | "settings";

export type ViewGroup = "workspace" | "pro" | "system";

export interface ViewDef {
  id: ViewId;
  label: string;
  /** One-line description shown in the palette and on hover. */
  description: string;
  group: ViewGroup;
  /** Digit shortcut (pressed without modifiers). */
  shortcut: string;
  /** Which Pro feature flag unlocks the view, if any. */
  pro?: keyof ProFeatures;
}

export const VIEWS: readonly ViewDef[] = [
  { id: "overview", label: "Overview", description: "Snapshot health, connectors, token budget", group: "workspace", shortcut: "1" },
  { id: "context", label: "Context", description: "Browse the captured ContextObject", group: "workspace", shortcut: "2" },
  { id: "git", label: "Git", description: "Branch, changes, commits, diff summary", group: "workspace", shortcut: "3" },
  // Free: imported memory lives here; the Pro encrypted store is a section inside.
  { id: "memory", label: "Memory", description: "Imported memory, plus encrypted Pro memory", group: "workspace", shortcut: "4" },
  // Free: the same memory in 3D, across every project on this computer. Shortcut 0 so 1–9 keep their keys.
  { id: "map", label: "Map", description: "Everything your agents remember, in 3D", group: "workspace", shortcut: "0" },
  // Free: the human side of cross-agent tasks. Shortcut 9 so 1–8 keep their keys.
  { id: "tasks", label: "Tasks", description: "Approve work agents leave for each other", group: "workspace", shortcut: "9" },
  { id: "sessions", label: "Sessions", description: "Agent session digests, redacted", group: "pro", shortcut: "5", pro: "sessions" },
  { id: "playbooks", label: "Playbooks", description: "Reusable prompts distilled from sessions", group: "pro", shortcut: "6", pro: "memory" },
  { id: "consult", label: "Consult", description: "Ask several providers over live context", group: "pro", shortcut: "7", pro: "consult" },
  { id: "settings", label: "Settings", description: "Configuration, license, privacy", group: "system", shortcut: "8" },
];

export const VIEW_IDS: readonly ViewId[] = VIEWS.map((v) => v.id);

export function isViewId(value: string): value is ViewId {
  return (VIEW_IDS as readonly string[]).includes(value);
}

export function viewDef(id: ViewId): ViewDef {
  const def = VIEWS.find((v) => v.id === id);
  if (def === undefined) throw new Error(`unknown view ${id}`);
  return def;
}

/** True when the view is gated behind a Pro feature the license does not include. */
export function isLocked(view: ViewDef, features: ProFeatures): boolean {
  return view.pro !== undefined && !features[view.pro];
}

/** Read the view from the URL hash (`#/context`), defaulting to overview. */
export function viewFromHash(hash: string): ViewId {
  const m = /^#\/?([a-z]+)/.exec(hash);
  const candidate = m?.[1] ?? "";
  return isViewId(candidate) ? candidate : "overview";
}

export function hashForView(view: ViewId): string {
  return `#/${view}`;
}
