import { existsSync, lstatSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { EXPORT_PROFILES, EXPORT_SECTIONS, type ExportProfile, type ExportSection } from "./export.js";
import { ownDataIn } from "./own-data.js";
import { futurePath, isWithin, realPath } from "./paths.js";
import { agreedDataDir } from "./permissions.js";
import { followInProject } from "./project-files.js";
import { isDeniedPath } from "./redact.js";
import { singleLine } from "./tasks.js";
import { UserError } from "./user-error.js";

/** Scopes for the HTTP door: what a bearer token may do on a connection.
    Tokens configured with an explicit scope list never gain new scopes on
    upgrade; tokens without one get every scope. */
export const SERVE_SCOPES = ["read:context", "write:sessions", "read:tasks", "write:tasks"] as const;
export type ServeScope = (typeof SERVE_SCOPES)[number];

export const DEFAULT_SERVE_PORT = 4949;

const fileConfigSchema = z
  .object({
    tokenBudget: z.number().int().positive().optional(),
    maxFileTokens: z.number().int().positive().optional(),
    cacheDir: z.string().optional(),
    cacheMaxAgeMs: z.number().int().nonnegative().optional(),
    include: z.array(z.string()).optional(),
    exclude: z.array(z.string()).optional(),
    notion: z
      .object({
        pageIds: z.array(z.string()).optional(),
      })
      .optional(),
    ollama: z
      .object({
        baseUrl: z.string().url().optional(),
        model: z.string().optional(),
        summarize: z.boolean().optional(),
      })
      .optional(),
    telemetry: z
      .object({
        enabled: z.boolean().optional(),
        endpoint: z.string().url().optional(),
      })
      .optional(),
    voice: z
      .object({
        whisperPath: z.string().optional(),
        modelPath: z.string().optional(),
        /** Extra directory (besides root) that transcribe_voice may read audio from. */
        audioDir: z.string().optional(),
      })
      .optional(),
    consult: z
      .object({
        providers: z
          .array(
            z.object({
              type: z.enum(["anthropic", "openai-compatible", "openrouter", "ollama"]),
              model: z.string().optional(),
              baseUrl: z.string().optional(),
              apiKeyEnv: z.string().optional(),
            })
          )
          .optional(),
      })
      .optional(),
    export: z
      .object({
        profile: z.enum(EXPORT_PROFILES).optional(),
        /** Section allowlist applied by the "custom" profile. */
        include: z.array(z.enum(EXPORT_SECTIONS)).optional(),
      })
      .optional(),
    // Cross-agent tasks.
    tasks: z
      .object({
        /** "ask": an agent may claim an unapproved proposal after asking the
            user in chat. "require_approval": proposals need the dashboard or
            CLI first. Push always requires approval either way. */
        proposals: z.enum(["ask", "require_approval"]).optional(),
        defaultTtlDays: z.number().int().min(1).max(30).optional(),
      })
      .strict()
      .optional(),
    // Behavior layer (auto-checkpoint guardrails).
    behavior: z
      .object({
        /** Auto checkpoints on the same thread inside this window are
            rejected unless the content hash differs or handoff is true. */
        debounceMinutes: z.number().int().min(0).max(240).optional(),
      })
      .optional(),
    // `ctxfile serve` (the HTTP door): loopback-only by default; tokens are
    // named env vars, never literal secrets in the config file.
    serve: z
      .object({
        port: z.number().int().min(1).max(65_535).optional(),
        host: z.string().min(1).optional(),
        tokens: z
          .array(
            z.object({
              name: z.string().min(1),
              tokenEnv: z.string().min(1),
              scopes: z.array(z.enum(SERVE_SCOPES)).optional(),
            })
          )
          .optional(),
      })
      .optional(),
    vaults: z
      .array(
        z
          .object({
            path: z.string().min(1),
            name: z.string().min(1).optional(),
            include: z.array(z.string()).optional(),
            exclude: z.array(z.string()).optional(),
          })
          .strict()
      )
      .optional(),
  })
  .strict();

export interface VaultSpec {
  /** Resolved absolute path (leading ~ expanded to the home directory). */
  path: string;
  /** Unique display name; defaults to the basename of the resolved path. */
  name: string;
  include: string[];
  exclude: string[];
}

function expandHome(p: string, homedir: string): string {
  if (p === "~") return homedir;
  if (p.startsWith("~/")) return path.join(homedir, p.slice(2));
  return p;
}

/** Reads a path in a project's settings: ~ is the home folder, and anything relative starts at the project, wherever ctxfile was started. */
type PathReader = (p: string) => string;

/** The exclude pattern for this folder when it lies beneath `base`, links followed; none when it doesn't. A "?" can't be escaped, so it also stands for any other character. */
function carveOut(base: string, folder: string): string[] {
  const [from, to] = [realPath(base), futurePath(folder)];
  if (from === to || !isWithin(to, from)) return [];
  const inside = path.relative(from, to).split(path.sep).join("/");
  return [`${inside.replace(/[\\*[\]]|^[!#]/g, "\\$&")}/**`];
}

/** Warn-only guard (spec §1): pointing a vault at a known-sensitive root is
    legal (explicit config is consent) but almost always a mistake. */
function warnIfSensitiveVaultPath(resolved: string): void {
  const home = os.homedir();
  const sensitive = [
    path.join(home, ".ssh"),
    path.join(home, ".aws"),
    path.join(home, ".gnupg"),
    path.join(home, ".config"),
    "/etc",
  ];
  for (const s of sensitive) {
    if (resolved === s || resolved.startsWith(s + path.sep)) {
      console.error(`ctxfile: warning: vault path ${resolved} is under ${s}; connect it only if that is really a note vault.`);
      return;
    }
  }
}

function resolveVaults(
  readPath: PathReader,
  entries: { path: string; name?: string; include?: string[]; exclude?: string[] }[]
): VaultSpec[] {
  const specs: VaultSpec[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const resolved = readPath(entry.path);
    const name = entry.name ?? path.basename(resolved);
    if (seen.has(name)) {
      throw new Error(`invalid .ctxfile.json: duplicate vault name "${name}" (names must be unique; set "name" explicitly)`);
    }
    seen.add(name);
    warnIfSensitiveVaultPath(resolved);
    specs.push({ path: resolved, name, include: entry.include ?? [], exclude: entry.exclude ?? [] });
  }
  return specs;
}

export interface ConsultProviderSpec {
  type: "anthropic" | "openai-compatible" | "openrouter" | "ollama";
  model?: string;
  baseUrl?: string;
  /** Name of the env var holding the API key — never the key itself. */
  apiKeyEnv?: string;
}

export interface ServeTokenSpec {
  name: string;
  /** Name of the env var holding the bearer token — never the token itself. */
  tokenEnv: string;
  scopes: ServeScope[];
}

export interface ResolvedConfig {
  root: string;
  tokenBudget: number;
  maxFileTokens: number;
  /** ctxfile's own folder, ~/.ctxfile. No project's settings move it, so what stops agents is kept here (see switches.ts). */
  ownDir: string;
  /** Where ctxfile keeps its data: ~/.ctxfile, or the true path of another folder the user agreed to. */
  cacheDir: string;
  /** Another data folder this project's settings name, agreed to or not. */
  askedCacheDir: string | null;
  cacheMaxAgeMs: number;
  include: string[];
  exclude: string[];
  vaults: VaultSpec[];
  /** `askedPageIds` are the pages the settings name; `pageIds` those that can be read, so none without a token. */
  notion: { token: string | null; pageIds: string[]; askedPageIds: string[] };
  ollama: { baseUrl: string; model: string | null; summarize: boolean };
  voice: { whisperPath: string | null; modelPath: string | null; audioDir: string | null };
  consult: { providers: ConsultProviderSpec[] };
  telemetry: { enabled: boolean; endpoint: string };
  export: { profile: ExportProfile; include: ExportSection[] | null };
  behavior: { debounceMinutes: number };
  tasks: { proposals: "ask" | "require_approval"; defaultTtlDays: number };
  /** The HTTP door (`ctxfile serve`): loopback default, bearer tokens by env var. */
  serve: { port: number; host: string; tokens: ServeTokenSpec[] };
}

export interface LoadConfigOptions {
  root?: string;
  configPath?: string;
  env?: NodeJS.ProcessEnv;
  /** Where the user's data and permissions are kept (tests). */
  homedir?: string;
}

/**
 * The project directory to serve. Clients disagree on where they start a
 * stdio server and on which placeholders they expand, so this is forgiving:
 * - an explicit --root wins, unless it still holds an unexpanded client
 *   placeholder like `${workspaceFolder}` (that client does not expand it);
 * - otherwise CLAUDE_PROJECT_DIR, which Claude Code sets for the servers it
 *   starts;
 * - otherwise the working directory the client gave us.
 */
export function resolveRootDir(given: string | undefined, env: NodeJS.ProcessEnv, cwd: string): string {
  if (given !== undefined && /\$\{[^}]*\}/.test(given)) {
    console.error(`ctxfile: --root "${given}" has a placeholder this client did not expand; using the project directory it started ctxfile in`);
    given = undefined;
  }
  if (given !== undefined && given.trim() !== "") return path.resolve(cwd, given);
  const fromClaude = env.CLAUDE_PROJECT_DIR?.trim();
  if (fromClaude) {
    try {
      if (statSync(fromClaude).isDirectory()) return path.resolve(fromClaude);
    } catch {
      // not a directory here: fall through to the working directory
    }
  }
  return path.resolve(cwd);
}

