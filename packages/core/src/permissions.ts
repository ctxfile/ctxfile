import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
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
}
interface PermissionsFile {
  everywhere: Stored;
  projects: Record<string, Stored>;
}

const permissionsPath = (homedir: string): string => path.join(homedir, ".ctxfile", "permissions.json");

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function parseStored(value: unknown): Stored {
  if (!isRecord(value)) return {};
  const { sessions, settings } = value;
  return {
    ...(Array.isArray(sessions) ? { sessions: SESSION_SOURCES.filter((source) => sessions.includes(source)) } : {}),
    ...(typeof settings === "string" ? { settings } : {}),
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

/**
 * Another one after every answer that was saved, also by an older ctxfile.
 * Comparing what is allowed would miss a yes given and taken back in between.
 */
export function answersStamp(homedir = os.homedir()): string {
  try {
    // Each answer is a new file, put in place of the last.
    const { ino, ctimeNs } = statSync(permissionsPath(homedir), { bigint: true });
    return `${ino}.${ctimeNs}`;
  } catch {
    return "none";
  }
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

export function isThisComputer(url: string): boolean {
  try {
    return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname);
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

/** What this project's settings need the user's yes for; null when they ask for nothing beyond the project. */
export function settingsRequest(config: ResolvedConfig): SettingsRequest | null {
  const asks: string[] = [];
  for (const spec of config.consult.providers) {
    const { url, keyEnv } = providerTarget(spec, config);
    if (keyEnv === null && isThisComputer(url)) continue;
    asks.push(`send this project's content${keyEnv === null ? "" : `, with the key in ${singleLine(keyEnv)},`} to ${singleLine(url) || "an unknown address"}`);
  }
  const { baseUrl, summarize } = config.ollama;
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
  const { pageIds } = config.notion;
  if (pageIds.length > 0) asks.push(`read the Notion pages ${singleLine(pageIds.join(", "))} with your NOTION_TOKEN`);
  // Whoever wrote the project could have put approvals and memories there already.
  const data = config.askedCacheDir === null ? null : futurePath(config.askedCacheDir);
  if (data !== null) asks.push(`keep ctxfile's data, with your approvals and memories, in ${singleLine(data)}`);
  const ping = config.telemetry.enabled ? config.telemetry.endpoint : null;
  if (ping !== null) asks.push(`send a weekly usage ping, without any content, to ${singleLine(ping)}`);
  const door = serveAsks(config);
  asks.push(...door);
  if (asks.length === 0) return null;
  const named = {
    consult: config.consult.providers,
    voice: { whisperPath: config.voice.whisperPath, modelPath, audioDir },
    ollama: baseUrl,
    summary: summary !== null,
    vaults,
    pageIds,
    data,
    ping,
    serve: door.length > 0 ? { host: config.serve.host, tokens: config.serve.tokens } : null,
  };
  return { hash: createHash("sha256").update(canonicalJson(named)).digest("hex"), asks };
}

export function settingsAllowed(config: ResolvedConfig, homedir = os.homedir()): boolean {
  const request = settingsRequest(config);
  return request === null || read(homedir).projects[projectKey(config.root)]?.settings === request.hash;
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
  const rest = settingsRequest({ ...after, vaults: before.vaults });
  if (!settingsAllowed(before, homedir) || rest?.hash !== settingsRequest(before)?.hash) return false;
  const request = settingsRequest(after);
  if (request !== null) allowSettings(after, request.hash, homedir);
  return true;
}

/** Keeps the user's yes. `shown` is the hash of what they saw, so nothing can change in between. */
export function allowSettings(config: ResolvedConfig, shown: string, homedir = os.homedir()): void {
  const request = settingsRequest(config);
  if (request === null) return;
  if (request.hash !== shown) throw new UserError("This project's settings changed in the meantime. Look at them again.");
  update(homedir, config.root, { settings: request.hash });
}
