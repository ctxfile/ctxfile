import type { CapabilityOptions, CapabilityStatus } from "../capabilities.js";
import type { ResolvedConfig } from "../config.js";
import { providerFrom } from "../consult/providers.js";
import { isThisComputer, providerTarget, settingsAllowed } from "../permissions.js";

/**
 * The settings as the dashboard shows them; secret VALUES (tokens, keys) never
 * appear. Whatever can call out has a `status` that goes by what the code does,
 * not by what is written: set isn't used while something is missing or the
 * user hasn't said yes.
 */
export function configView(config: ResolvedConfig, { homedir, env = process.env }: CapabilityOptions = {}): Record<string, unknown> {
  const { notion, ollama, telemetry, voice } = config;
  const whenAllowed: CapabilityStatus = settingsAllowed(config, homedir) ? "ready" : "needs_ok";
  const remote = !isThisComputer(ollama.baseUrl);
  return {
    tokenBudget: config.tokenBudget,
    maxFileTokens: config.maxFileTokens,
    cacheMaxAgeMs: config.cacheMaxAgeMs,
    include: config.include,
    exclude: config.exclude,
    notion: { configured: notion.token !== null, pageCount: notion.pageIds.length, status: notionStatus(config, whenAllowed) },
    ollama: {
      summarize: ollama.summarize,
      model: ollama.model,
      baseUrl: ollama.baseUrl,
      remote,
      status: !ollama.summarize ? "off" : remote ? whenAllowed : "ready",
    },
    consult: {
      providers: config.consult.providers.map((spec) => ({
        type: spec.type,
        model: spec.model ?? null,
        remote: !isThisComputer(providerTarget(spec, config).url),
        status: providerFrom(spec, config, env) === null ? "missing" : whenAllowed,
      })),
    },
    voice: { configured: voice.whisperPath !== null && voice.modelPath !== null },
    telemetry: { enabled: telemetry.enabled, status: telemetry.enabled ? whenAllowed : "off" },
  };
}

function notionStatus({ notion }: ResolvedConfig, whenAllowed: CapabilityStatus): CapabilityStatus {
  if (notion.token === null && notion.askedPageIds.length === 0) return "off";
  return notion.pageIds.length === 0 ? "missing" : whenAllowed;
}
