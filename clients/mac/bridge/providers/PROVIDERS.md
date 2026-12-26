# ctxfile Mac provider contracts

The [registry](registry.ts) maps a stable chat ID to one [adapter](contract.ts). The ID identifies the account family. The model ID can change independently. The shared [client runner](../clients.ts) owns process discovery, temporary directories, timeouts, cancellation and cleanup. The [bridge](../service.ts) validates and redacts inputs and outputs. [LeadTurn](../../Sources/Workspace/LeadTurn.swift) handles delegation and peer review without constructing vendor commands.

## Access and model selection

Direct and Lead prefer the provider’s installed CLI. Sign in through **Connections**. The app checks provider status when the login command exits. Use **Refresh** to check again. Saved website cookies are separate. A sign-in check establishes the login method only. Plan coverage, quotas, model availability and client configuration still apply. None of the vendor CLIs ship in the DMG.

The runner checks the per-user `Library/Application Support/ctxfile/Clients` and `.local/bin` directories, supported app bundles, Homebrew and NVM. Normal turns use a fresh directory and an environment without inherited API keys. Providers can still read their own saved settings. A command failure never retries through a different provider or a paid API.

**Model** accepts an ID supported by the installed CLI. Reset clears the override. Optional API connections use their own model IDs and Keychain entries. **Direct & Lead** opts that provider into API billing for the app session. Review shows the route before sending. API comparison sends independently to each selected endpoint.

## ChatGPT · [codex.ts](codex.ts)

