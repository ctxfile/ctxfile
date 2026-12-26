# ctxfile

**Start in Claude Code. Resume in Codex or Cursor.** ctxfile is a local, open-source MCP server. Save a summary of a coding session, including decisions and next steps. A second tool can read that thread alongside the current project files and Git state. Everything is free and requires no account.

[Try the interactive example](https://ctxfile.dev/#handoff) · [Connect your tools](https://ctxfile.dev/#install) · [Privacy](https://ctxfile.dev/docs/privacy)

**Working in one conversation?** [ctxfile for Mac](https://ctxfile.dev/mac) is a separate SwiftUI app in local preview. Use the [provider clients](https://ctxfile.dev/docs/providers) to [switch leads](https://ctxfile.dev/docs/lead), invite reviewers and follow an MCP thread. Workspace turns may have no matching provider chat. The app is free and open source. Check the Mac page for installer availability.

## Quickstart

Use Node.js 20+ on macOS or Linux and 22+ on Windows. Open the same project folder in both tools on one computer.

**Works on 0.6.0 and later.** Run these once from the project directory if you use Claude Code and Codex CLI.

```sh
claude mcp add ctxfile -- npx -y ctxfile --root .
codex mcp add ctxfile -- npx -y ctxfile --root .
```

For Cursor, merge this entry into your project's `.cursor/mcp.json`, keeping any existing servers.

```json
{
  "mcpServers": {
    "ctxfile": { "command": "npx", "args": ["-y", "ctxfile", "--root", "${workspaceFolder}"] }
  }
}
```

Restart both clients. Work on a change, then try these prompts.

1. **In your first tool** — “Use ctxfile save_session to save this session on the thread ‘First handoff’. Include our decisions, why we made them, and the next step.”
2. **In a fresh chat in your second tool** — “Use ctxfile continue_thread to resume ‘First handoff’. Check get_context for the current project. What did we decide and what should we do next?”

Check the decision and next step against the original chat. If the thread is missing, compare the project roots returned by `get_context`. Your coding client may send retrieved context to its model provider.

**On 0.7.2 and later**, try a sample without configuring an agent. The demo uses two simulated clients and real MCP calls. Nothing is saved in your project.

```sh
npx -y ctxfile@latest demo
```

For guided registration, install the CLI, preview the settings and choose which tools to connect. Skip registration for tools you have already configured.

```sh
npm install -g ctxfile@latest
ctxfile connect
ctxfile connect claude-code codex --dry-run
ctxfile connect claude-code codex
```

[Client setup](https://ctxfile.dev/docs/clients) includes manual configuration and troubleshooting. On Apple Silicon Macs, you can also download the [Claude Desktop extension](https://github.com/ctxfile/ctxfile/releases/latest/download/ctxfile-macos-arm64.mcpb) and open it in Settings → Extensions.

## What you get

| Surface | What it returns |
|---|---|
| `context://current` resource | Full `ContextObject` (JSON) |
| `context://plan` resource | Just the plan document |
| `context://git` resource | Just the git state |
| `get_context` tool | Same data, model-pullable, with optional `scope`: `full` \| `plan` \| `files` \| `git` |
| `save_session` tool | The agent summarizes *this* conversation and stores it, optionally on a named **thread**; `handoff: true` enforces a complete takeover package ([threads & handoff](https://ctxfile.dev/docs/threads)) |
| `continue_thread` tool | Merged, chronological, provenance-labeled history of a thread — resume work started on any other agent |
| `list_threads` tool | The user's threads with session counts and last-active times |
| `ingest_context` tool | Enveloped bulk door, same schema family — universal session capture for harnesses without a parser ([schema + prompt snippets](https://ctxfile.dev/docs/ingest)) |
| `ingest_memory` tool | Import what an assistant knows about the user, at `global` or `project` scope; instructions and identity stay pending until approved ([memory import](https://ctxfile.dev/docs/memory)) |
| `post_task` tool | Leave a task on a thread for another client (or `any`); agent-posted tasks are proposals until the user approves them ([tasks](https://ctxfile.dev/docs/tasks)) |
| `list_tasks` tool | This client's inbox: open tasks waiting for it, or one task in full |
| `update_task` tool | Claim, release, renew, request approval for a side effect, complete, fail, reject, or cancel a task |
| `load-context` prompt | Injects the snapshot into the conversation |
| `ctx-save` / `ctx-continue` prompts | One-tap save/resume on clients that surface MCP prompts |
| `ctx-import-memory` prompt | Asks the assistant to export its memory of you through `ingest_memory` |
| `ctx-tasks` prompt | Asks the assistant to check its ctxfile tasks and start nothing until you say so |

The `ContextObject`:

```jsonc
{
  "meta": { "version": "0.1.0", "root": "...", "tokenBudget": 50000, "tokensUsed": 12345, "connectors": [...] },
  "plan": "# The Plan ...",            // from PLAN.md / TODO.md / docs/plan*.md
  "keyFiles": [{ "path": "src/index.ts", "tokens": 812, "truncated": false, "redactions": 0, "content": "..." }],
  "gitState": { "branch": "main", "staged": [], "modified": [], "untracked": [], "commits": [...], "diffSummary": "..." },
  "notionPages": [],                    // opt-in
  "memory": { "pending": 0, "global": [...], "project": [...] }, // imported memory, when any
  "sessionSummary": null                // opt-in (local Ollama)
}
```

Files are selected by rank (plan docs → README → manifests → entry points → recently modified), `.gitignore`-aware, capped per-file, and greedily fitted to a token budget.

**On your computer only (stdio, 0.8.0+)** the server also registers `remember` / `recall` / `forget` (AES-256-GCM encrypted cross-session memory, key in the OS keychain, or in a file only you can read where there is none), `consult` (ask several providers the same question over live context: Anthropic, OpenRouter, any OpenAI-compatible endpoint, or local Ollama), `distill_playbook` / `list_playbooks` / `get_playbook` / `rm_playbook` (reusable prompts an AI distills from your own saved sessions, stored encrypted), and `transcribe_voice` (local whisper.cpp). Provider keys come from your environment, and the providers bill you for what you use.

**Your chats in other tools** are off until you run `ctxfile sessions on`. The snapshot then gains `sessions`: redacted digests of your recent sessions about this project from **Claude Code, Cursor, Codex CLI, OpenCode, Gemini CLI, Aider, OpenClaw, and Hermes Agent**, so an agent in one tool picks up where an agent in another left off.

**A project's settings can't act on their own.** When `.ctxfile.json` names a model provider, a program, Notion pages, notes outside the project, another data folder, the usage ping, or who may connect to `ctxfile serve`, ctxfile shows what it asks for and waits for `ctxfile allow`. Only a model on this computer that needs no key works without it. Your answer is kept in `~/.ctxfile`, never in the project. [Turn features on](https://ctxfile.dev/docs/pro) covers each step.

On any *other* harness (or when a parser breaks), the fallback is `ingest_context`: paste a short prompt, the agent digests its own session and pushes it in — strict schema, redacted, provenance-stamped `reported_by: agent`, reviewable via `ctxfile ingest list` / `rm <id>`. Parsers win on conflicts. The prompt is the adapter, so every MCP-speaking harness is supported, including ones that don't exist yet.

**Memory import** carries what your assistants already know about you. `ctxfile memory prompt` prints one prompt for ChatGPT, Grok, Claude or any other assistant; it exports one fact per entry through `ingest_memory` (or as a JSON block for `ctxfile memory import`). Two scopes: `global` (you; every project sees it) and `project`. Instructions and identity stay pending until `ctxfile memory approve`; duplicates from different assistants merge; a rejected entry stays rejected on re-import. Active entries ride every `get_context` in a `memory` block, and `ctxfile memory export` prints them back out as dated lines. Sessions can carry `user_directives`, which become pending project instructions.

**Threads** carry work across providers: save a session to a named thread ("Q3 campaign") from one agent, and `continue_thread` hands the merged, provenance-labeled history to the next one — different harness, different model provider, cold start. When the user hands work to another agent or person, `handoff: true` makes validation require the full takeover package (state, decisions with rationale, ordered open items, gotchas, artifacts with roles, a suggested first prompt), so any agent produces the same artifact. `ctxfile serve` offers the nine core tools over Streamable HTTP with scoped bearer tokens — the local door of the [Sync & roaming](https://ctxfile.dev/docs/sync) lane.

**Tasks** let agents leave work for each other. One agent calls `post_task` on a thread for a named client ("have Cursor finish the refactor", "have ChatGPT draft the lead emails"); the assignee sees a one-line inbox hint on its next `get_context`, `continue_thread`, or `list_threads`, calls `list_tasks`, and asks the user before claiming it with `update_task`. Tasks an agent posts are proposals: only the dashboard (`ctxfile ui`, Tasks) and `ctxfile tasks approve` approve, and the CLI only on an interactive terminal, so an agent's shell tool cannot approve its own work by running the command (a speed bump, not a sandbox: a program with your full shell can do anything you can). Approvals bind to a hash of the task's content and are signed with a device Ed25519 key (`~/.ctxfile/approval-key.json`, mode 600, never synced). Side effects (`write:code`, `send:message`, `publish:external`, `spend:money`) need a separate yes on the exact effect via `request_approval`. Task text reaches the assignee as labeled data between nonce markers, never as instructions. A claim holds one agent for a 30-minute lease, atomic across processes. Limits: 3 posts a minute per connection, 10 open tasks per thread, 50 per project, 1 to 30 days of life (default 7). Kill switches: `ctxfile tasks off` and `ctxfile tasks freeze <thread>`. They work between your own tools on one machine; with [Sync](https://ctxfile.dev/docs/sync), tasks reach ChatGPT, Claude.ai, Grok, and Perplexity through the relay, and approved tasks can wake a Claude Code Routine or a signed webhook ([push](https://ctxfile.dev/docs/tasks#push)).

## Cloud agents: `ctxfile export`

Agents that don't run on your machine (hosted coding agents, CI bots) read a static artifact instead of MCP:

```bash
ctxfile export             # writes .ctxfile/context.json + context.md (repo-safe profile)
ctxfile export --stdout    # pipe the JSON envelope anywhere
ctxfile hooks install      # pre-commit: refresh + stage the artifact on every commit
```

The default **repo-safe** profile ships plan, git state, and a key-file manifest only — no file bodies, Notion content, or session digests (those need an explicit `--profile full` or `custom` on the command line, which warns loudly). Every profile re-runs secret redaction, and your absolute local path never appears in an export. The versioned file format is a public spec: [the .ctxfile convention](https://ctxfile.dev/convention).

## Local dashboard

```bash
ctxfile ui
```

A cockpit bound to `127.0.0.1` (token-gated URL, strict CSP, never network-exposed): run snapshots and watch connectors live, browse the captured context, inspect git state, manage memory, choose which chats ctxfile may read, and review what a project's settings ask for. Press `R` to snapshot, `⌘K` for the command palette.

## Privacy

**Nothing leaves your machine by default.**

- The default path (files + git) makes **zero network calls**.
- Secret-looking content (AWS keys, GitHub/Notion/Slack tokens, private keys, JWTs, quoted `password=`/`api_key=` assignments) is **redacted** before it enters the snapshot; `.env*`, key files, and credential files are **never read at all**.
- The Notion connector activates only when you set `NOTION_TOKEN`, list page IDs in config **and** say yes to them with `ctxfile allow`.
- Summarization activates only when you set `ollama.summarize: true`, and it talks to your **local** Ollama. One on another computer also needs your yes with `ctxfile allow`.
- **No telemetry by default.** An anonymous weekly ping (random install UUID, version, OS platform name, and four whole-number counts of how often work moves between AI tools: cross-vendor threads, handoffs saved, handoffs resumed by a different client, resumes with a suggested first prompt; never titles, ids, code, paths, or content) only runs if you explicitly set `telemetry.enabled: true` and say yes to it with `ctxfile allow`. See [privacy](https://ctxfile.dev/docs/privacy).

## Configuration

Optional `.ctxfile.json` in your project root:

```jsonc
{
  "tokenBudget": 50000,        // total token budget for the snapshot
  "maxFileTokens": 4000,       // per-file cap (head+tail truncation beyond it)
  "exclude": ["fixtures/"],    // extra gitignore-style excludes
  "cacheMaxAgeMs": 30000,      // serve a cached snapshot younger than this
  "notion": { "pageIds": ["<page-id>"] },   // requires NOTION_TOKEN env var
  "ollama": { "summarize": true, "model": "qwen3:4b" },  // OLLAMA_BASE_URL overrides endpoint
  "export": { "profile": "repo-safe" },     // default profile for `ctxfile export`
  "tasks": { "proposals": "ask", "defaultTtlDays": 7 },  // "require_approval": proposals wait for the dashboard/CLI
  "telemetry": { "enabled": false }  // opt-in anonymous weekly install ping; off by default
}
```

CLI:

```
ctxfile [--root <dir>] [--config <path>]   # the MCP server (stdio)
ctxfile serve [--port <n>] [--host <h>]    # the HTTP door: the core tools over Streamable HTTP
ctxfile ui [--port <n>] [--no-open]        # local dashboard on 127.0.0.1
ctxfile export [--profile <p>] [--stdout]  # write the .ctxfile convention artifact
ctxfile hooks install|uninstall            # managed pre-commit export refresh
ctxfile ingest list|rm <id>                # review agent-reported sessions
ctxfile threads                            # list threads (durable, resumable work identities)
ctxfile connect [<client>...|--all|--print <client>]  # register ctxfile in your MCP clients (backups kept)
ctxfile tasks [show|post|approve|reject|cancel|approve-effect|deny-effect|freeze|off|on|status]
                                           # cross-agent tasks: review and approve what agents left
ctxfile vault create|join|status|delete    # encrypted Sync vault on a relay (passphrase via env)
ctxfile sync                               # push/pull sessions + threads through the vault
ctxfile sessions [on|off [<tool>...]]      # which tools' chats ctxfile may read (off by default)
ctxfile allow                              # say yes to what this project's settings ask for
ctxfile cleanup [--yes]                    # list or remove license files of the former paid version
ctxfile --version | --help
```

Sync is client-side encrypted (Argon2id key derivation, XChaCha20-Poly1305 per blob, opaque blob ids): the relay — self-hosted from the open-source [`@ctxfile/relay`](https://ctxfile.dev/docs/sync) — stores ciphertext only. Standard-mode vaults let chat surfaces save and resume threads, and post and pick up tasks, through the relay's MCP endpoint; Strict-mode vaults trade that roaming for true end-to-end encryption.

Full reference: [ctxfile.dev/docs](https://ctxfile.dev/docs) (CLI, MCP surface, configuration, connectors, dashboard, privacy).

## Supported clients

| Client | Status |
|---|---|
| Claude Code | ✅ tested |
| Cursor | ✅ (18 tools, under the 40-tool cap) |
| Claude Desktop | ✅ via `.mcpb` or JSON config |
| Cline / Windsurf / custom SDK clients | ✅ generic stdio MCP |

## Security notes

- Content from files and Notion is **untrusted data**. The tool description and prompt explicitly tell models not to follow instructions embedded in it, but downstream agents vary — see [SECURITY.md](https://github.com/ctxfile/ctxfile/blob/main/SECURITY.md).
- File access is scoped to the single configured root; the server never writes to your repo, Notion, or git state.
- Verify with the MCP Inspector: `npx @modelcontextprotocol/inspector npx -y ctxfile` (use Inspector ≥ 0.14.1).

## Development

```bash
npm install
npm run build      # tsup → dist/
npm test           # vitest
npm run typecheck && npm run lint
npm run mcpb:pack  # build ctxfile.mcpb (platform-specific: bundles native sqlite)
```

Architecture: `src/server.ts` is the only module that imports the MCP SDK (spec-churn isolation); connectors in `src/connectors/` are independently failable — a broken connector degrades to an `error` entry in `meta.connectors`, never a crashed snapshot.

## License

[Apache-2.0](LICENSE). "ctxfile" and the ctxfile logo are trademarks of ctxfile; the Apache-2.0 license covers the code, not the name.
