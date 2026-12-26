/**
 * What leads ctxfile to the data, accounts and services of whoever runs the
 * tests. A home folder of their own isn't enough: these win over it.
 */
export const REAL_PLACES = [
  "APPDATA",
  "LOCALAPPDATA",
  "XDG_DATA_HOME",
  "CLAUDE_CONFIG_DIR",
  "CLAUDE_PROJECT_DIR",
  "CODEX_HOME",
  "HERMES_HOME",
  "OPENCLAW_HOME",
  "OPENCLAW_STATE_DIR",
  "OPENCODE_DB",
  "OLLAMA_BASE_URL",
  "NOTION_TOKEN",
  "ANTHROPIC_API_KEY",
  "OPENROUTER_API_KEY",
  "CTXFILE_VAULT_PASSPHRASE",
  "CTXFILE_VAULT_RECOVERY_CODE",
  "CTXFILE_VAULT_TOKEN",
  "CTXFILE_VAULT_INVITE",
];

/** Gives this process, and every program it starts, a home folder of its own and nothing that leads elsewhere. */
export function isolateEnvironment(env: NodeJS.ProcessEnv, home: string): void {
  for (const name of REAL_PLACES) delete env[name];
  env.HOME = home;
  env.USERPROFILE = home;
}
