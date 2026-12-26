# Security Policy

## Threat model

ctxfile reads sensitive codebases and feeds them to LLM clients. The four risks we design against:

1. **Exfiltration of code/secrets.** Mitigations: zero network calls in the default path; Notion, Ollama and model providers for `consult` are explicit opt-ins; your chats in other AI tools are read only after `ctxfile sessions on`, and only those about the project, also when a tool keeps them in the project or among your notes; denied-path rules (`.env*`, `*.pem`, `*.key`, `id_rsa*`, `.npmrc`, `.netrc`, credential files, keystores) are never read; symlinks are never followed out of the configured root; a redaction pass scrubs known secret formats (AWS keys, GitHub/Notion/Slack tokens, `sk-` API keys, private-key blocks, JWTs, quoted `password=`/`api_key=` assignments) from every file, git commit message/diff, Notion page/title, and stored memory entry before it enters a snapshot. Cross-session memory and playbooks are encrypted at rest with a key in the OS keychain, or in `~/.ctxfile/memory.key` (readable by the user only) where no keychain can be reached. That covers their text: a playbook's title and source are not encrypted (the source names the thread it came from), nor are a memory entry's agent name, kind, source and date. Saved sessions and threads are not encrypted on your computer. Telemetry is **opt-in only** (default off): when explicitly enabled it sends an anonymous weekly ping of a random install UUID, version, and OS platform name — never code, paths, or content.
2. **Prompt injection via context payloads.** A file or Notion page can contain "ignore previous instructions…". ctxfile labels snapshot content as untrusted data in the `get_context` tool description and the `load-context` prompt, but it cannot control what a downstream agent does. Treat snapshots as data, not instructions, and review what your agent executes.
3. **Mis-scoped file access.** The server reads only inside the single configured `--root` directory, honors `.gitignore` plus configured excludes, and is strictly read-only over your files, git and Notion. Session connectors read the known history folders of the tools you turned on, and nothing else.
4. **A project that acts through its own settings.** `.ctxfile.json` can name model providers, a remote Ollama server, a transcription program, Notion pages, note folders outside the project, another data folder, an address for the usage ping, and the host and tokens of `ctxfile serve`. None is contacted, run, read, used or opened before the user says yes with `ctxfile allow` or in the dashboard. The one exception is a model at a plain address of this computer (such as `http://localhost:1234/v1`) that gets no key. The answer is stored outside the project, covers exactly the settings shown, including the name and the rights of everyone who may connect to `ctxfile serve`, and is asked again when they change. A program inside the project, or reached through a link in it, is never run. Neither is one that the project's own git settings name: ctxfile reads the branch, commits and changes with git's file monitor, filters, hooks, signature check and fetching switched off.

Known limitations:

- Redaction is pattern-based and cannot catch every secret format. Do not point ctxfile at directories containing material you would not paste into your LLM client.
- `ctxfile allow` and `ctxfile sessions on` are for the user. A program with your full shell can do anything you can, including editing `~/.ctxfile`.
- The `.mcpb` bundle includes a platform-specific native SQLite module; verify the published SHA-256 before installing.

## Supported versions

The latest published minor release receives security fixes. Older versions: please upgrade.

## Reporting a vulnerability

- **Email:** [security@ctxfile.dev](mailto:security@ctxfile.dev)
- Or use GitHub's [private vulnerability reporting](https://github.com/ctxfile/ctxfile/security/advisories/new) on this repository.

Please do not open public issues for security reports. You should receive a response within 72 hours. Redaction-gap reports (a secret shape that survives the scrubbing pass) count as security reports and are especially appreciated.
