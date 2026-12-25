import { z } from "zod";
import { antigravity } from "./antigravity.js";
import { claude } from "./claude.js";
import { codex } from "./codex.js";
import { grok } from "./grok.js";
import { muse } from "./muse.js";
import type { ProviderAdapter } from "./contract.js";

export const clientAgent = z.enum(["chatgpt", "claude", "gemini", "grok", "muse"]);
export type Agent = z.infer<typeof clientAgent>;
export const providers: Record<Agent, ProviderAdapter> = {
  chatgpt: codex,
  claude,
  gemini: antigravity,
  grok,
  muse,
};