- ID `chatgpt`, mentions `@ChatGPT` and `@Codex`. The app also checks the Codex binaries inside ChatGPT.app and Codex.app.
- Use `codex login`. The probe `codex login status` must identify ChatGPT. Inspect [authentication](https://developers.openai.com/codex/auth/) and [non-interactive execution](https://developers.openai.com/codex/noninteractive/) when upgrading.
- Baseline CLI 0.179.0. The adapter uses ephemeral, read-only `codex exec`, stdin and JSON lines. Only the last agent message of a completed turn becomes a reply. Check `codex exec --help` and feature flags on upgrades.
- API uses OpenAI Chat Completions. Interactive coding sessions are a separate, reviewed workspace-write launch with approval prompts and the project MCP server.

## Claude · [claude.ts](claude.ts)

- ID `claude`, mention `@Claude`. Use `claude auth login --claudeai`. The JSON status must indicate an authenticated first-party claude.ai account.
- Baseline Claude Code 2.1.319. Check `claude --help` and `claude auth status --help` against the [CLI reference](https://code.claude.com/docs/en/cli-reference) and [account terms](https://code.claude.com/docs/en/legal-and-compliance). Normal turns use print mode, stdin, safe mode, no tools, no persisted session and plain output.
- API uses Anthropic Messages and extracts text blocks. Interactive handoffs launch Claude Code with manual permission prompts and a project MCP configuration.

## Gemini · [antigravity.ts](antigravity.ts)

- ID `gemini`, mention `@Gemini`. Use `agy login` and check `agy login --status` for Google OAuth.
- Baseline Antigravity CLI 1.6.1. Automatic selection reads `agy models`, prefers a Gemini medium variant and otherwise selects the first Gemini ID. An override bypasses discovery.
- Review `agy --help`, the [command reference](https://antigravity.google/docs/cli/reference/) and the [headless event format](https://antigravity.google/docs/cli/headless/). Input is one user event on stdin. Sandbox and plan mode restrict execution. Only successful result events yield text. The separate API uses Google’s OpenAI-compatible endpoint.

## Grok · [grok.ts](grok.ts)

- ID `grok`, mention `@Grok`. Use `grok login --oauth`. The adapter reports installation only. Confirm account and billing in the client.
- Baseline Grok 0.2.16. Check `grok login --help`, `grok --help` and the [CLI reference](https://docs.grok.com/build/cli/reference). A private temporary prompt file feeds a plain response with memory, built-in tools, web search and subagents disabled.
- API uses Grok Responses with storage disabled and extracts output text from message items.

## Muse · [muse.ts](muse.ts)

- ID `muse`, mention `@Muse`. Use `muse login`. Confirm [Muse Code access](https://dev.meta.ai/help/subscriptions/what-is-a-muse-code-subscription) in the client. Installation alone yields **Check plan**.
- Baseline Muse Code 1.5.1. Check `muse exec --help` and [Muse Code](https://dev.meta.ai/docs/muse-code) for changes to the Meta provider, empty preset, private prompt file and text output. The adapter disables shell, writes, web tools and session logging.
- API uses [Meta Chat Completions](https://dev.meta.ai/docs/protocols/chat-completions).

## Linked desktop sessions

The explicit **Continue in** path uses the same subscription checks and tool restrictions as a single turn. It retains the provider session in a per-thread directory under the user's Application Support folder. No API fallback. Check the current [desktop URL scheme](https://learn.chatgpt.com/docs/app/commands), [Codex app server](https://learn.chatgpt.com/docs/app-server), [Claude CLI](https://code.claude.com/docs/en/cli-reference) and [Claude local sessions](https://code.claude.com/docs/en/sessions) before updating the adapters.

- ChatGPT uses persistent Codex JSON output and opens the validated thread UUID with the desktop URL scheme. The app server checks the thread folder and reads completed turns using pagination. Older servers can fall back to a full read when the method is unavailable. No new generation occurs on reads.
- Claude Code uses persistent JSON output and opens the returned session ID with the desktop resume command. The Mac launcher uses a temporary terminal for this command only, with no input or recording. If Claude has the session open already, continue there. The link still works. Its reader follows only that session’s local JSONL file, checks its owner and path, and excludes system reminders, tool records and unfinished writes. If a desktop version creates a new copy with another ID, that copy is outside the link. Live Claude verification requires a signed-in first-party client.
- The first exchange is already in the workspace. Store the last completed turn ID with the link, fail closed on a missing checkpoint and never import another chat by matching a title. Read limits are 16 MiB per sync and 500,000 bytes of new text per batch. See the continuity and DesktopSession tests.

## Other connectors

- **Custom API / Ollama** uses the Chat Completions adapter in [contract.ts](contract.ts) in API comparison mode. Choose a base URL including the version prefix. HTTPS is required outside loopback. Redirects are disabled. Changing the endpoint clears key reuse.
- **ctxfile MCP** uses the packaged core and the selected project. [ProjectLinks](../../Sources/Workspace/ProjectLinks.swift) refreshes followed sources before sending. An optional switch saves redacted question and final reply excerpts to the selected non-private thread. Connected clients use `save_session` and `continue_thread`. The MCP database is separate from encrypted Mac chat history. Vault sync requires separate configuration.
- **Web clients** have their own sessions. [ChatGPT](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) and [Claude](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) document remote MCP connections. The desktop stdio configuration alone cannot connect a website. No automatic website history extraction or public listener runs in the app.
- **GitHub** uses [github.ts](../github.ts), Git and an authenticated [GitHub CLI](https://cli.github.com/manual/gh_api). [Project activity](../activity.ts) reads local status and first-parent history at the selected repository root. Merged PRs are requested by **Check GitHub**, and by voice when you ask it about pull requests. Nothing else requests them. Each time ctxfile rechecks the origin and reads the default branch and closed pulls through GET requests. Draft PR review checks the repository, current user, branch and commit. Draft submission repeats the checks and verifies the remote SHA. It never pushes a branch.

## Compatibility checks

Update the relevant adapter and its [CLI fixtures](../tests/subscriptions.test.ts) or [HTTP fixtures](../tests/service.test.ts) together. Record changed login evidence, flags, response envelopes and failure cases. Keep example output synthetic. Changes to stable IDs also require updating Swift Agent, saved-thread compatibility and the mention UI.

Run `npm run lint && npm run typecheck && npm test` with Node 24 on Apple silicon. Run `npm run build` to exercise [packaged smoke tests](../../scripts/smoke.mjs) against an isolated HOME, test clients, a loopback model and the bundled MCP server. These checks do not certify a paid plan or a live model response. For a live check use an authorized account and a disposable thread with no project data.
