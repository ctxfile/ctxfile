import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { canonicalJson } from "./canonical-json.js";
import type { ConsultProviderSpec, ResolvedConfig, VaultSpec } from "./config.js";
import { futurePath, isWithin, realPath } from "./paths.js";
import { singleLine } from "./tasks.js";
import { UserError } from "./user-error.js";

/**
 * What the user allowed a project to do beyond reading itself. It is kept in
 * the user's home folder, never in the project or its data folder: whoever
 * wrote a cloned project's settings must not be able to say yes for the user.
 */

/** Tools whose chats about a project ctxfile can read. */
export const SESSION_SOURCES = ["claude-code", "cursor", "codex", "opencode", "gemini", "aider", "openclaw", "hermes"] as const;
export type SessionSource = (typeof SESSION_SOURCES)[number];

interface Stored {
  sessions?: SessionSource[];
  /** The settings the user said yes to, as a hash. */
  settings?: string;
  /** The data folder the user said yes to, by its true path. */
  data?: string;
}
interface PermissionsFile {
  everywhere: Stored;
  projects: Record<string, Stored>;
}

const permissionsPath = (homedir: string): string => path.join(homedir, ".ctxfile", "permissions.json");

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function parseStored(value: unknown): Stored {
  if (!isRecord(value)) return {};
  const { sessions, settings, data } = value;
  return {
    ...(Array.isArray(sessions) ? { sessions: SESSION_SOURCES.filter((source) => sessions.includes(source)) } : {}),
    ...(typeof settings === "string" ? { settings } : {}),
    ...(typeof data === "string" ? { data } : {}),
  };
}

/** Whatever can't be read counts as not allowed. */
function read(homedir: string): PermissionsFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(permissionsPath(homedir), "utf8"));
  } catch {
    parsed = null;
  }
  const file = isRecord(parsed) ? parsed : {};
  const projects = isRecord(file.projects) ? file.projects : {};
  return {
    everywhere: parseStored(file.everywhere),
    projects: Object.fromEntries(Object.entries(projects).map(([root, value]) => [root, parseStored(value)])),
  };
}

function write(homedir: string, file: PermissionsFile): void {
  const target = permissionsPath(homedir);
  mkdirSync(path.dirname(target), { recursive: true });
  const draft = `${target}.${process.pid}.tmp`;
  writeFileSync(draft, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 });
  renameSync(draft, target);
}

function projectKey(root: string): string {
  try {
    return realpathSync(root);
  } catch {
    return path.resolve(root);
  }
}

function update(homedir: string, root: string, change: Stored): void {
  const file = read(homedir);
  const key = projectKey(root);
  write(homedir, { ...file, projects: { ...file.projects, [key]: { ...file.projects[key], ...change } } });
}

const stored = (homedir: string, root: string): Stored => read(homedir).projects[projectKey(root)] ?? {};

/** The tools whose chats may be read for this project; its own choice wins over the general one. */
export function sessionSources(root: string, homedir = os.homedir()): SessionSource[] {
  const { everywhere, projects } = read(homedir);
  return projects[projectKey(root)]?.sessions ?? everywhere.sessions ?? [];
}

/** The general choice, for every project without one of its own. */
export function everywhereSources(homedir = os.homedir()): SessionSource[] {
  return read(homedir).everywhere.sessions ?? [];
}

export function setSessionSources(where: string, sources: readonly SessionSource[], homedir = os.homedir()): void {
  const sessions = SESSION_SOURCES.filter((source) => sources.includes(source));
  if (where !== "everywhere") return update(homedir, where, { sessions });
  const file = read(homedir);
  write(homedir, { ...file, everywhere: { ...file.everywhere, sessions } });
}

export interface SettingsRequest {
  /** Names exactly these settings, so a yes can't be used for others. */
  hash: string;
  /** What the settings ask for, each fit to follow "This project wants to". */
  asks: string[];
}