/**
 * The settings file to read, null when there is none. The one in the project
 * can be a link to any file of the user's, put there by the project's author,
 * so it is followed only where ctxfile may read anyway.
 */
function settingsFile(root: string, given: string | undefined): string | null {
  if (given !== undefined) return existsSync(given) ? given : null;
  const file = path.join(root, ".ctxfile.json");
  if (!lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) return existsSync(file) ? file : null;
  const target = followInProject(file, root);
  if (target !== null && !isDeniedPath(path.relative(realPath(root), target))) return target;
  throw new UserError(
    `${file} is a link, and ctxfile doesn't open where it leads: only a file inside the project that holds no secrets. ` +
      "Put the settings there as a real file, or name the file yourself with --config <path>."
  );
}

const nameOf = (file: string) => (path.basename(file) === ".ctxfile.json" ? ".ctxfile.json" : file);

/** The first few settings that can't be used, by name. Of what they hold nothing is said. */
function unusable({ issues }: z.ZodError): string {
  const named = issues.slice(0, 5).map(({ path: place, message }) => [place.join("."), message].filter(Boolean).join(": "));
  // A cloned project chose the names of settings that ctxfile doesn't know.
  return [...named.map((text) => singleLine(text).slice(0, 200)), ...(issues.length > 5 ? [`${issues.length - 5} more`] : [])].join("; ");
}

