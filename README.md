<p align="center">
  <img src="apps/web/public/brand/logo-mark-256.png" alt="ctxfile" width="96" height="96" />
</p>

<h1 align="center">ctxfile</h1>

<p align="center"><strong>Switch agents. Keep the thread.</strong></p>

<p align="center">
  <a href="https://github.com/ctxfile/ctxfile/actions/workflows/ci.yml"><img src="https://github.com/ctxfile/ctxfile/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://www.npmjs.com/package/ctxfile"><img src="https://img.shields.io/npm/v/ctxfile" alt="npm" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue" alt="Apache-2.0" /></a>
  <a href="https://modelcontextprotocol.io"><img src="https://img.shields.io/badge/MCP-2025--11--25-black" alt="MCP" /></a>
  <a href="https://github.com/ctxfile/ctxfile/stargazers"><img src="https://img.shields.io/github/stars/ctxfile/ctxfile?style=social" alt="GitHub stars" /></a>
  <a href="https://glama.ai/mcp/servers/ctxfile/ctxfile"><img src="https://glama.ai/mcp/servers/ctxfile/ctxfile/badges/score.svg" alt="ctxfile MCP server on Glama" /></a>
</p>

<p align="center">
  <a href="https://ctxfile.dev">Website</a> ·
  <a href="https://ctxfile.dev/docs">Docs</a> ·
  <a href="#quickstart">Quickstart</a> ·
  <a href="https://ctxfile.dev/docs/clients">Clients</a> ·
  <a href="https://ctxfile.dev/convention">The .ctxfile convention</a> ·
  <a href="https://ctxfile.dev/security">Security</a>
</p>

<p align="center">
  <a href="clients/mac/README.md"><picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/images/voice-dark.webp" />
    <img src=".github/images/voice-light.webp" alt="ctxfile for Mac in voice mode. Claude and Grok work out together where a cart cache should live, while ctxfile says how far they are." width="100%" />
  </picture></a>
</p>

---

**Start in Claude Code. Resume in Codex or Cursor.** ctxfile is a local, open-source MCP server. Save a summary of a coding session, including decisions and next steps. A second tool can read that thread alongside the current project files and Git state. Everything is free and requires no account.

