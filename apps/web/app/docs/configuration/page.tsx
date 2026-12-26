import { Guide } from "@/components/Reading";
import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Configuration",
  description:
    "Choose what agents see with .ctxfile.json. Check connector defaults, cache settings and environment variables.",
};

export default function Configuration() {
  return (
    <Guide
      group="Reference"
      title="Configure a project"
      topic="settings"
      summary={
        <>
          The MCP server works without a config file. To select files, add connectors or change caching, put <code>.ctxfile.json</code> in the project root. Configure Mac provider logins and model choices separately in Connections.
        </>
      }
    >
      <h2>Full example</h2>
      <pre>
        <code>{`{
  "tokenBudget": 50000,
  "maxFileTokens": 4000,
  "cacheDir": "~/.ctxfile",
  "cacheMaxAgeMs": 30000,
  "include": ["src/**", "docs/plan.md"],
  "exclude": ["fixtures/", "*.snap"],
  "notion": {
    "pageIds": ["1a2b3c4d-…"]
  },
  "ollama": {
    "baseUrl": "http://localhost:11434",
    "model": "qwen3:4b",
    "summarize": false
  },
  "consult": {
    "providers": [
      {
        "type": "anthropic",
        "model": "claude-sonnet-5",
        "apiKeyEnv": "ANTHROPIC_API_KEY"
      },
      {
        "type": "openai-compatible",
        "model": "gpt-5.2",
        "baseUrl": "https://api.openai.com/v1",
        "apiKeyEnv": "OPENAI_API_KEY"
      },
      {
        "type": "openrouter",
        "model": "google/gemini-2.5-pro",
        "apiKeyEnv": "OPENROUTER_API_KEY"
      },
      { "type": "ollama", "model": "qwen3:4b" }
    ]
  },
  "voice": {
    "whisperPath": "/opt/homebrew/bin/whisper-cli",
    "modelPath": "~/models/ggml-base.en.bin",
    "audioDir": "~/voice-notes"
  },
  "export": {
    "profile": "repo-safe",
    "include": ["plan", "gitState", "keyFiles"]
  },
  "tasks": {
    "proposals": "ask",
    "defaultTtlDays": 7
  },
  "serve": {
    "port": 4949,
    "tokens": [
      { "name": "tablet", "tokenEnv": "CTXFILE_TABLET_TOKEN", "scopes": ["read:context", "read:tasks"] }
    ]
  },
  "telemetry": { "enabled": false }
}`}</code>
      </pre>

      <h2>Fields</h2>
      <p>
        In a path, <code>~</code> is your home folder, and a relative path starts at the project. Settings that
        reach beyond the project wait for your OK: see <Link href="/docs/pro#allow">Turn features on</Link>.
      </p>
      <div className="table-scroll" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th>Field</th>
              <th>Default</th>
              <th>What it does</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>tokenBudget</td>
              <td>50000</td>
              <td>Total token budget for the whole snapshot. Files are greedily fitted to it.</td>
            </tr>
            <tr>
              <td>maxFileTokens</td>
              <td>4000</td>
              <td>Per-file cap. Larger files get head+tail truncation.</td>
            </tr>
            <tr>
              <td>cacheDir</td>
              <td>~/.ctxfile</td>
              <td>Where ctxfile keeps its data on this computer. Another folder needs <code>ctxfile allow</code>, and is used from the next start.</td>
            </tr>
            <tr>
              <td>cacheMaxAgeMs</td>
              <td>30000</td>
              <td>A cached snapshot younger than this is served without rebuilding.</td>
            </tr>
            <tr>
              <td>include</td>
              <td>[]</td>
              <td>Allowlist patterns for the file connector. Empty means rank-based selection.</td>
            </tr>
            <tr>
              <td>exclude</td>
              <td>[]</td>
              <td>Extra gitignore-style excludes, on top of .gitignore and denied paths.</td>
            </tr>
            <tr>
              <td>notion.pageIds</td>
              <td>[]</td>
              <td>
                Explicit Notion page IDs to ingest. Only active when <code>NOTION_TOKEN</code> is also set and you said yes with <code>ctxfile allow</code>.
              </td>
            </tr>
            <tr>
              <td>ollama.baseUrl</td>
              <td>http://localhost:11434</td>
              <td>Your local Ollama endpoint.</td>
            </tr>
            <tr>
              <td>ollama.model</td>
              <td>None</td>
              <td>Model used for the session summary.</td>
            </tr>
            <tr>
              <td>ollama.summarize</td>
              <td>false</td>
              <td>Opt-in switch for the summarizer. A model on another computer also needs <code>ctxfile allow</code>.</td>
            </tr>
            <tr>
              <td>consult.providers</td>
              <td>[]</td>
              <td>
                Providers for <code>consult</code> and playbooks. They wait for <code>ctxfile allow</code> unless they run on
                this computer without a key, at a plain address such as <code>http://localhost:1234/v1</code>. Each entry: <code>type</code> (<code>anthropic</code> |{" "}
                <code>openai-compatible</code> | <code>openrouter</code> | <code>ollama</code>), <code>model</code>,{" "}
                <code>baseUrl</code>, <code>apiKeyEnv</code>: the <em>name</em> of the env var holding the key,
                never the key itself. The <code>openrouter</code> type defaults <code>baseUrl</code> to
                OpenRouter&apos;s API and <code>apiKeyEnv</code> to <code>OPENROUTER_API_KEY</code>, so one key
                reaches hundreds of models; just pick a <code>model</code> slug.
              </td>
            </tr>
            <tr>
              <td>voice.whisperPath</td>
              <td>None</td>
              <td>Name or path of your whisper.cpp program for voice notes. A program inside the project, or reached through a link in it, is never run.</td>
            </tr>
            <tr>
              <td>voice.modelPath</td>
              <td>None</td>
              <td>Path to the whisper model file. Voice notes need it.</td>
            </tr>
            <tr>
              <td>voice.audioDir</td>
              <td>None</td>
              <td>Extra directory (besides root) that transcription may read audio from.</td>
            </tr>
            <tr>
              <td>telemetry.enabled</td>
              <td>false</td>
              <td>Opt-in anonymous install ping. Off until you set it and say yes with <code>ctxfile allow</code>.</td>
            </tr>
            <tr>
              <td>export.profile</td>
              <td>repo-safe</td>
              <td>
                Default profile for <code>ctxfile export</code>: <code>repo-safe</code> | <code>full</code> |{" "}
                <code>custom</code>. One with your chats, notes or Notion pages has to be named with{" "}
                <code>--profile</code> as well. See <Link href="/docs/export">Cloud agents</Link>.
              </td>
            </tr>
            <tr>
              <td>export.include</td>
              <td>None</td>
              <td>
                Section allowlist used by the <code>custom</code> profile: <code>plan</code>,{" "}
                <code>gitState</code>, <code>keyFiles</code>, <code>keyFileContent</code>,{" "}
                <code>notionPages</code>, <code>sessions</code>, <code>sessionSummary</code>, <code>notes</code>,{" "}
                <code>noteContent</code>.
              </td>
            </tr>
            <tr>
              <td>tasks.proposals</td>
              <td>&quot;ask&quot;</td>
              <td>
                How agent-posted tasks are gated. <code>ask</code>: the assignee may start a proposal after asking
                you in its own chat. <code>require_approval</code>: proposals wait until you approve them in the
                dashboard or the CLI. Side effects always need your yes per effect, and push never fires for a
                proposal, in either mode. See <Link href="/docs/tasks">Tasks</Link>.
              </td>
            </tr>
            <tr>
              <td>tasks.defaultTtlDays</td>
              <td>7</td>
              <td>
                Days a task stays open when the poster does not set <code>expires_in_days</code>. 1 to 30.
              </td>
            </tr>
            <tr>
              <td>serve.port / serve.host</td>
              <td>4949 / 127.0.0.1</td>
              <td>
                Where <code>ctxfile serve</code> listens. Binding beyond loopback requires{" "}
                <code>serve.tokens</code>, and such a host here needs <code>ctxfile allow</code>.
              </td>
            </tr>
            <tr>
              <td>serve.tokens</td>
              <td>[]</td>
              <td>
                Named bearer tokens for <code>ctxfile serve</code>: <code>name</code>, <code>tokenEnv</code> (the
                env var holding the value, never the value itself), and optional <code>scopes</code> from{" "}
                <code>read:context</code>, <code>write:sessions</code>, <code>read:tasks</code>,{" "}
                <code>write:tasks</code>. A token without <code>scopes</code> gets all four. A token with a list
                gets exactly that list, and upgrades never add to it. Tokens named here need{" "}
                <code>ctxfile allow</code> once. See <Link href="/docs/mcp">MCP surface</Link>.
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <h2>Environment variables</h2>
      <div className="table-scroll" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th>Variable</th>
              <th>Role</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>NOTION_TOKEN</td>
              <td>
                Notion integration token. The Notion connector activates only when this is set <em>and</em>{" "}
                <code>notion.pageIds</code> is non-empty.
              </td>
            </tr>
            <tr>
              <td>OLLAMA_BASE_URL</td>
              <td>
                Overrides <code>ollama.baseUrl</code>.
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p>
        Secrets never live in config. <code>apiKeyEnv</code> naming is deliberate. See{" "}
        <Link href="/docs/privacy">Privacy</Link> for what each opt-in actually enables.
      </p>

      <h2>CLI flags</h2>
      <pre>
        <code>{`ctxfile --root <dir>       # project root (default: cwd)
ctxfile --config <path>    # explicit config file
ctxfile ui                 # local dashboard on 127.0.0.1
ctxfile export             # write .ctxfile/context.{json,md}
ctxfile hooks install      # pre-commit export refresh
ctxfile tasks              # tasks other agents left, waiting for you
ctxfile sessions on        # let it read your chats in other tools
ctxfile allow              # say yes to what these settings ask for
ctxfile --version`}</code>
      </pre>
      <p>
        Every command and flag, including <code>export --profile/--stdout</code> and <code>ui --port</code>, is
        documented on the <Link href="/docs/cli">CLI reference</Link>.
      </p>
    </Guide>
  );
}