/** Where a consult provider's requests go, and the environment variable whose value goes along. */
export function providerTarget(spec: ConsultProviderSpec, config: ResolvedConfig): { url: string; keyEnv: string | null } {
  switch (spec.type) {
    case "anthropic":
      return { url: "https://api.anthropic.com", keyEnv: spec.apiKeyEnv ?? "ANTHROPIC_API_KEY" };
    case "openrouter":
      return { url: spec.baseUrl ?? "https://openrouter.ai/api/v1", keyEnv: spec.apiKeyEnv ?? "OPENROUTER_API_KEY" };
    case "openai-compatible":
      return { url: spec.baseUrl ?? "", keyEnv: spec.apiKeyEnv ?? null };
    case "ollama":
      return { url: spec.baseUrl ?? config.ollama.baseUrl, keyEnv: null };
  }
}

/** Where programs that run models usually answer. */
const USUAL_PATHS = ["", "/v1", "/api/v1"];

/**
 * Whether this is the plain address of a program on this computer. With
 * anything more in it, that program could be one that passes on what it gets
 * to a place the address names, so that needs the user's yes too.
 */
export function isThisComputer(address: string): boolean {
  // "?" and "#" with nothing behind them are gone once it is parsed.
  if (/[?#@]/.test(address)) return false;
  try {
    const { protocol, hostname, pathname } = new URL(address);
    return ["http:", "https:"].includes(protocol) && ["localhost", "127.0.0.1", "[::1]"].includes(hostname) && USUAL_PATHS.includes(pathname.replace(/\/$/, ""));
  } catch {
    return false;
  }
}

/** The program under voice.whisperPath: a name to look up, or a full path, read from the project's folder. */
export function whisperProgram({ root, voice }: ResolvedConfig): string | null {
  if (!voice.whisperPath) return null;
  return /[\\/]/.test(voice.whisperPath) ? path.resolve(root, voice.whisperPath) : voice.whisperPath;
}

/** Where a vault's notes really are when that is outside the project, links followed; null when they are part of it. */
export function outsideVault(vault: VaultSpec, root: string): string | null {
  const notes = futurePath(vault.path);
  return isWithin(notes, realPath(root)) ? null : notes;
}

/** What the project's settings for `ctxfile serve` need the user's yes for: they decide who gets in. */
export function serveAsks({ serve }: ResolvedConfig): string[] {
  const host = serve.host.includes(":") ? `[${serve.host}]` : serve.host;
  return [
    ...(isThisComputer(`http://${host}`) ? [] : [`open itself to your network at ${singleLine(serve.host)} when you run ctxfile serve`]),
    ...serve.tokens.map(({ tokenEnv }) => `let in over HTTP whoever knows the value of ${singleLine(tokenEnv)}`),
  ];
}

const askedDataDir = ({ askedCacheDir }: ResolvedConfig): string | null => (askedCacheDir === null ? null : futurePath(askedCacheDir));

/**
 * What this project's settings need the user's yes for in this run; null when
 * they ask for nothing beyond the project. It is the whole request, so one yes
 * serves every way ctxfile is started.
 */
export function settingsRequest(config: ResolvedConfig): SettingsRequest | null {
  const request = wholeRequest(config);
  const { askedPageIds, pageIds } = config.notion;
  // Without a token nothing can be read from Notion, so pages alone don't need a yes yet.
  const onlyPages = request?.asks.length === 1 && askedPageIds.length > 0 && pageIds.length === 0;
  return onlyPages ? null : request;
}

/** Everything the settings name beyond the project, also Notion pages that wait for a token: often only the tool that starts ctxfile has it. */
export function wholeRequest(config: ResolvedConfig): SettingsRequest | null {
  const asks: string[] = [];
  for (const spec of config.consult.providers) {
    const { url, keyEnv } = providerTarget(spec, config);
    if (keyEnv === null && isThisComputer(url)) continue;
    asks.push(`send this project's content${keyEnv === null ? "" : `, with the key in ${singleLine(keyEnv)},`} to ${singleLine(url) || "an unknown address"}`);
  }
  const { baseUrl, summarize } = config.ollama;
  const usesOllama = summarize || config.consult.providers.some((spec) => spec.type === "ollama" && spec.baseUrl === undefined);
  const summary = summarize && !isThisComputer(baseUrl) ? `send this project's content to ${singleLine(baseUrl)}` : null;
  if (summary !== null && !asks.includes(summary)) asks.push(summary);
  const program = whisperProgram(config);
  // Links are followed: a harmless name in the project can lead anywhere.
  const [modelPath, audioDir] = [config.voice.modelPath, config.voice.audioDir].map((place) => (place === null ? null : futurePath(place)));
  if (program) asks.push(`run the program ${singleLine(program)}`);
  if (modelPath) asks.push(`use the speech model ${singleLine(modelPath)}`);
  if (audioDir) asks.push(`read audio files in ${singleLine(audioDir)}`);
  const vaults = config.vaults.flatMap((vault) => {
    const notes = outsideVault(vault, config.root);
    return notes === null ? [] : [{ notes, include: vault.include, exclude: vault.exclude }];
  });
  asks.push(...vaults.map(({ notes }) => `read the notes in ${singleLine(notes)}`));
  const pageIds = config.notion.askedPageIds;
  if (pageIds.length > 0) asks.push(`read the Notion pages ${singleLine(pageIds.join(", "))} with your NOTION_TOKEN`);
  // Whoever wrote the project could have put approvals and memories there already.
  const data = askedDataDir(config);
  if (data !== null) asks.push(`keep ctxfile's data, with your approvals and memories, in ${singleLine(data)}`);
  const ping = config.telemetry.enabled ? config.telemetry.endpoint : null;
  if (ping !== null) asks.push(`send a weekly usage ping, without any content, to ${singleLine(ping)}`);
  const door = serveAsks(config);
  asks.push(...door);
  if (asks.length === 0) return null;
  const named = {
    consult: config.consult.providers,
    voice: { whisperPath: config.voice.whisperPath, modelPath, audioDir },
    // On this computer it needs no yes, and it may come from the user's own environment.
    ollama: usesOllama && !isThisComputer(baseUrl) ? baseUrl : null,
    summary: summary !== null,
    vaults,
    pageIds,
    data,
    ping,
    serve: door.length > 0 ? { host: config.serve.host, tokens: config.serve.tokens } : null,
  };
  return { hash: createHash("sha256").update(canonicalJson(named)).digest("hex"), asks };
}

/** Whether what the settings ask for in this run may happen. */
export function settingsAllowed(config: ResolvedConfig, homedir = os.homedir()): boolean {
  return settingsRequest(config) === null || wholeAllowed(config, homedir);
}

/** Whether the user said yes to everything the settings name. */
export function wholeAllowed(config: ResolvedConfig, homedir = os.homedir()): boolean {
  const request = wholeRequest(config);
  if (request === null) return true;
  // The hash covers the data folder too, but a yes from before folders were kept says nothing about it.
  return stored(homedir, config.root).settings === request.hash && (config.askedCacheDir === null || agreedDataDir(config, homedir) !== null);
}

/** The data folder this project's settings name, by its true path; null unless the user said yes to exactly that place. */
export function agreedDataDir(config: ResolvedConfig, homedir = os.homedir()): string | null {
  const asked = askedDataDir(config);
  return asked !== null && stored(homedir, config.root).data === asked ? asked : null;
}

/**
 * Keeps the yes to the vault ctxfile just wrote into the settings after asking
 * the user. False when that isn't all: the project was waiting for a yes
 * already, or its settings changed in the meantime.
 */
export function allowVault(
  before: ResolvedConfig,
  after: ResolvedConfig,
  asked: Pick<VaultSpec, "path" | "exclude">,
  homedir = os.homedir()
): boolean {
  const [vault, ...others] = after.vaults;
  if (vault === undefined || others.length > 0 || futurePath(vault.path) !== futurePath(asked.path)) return false;
  if (!asked.exclude.every((pattern) => vault.exclude.includes(pattern))) return false;
  const rest = wholeRequest({ ...after, vaults: before.vaults });
  if (!wholeAllowed(before, homedir) || rest?.hash !== wholeRequest(before)?.hash) return false;
  const request = wholeRequest(after);
  if (request !== null) allowSettings(after, request.hash, homedir);
  return true;
}

/** Keeps the user's yes. `shown` is the hash of what they saw, so nothing can change in between. */
export function allowSettings(config: ResolvedConfig, shown: string, homedir = os.homedir()): void {
  const request = wholeRequest(config);
  if (request === null) return;
  if (request.hash !== shown) throw new UserError("This project's settings changed in the meantime. Look at them again.");
  const data = askedDataDir(config);
  update(homedir, config.root, { settings: request.hash, ...(data === null ? {} : { data }) });
}