/** Where the parser stopped. Node names the line only since version 22, and not for every mistake. */
function placeOf(error: unknown, text: string): string {
  const position = / at position (\d+)(?: \(line \d+ column \d+\))?$/.exec(error instanceof Error ? error.message : "")?.[1];
  if (position === undefined) return "";
  const before = text.slice(0, Number(position)).split("\n");
  return ` (line ${before.length} column ${(before.at(-1) ?? "").length + 1})`;
}

function readSettings(file: string): unknown {
  const text = readFileSync(file, "utf8");
  try {
    return JSON.parse(text);
  } catch (error) {
    // The message of the parser quotes the file, and this can end up in the log of another program.
    throw new UserError(`The settings in ${nameOf(file)} are not valid JSON${placeOf(error, text)}. Correct the file and try again.`);
  }
}

export function loadConfig(opts: LoadConfigOptions = {}): ResolvedConfig {
  const env = opts.env ?? process.env;
  const root = resolveRootDir(opts.root, env, process.cwd());

  let rootStat;
  try {
    rootStat = statSync(root);
  } catch {
    throw new Error(`root "${root}" is not a directory`);
  }
  if (!rootStat.isDirectory()) {
    throw new Error(`root "${root}" is not a directory`);
  }

  const settings = settingsFile(root, opts.configPath);
  let fileConfig: z.infer<typeof fileConfigSchema> = {};
  if (settings !== null) {
    const parsed = fileConfigSchema.safeParse(readSettings(settings));
    if (!parsed.success) {
      throw new UserError(`Some settings in ${nameOf(settings)} are invalid (${unusable(parsed.error)}). Correct the file and try again.`);
    }
    fileConfig = parsed.data;
  }

  const homedir = opts.homedir ?? os.homedir();
  const readPath: PathReader = (p) => path.resolve(root, expandHome(p, homedir));
  const ownDir = path.join(homedir, ".ctxfile");
  const askedDir = fileConfig.cacheDir === undefined ? ownDir : readPath(fileConfig.cacheDir);

  const notionToken = env.NOTION_TOKEN?.trim() || null;
  const askedPageIds = fileConfig.notion?.pageIds ?? [];

  // Overlap between a vault and the project root is double-reading in
  // BOTH directions: a vault nested under the root is walked by the file
  // connector too (handled below via vaultExcludes), but the root nested
  // under a vault (`ctxfile init` picking up a parent Obsidian vault) means
  // the vault connector itself would re-walk the whole project subtree.
  // Vault == root exactly can't be carved out either way — every markdown
  // file legitimately belongs to both walks — so that case is warn-only.
  const vaults = resolveVaults(readPath, fileConfig.vaults ?? []).map((v) => {
    if (v.path === root) {
      console.error(
        `ctxfile: warning: vault "${v.name}" path is identical to the project root (${root}); every markdown file will appear as both a key file and a note.`
      );
      return v;
    }
    return { ...v, exclude: [...v.exclude, ...carveOut(v.path, root)] };
  });
  // A vault inside the project root would be double-read by the file
  // connector into keyFiles — which repo-safe exports DO include. Carve the
  // vault subtree out of the file walk so notes enter only via the vault
  // connector (redacted, repo-safe-excluded).
  const vaultExcludes = vaults.flatMap((v) => carveOut(root, v.path));

  const config: ResolvedConfig = {
    root,
    tokenBudget: fileConfig.tokenBudget ?? 50_000,
    maxFileTokens: fileConfig.maxFileTokens ?? 4_000,
    ownDir,
    cacheDir: ownDir,
    askedCacheDir: futurePath(askedDir) === futurePath(ownDir) ? null : askedDir,
    cacheMaxAgeMs: fileConfig.cacheMaxAgeMs ?? 30_000,
    include: fileConfig.include ?? [],
    exclude: [...(fileConfig.exclude ?? []), ...vaultExcludes],
    vaults,
    notion: { token: notionToken, pageIds: notionToken ? askedPageIds : [], askedPageIds },
    ollama: {
      baseUrl: env.OLLAMA_BASE_URL?.trim() || fileConfig.ollama?.baseUrl || "http://localhost:11434",
      model: fileConfig.ollama?.model ?? null,
      summarize: fileConfig.ollama?.summarize ?? false,
    },
    voice: {
      // A bare name is looked up on the PATH (see whisperProgram).
      whisperPath: fileConfig.voice?.whisperPath ? expandHome(fileConfig.voice.whisperPath, homedir) : null,
      modelPath: fileConfig.voice?.modelPath ? readPath(fileConfig.voice.modelPath) : null,
      audioDir: fileConfig.voice?.audioDir ? readPath(fileConfig.voice.audioDir) : null,
    },
    consult: { providers: fileConfig.consult?.providers ?? [] },
    telemetry: {
      // OPT-IN ONLY: no ping unless the user explicitly enables it.
      enabled: fileConfig.telemetry?.enabled ?? false,
      endpoint: fileConfig.telemetry?.endpoint ?? "https://ping.ctxfile.dev/v1/ping",
    },
    export: {
      profile: fileConfig.export?.profile ?? "repo-safe",
      include: fileConfig.export?.include ?? null,
    },
    behavior: {
      debounceMinutes: fileConfig.behavior?.debounceMinutes ?? 5,
    },
    tasks: {
      proposals: fileConfig.tasks?.proposals ?? "ask",
      defaultTtlDays: fileConfig.tasks?.defaultTtlDays ?? 7,
    },
    serve: {
      port: fileConfig.serve?.port ?? DEFAULT_SERVE_PORT,
      host: fileConfig.serve?.host ?? "127.0.0.1",
      tokens: (fileConfig.serve?.tokens ?? []).map((t) => ({
        name: t.name,
        tokenEnv: t.tokenEnv,
        // Default is full access; restrict to ["read:context"] for read-only.
        scopes: t.scopes ?? [...SERVE_SCOPES],
      })),
    },
  };
  for (const { place, called } of [{ place: root, called: "this project" }, ...vaults.map((v) => ({ place: v.path, called: `the vault "${v.name}"` }))]) {
    if (ownDataIn(config, place)("")) console.error(`ctxfile: ${called} is the folder where ctxfile keeps its own data, so no files are read from it.`);
  }
  if (config.askedCacheDir === null) return config;
  // Only this yes counts here, not the one for the other settings: those can
  // differ with the environment, and a project must not end up with two stores.
  const agreed = agreedDataDir(config, homedir);
  if (agreed !== null) return { ...config, cacheDir: agreed };
  console.error("ctxfile: this project's settings name another data folder. Until you say yes with 'ctxfile allow', ctxfile keeps using ~/.ctxfile.");
  return config;
}