[Try the interactive example](https://ctxfile.dev/#handoff) · [Connect your tools](https://ctxfile.dev/#install) · [Privacy](https://ctxfile.dev/docs/privacy)

**Working in one conversation?** [ctxfile for Mac](https://ctxfile.dev/mac) is a separate SwiftUI app in local preview. Use the [provider clients](https://ctxfile.dev/docs/providers) to [switch leads](https://ctxfile.dev/docs/lead), invite reviewers and follow an MCP thread. Workspace turns may have no matching provider chat. The app is free and open source. Check the Mac page for installer availability.

<p align="center">
  <a href="clients/mac/README.md"><picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/images/memory-dark.webp" />
    <img src=".github/images/memory-light.webp" alt="Left, shared memory as a 3D map in ctxfile for Mac, with projects, threads and the agents that added to them. Right, the phone app showing the same conversation and the same map." width="100%" />
  </picture></a>
</p>

<p align="center"><sub>Talk to your agents and walk through what they remember, on your Mac or your phone. Both apps are previews you <a href="clients/mac/README.md#build-from-source">build from source</a>. The pictures show sample projects.</sub></p>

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

## Make it automatic

You stop typing "save this." One command installs a **skill** that teaches any agent, while doing its normal work, *when* to checkpoint context and to announce every save (never silent, paused any time, reviewable always):

```bash
ctxfile init
```

It renders from one canonical spec into whatever each harness reads: an Agent `SKILL.md` for **Claude Code, OpenCode, OpenClaw, and Hermes** (one portable file across all four skill systems), a **Cursor** rule, and managed **GEMINI.md** / **AGENTS.md** blocks. Details at [ctxfile.dev/docs/automatic](https://ctxfile.dev/docs/automatic).

## It follows you into the chat tabs, too

The same context your CLI and editor agents load over MCP can travel to web chatbots. Connect **Grok, ChatGPT, Claude web, or Perplexity** to your encrypted [Sync](https://ctxfile.dev/docs/sync) vault as a custom MCP connector, or `ctxfile export` and paste the envelope into any prompt box (Gemini, and anything else). Walkthrough: [ctxfile.dev/docs/webchat](https://ctxfile.dev/docs/webchat).

## Private by default

This is the part we care about most, so it goes first:

- The default path makes **zero network calls**. Files and git only.
- Secret-looking content (cloud keys, tokens, private keys, JWTs, `password=` assignments) is **redacted before it enters the snapshot**. `.env*`, key files, and credential files are never read at all.
- Snapshots read your project. Threads live in a local database. Explicit commands such as `connect`, `init`, `export` and `hooks install` can write settings or project files.
- **No telemetry by default.** The optional weekly ping reports an install ID, version, OS and aggregate usage counts.
- Network connectors (Notion, local Ollama summarization, Sync) activate only when you explicitly configure them.

- Your chats in other tools are read only after `ctxfile sessions on`. Whatever a project's settings name beyond the project, such as model providers, programs or note folders, waits for `ctxfile allow`. Only a model on this computer that needs no key works without it.

The full model, including what Sync adds and what a relay can never see, is documented at [ctxfile.dev/security](https://ctxfile.dev/security).

## What it does

| | |
|---|---|
| **Snapshot** | `get_context` returns one structured `ContextObject`: plan docs, ranked key files fitted to a token budget, git state, optional Notion pages and local-LLM summary. |
| **Save and resume** | `save_session` stores an agent-written summary of the current conversation. `continue_thread` hands the merged, provenance-labeled history to the next agent. Different harness, different provider, cold start: it picks up where you left off. |
| **Threads** | Durable identities for a piece of work ("Q3 campaign"), spanning agents and machines. `handoff: true` enforces a complete takeover package: state, decisions with rationale, ordered open items, gotchas. |
| **Memory import** | `ingest_memory` moves what ChatGPT, Grok, Claude or any assistant knows about you into ctxfile: one prompt (`ctxfile memory prompt`), a strict schema, global or per-project scope. Instructions and identity wait for your approval; duplicates merge; rejections stick. Every agent then gets it in `get_context`. [Docs](https://ctxfile.dev/docs/memory). |
| **Tasks** | `post_task`, `list_tasks`, `update_task`: one agent leaves work on a thread for another ("have ChatGPT draft the lead emails"), the assignee finds it in its inbox and asks you before starting. Agent-posted tasks are proposals until you approve them in the dashboard or CLI; approvals are signed on your device, and anything that sends, publishes, pushes code, or spends needs its own yes. [Docs](https://ctxfile.dev/docs/tasks). |
| **Universal ingest** | `ingest_context` is the schema-enforced door for any harness without a native parser. The prompt is the adapter, so every MCP-speaking agent is supported, including ones that do not exist yet. |
| **Cloud agents** | `ctxfile export` writes a static, repo-safe artifact for agents that never touch your machine (hosted coding agents, CI). The format is an open spec: [the .ctxfile convention](https://ctxfile.dev/convention). |
| **Dashboard** | `ctxfile ui`: a local cockpit on 127.0.0.1. Run snapshots, watch connectors, browse context, inspect git state. |
| **Sync (optional)** | An end-to-end encrypted vault through a relay you can self-host. Argon2id key derivation, XChaCha20-Poly1305 per blob. The relay stores ciphertext only. |

## The monorepo

| Package | What | License |
|---|---|---|
| [`packages/core`](packages/core) | `ctxfile` on npm: the MCP server, snapshot engine, threads, ingest, export, Sync client, dashboard host | Apache-2.0 |
| [`packages/relay`](packages/relay) | `@ctxfile/relay` on npm: the self-hostable Sync relay and team hub (encrypted vaults, `/mcp` endpoint, federation, audit log). One Docker image | Apache-2.0 |
| [`packages/dashboard`](packages/dashboard) + [`packages/ui-kit`](packages/ui-kit) | The local instrument UI served by `ctxfile ui` | Apache-2.0 |
| [`clients/mac`](clients/mac) | The Mac app with its agent engine and voice mode, and the [phone app](clients/mac/mobile). Built on its own, outside the root workspaces | Apache-2.0 |
| [`apps/web`](apps/web) | [ctxfile.dev](https://ctxfile.dev): site and docs | Apache-2.0 |

## Free, all of it

Everything is in this repo, under Apache-2.0. There is no paid version, no license key and no closed add-on. That includes the session connectors for **Claude Code, Cursor, Codex CLI, OpenCode, Gemini CLI, Aider, OpenClaw, and Hermes Agent**, encrypted cross-session memory, multi-provider [consult](https://ctxfile.dev/docs/pro#consult), AI-distilled prompt [Playbooks](https://ctxfile.dev/docs/playbooks), local voice notes, and the relay.

What you may still pay others for: your assistant subscriptions, API use when you add a provider key, and a server if you host the relay. Models on your own computer cost nothing per request.

Had the paid version? Update, then run `ctxfile cleanup` to see the license files you can remove. Your memory and playbooks work as before.

## Contributing

We want your issues, your PRs, and your weird harness reports. Start with [CONTRIBUTING.md](CONTRIBUTING.md). Every ingested format, every MCP client quirk, every redaction gap you find makes the whole thing better.

- **Bugs and features**: [issues](https://github.com/ctxfile/ctxfile/issues)
- **Questions and show-and-tell**: [discussions](https://github.com/ctxfile/ctxfile/discussions)
- **Security reports**: [SECURITY.md](SECURITY.md) (please do not open public issues for vulnerabilities)

```bash
git clone https://github.com/ctxfile/ctxfile.git && cd ctxfile
npm install
npm run build && npm test    # the whole gate: lint, typecheck, tests
```

## Star history

If ctxfile saves you a cold start, [a star](https://github.com/ctxfile/ctxfile) is how other people find it.

<a href="https://star-history.com/#ctxfile/ctxfile&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=ctxfile/ctxfile&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=ctxfile/ctxfile&type=Date" />
    <img alt="Star history chart" src="https://api.star-history.com/svg?repos=ctxfile/ctxfile&type=Date" />
  </picture>
</a>

## License

[Apache-2.0](LICENSE). "ctxfile" and the ctxfile logo are trademarks of ctxfile; the license covers the code, not the name.
