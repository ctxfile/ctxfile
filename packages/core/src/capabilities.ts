import { accessSync, constants, existsSync } from "node:fs";
import path from "node:path";
import type { ResolvedConfig } from "./config.js";
import { providersFromConfig } from "./consult/providers.js";
import { providerTarget, sessionSources, settingsAllowed } from "./permissions.js";
import { WHISPER_BINARIES } from "./voice/transcribe.js";

/**
 * What each local feature needs before it works. Nothing here is about
 * payment, and looking never opens the keychain or the network.
 */
export type CapabilityStatus = "ready" | "off" | "missing" | "needs_ok";

export interface Capability {
  status: CapabilityStatus;
  /** One sentence for the user: how it stands, or what to do next. */
  detail: string;
}

export type CapabilityName = "sessions" | "memory" | "playbooks" | "consult" | "voice";
export type Capabilities = Record<CapabilityName, Capability>;

export interface CapabilityOptions {
  homedir?: string;
  env?: NodeJS.ProcessEnv;
}

const NEEDS_OK: Capability = {
  status: "needs_ok",
  detail: "This project's settings name services or programs that need your OK first.",
};

function isProgram(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function hasWhisper({ voice }: ResolvedConfig, env: NodeJS.ProcessEnv): boolean {
  if (voice.whisperPath) return voice.whisperPath.includes(path.sep) ? isProgram(voice.whisperPath) : onPath(voice.whisperPath, env);
  return WHISPER_BINARIES.some((name) => onPath(name, env));
}

function onPath(name: string, env: NodeJS.ProcessEnv): boolean {
  const suffixes = process.platform === "win32" ? [".exe", ".cmd", ""] : [""];
  return (env.PATH ?? env.Path ?? "")
    .split(path.delimiter)
    .some((dir) => dir !== "" && suffixes.some((suffix) => isProgram(path.join(dir, name + suffix))));
}

function consultState(config: ResolvedConfig, allowed: boolean, env: NodeJS.ProcessEnv): Capability {
  const specs = config.consult.providers;
  if (specs.length === 0) {
    return { status: "missing", detail: "Add a model under consult.providers in .ctxfile.json. One that runs on this computer works too." };
  }
  if (!allowed) return NEEDS_OK;
  const ready = providersFromConfig(config, env).length;
  if (ready > 0) return { status: "ready", detail: `${ready} of ${specs.length} ${specs.length === 1 ? "model" : "models"} can be asked.` };
  const keys = [...new Set(specs.flatMap((spec) => providerTarget(spec, config).keyEnv ?? []))].filter((name) => !env[name]);
  return keys.length > 0
    ? { status: "missing", detail: `Set ${keys.join(" and ")} in the environment ctxfile starts in.` }
    : { status: "missing", detail: "The models in .ctxfile.json need an address and a model name." };
}

function voiceState(config: ResolvedConfig, allowed: boolean, env: NodeJS.ProcessEnv): Capability {
  const { modelPath } = config.voice;
  if (!hasWhisper(config, env)) return { status: "missing", detail: "Install whisper.cpp to turn voice notes into text on this computer." };
  if (!modelPath) return { status: "missing", detail: "Set voice.modelPath in .ctxfile.json to a whisper.cpp model." };
  if (!allowed) return NEEDS_OK;
  if (!existsSync(modelPath)) return { status: "missing", detail: "The speech model in voice.modelPath isn't there." };
  return { status: "ready", detail: "Voice notes are turned into text on this computer." };
}

export function capabilities(config: ResolvedConfig, { homedir, env = process.env }: CapabilityOptions = {}): Capabilities {
  const allowed = settingsAllowed(config, homedir);
  const sources = sessionSources(config.root, homedir);
  const consult = consultState(config, allowed, env);
  return {
    sessions:
      sources.length > 0
        ? { status: "ready", detail: `Reading this project's chats from ${sources.length} ${sources.length === 1 ? "tool" : "tools"}.` }
        : { status: "off", detail: "ctxfile reads the chats of your other tools only after you turn it on." },
    memory: { status: "ready", detail: "Encrypted on this computer." },
    playbooks: consult.status === "ready" ? { status: "ready", detail: "A model you set up turns saved sessions into prompts." } : consult,
    consult,
    voice: voiceState(config, allowed, env),
  };
}
