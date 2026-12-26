import { Guide } from "@/components/Reading";
import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "CLI reference",
  description:
    "Try a sample handoff with ctxfile demo, connect your coding clients and explore the full CLI reference.",
};

export default function Cli() {
  return (
    <Guide
      group="Reference"
      title="CLI reference"
      topic="terminal"
      summary={
        <>
          Run <code>ctxfile --version</code> before following this reference. The default command starts the stdio MCP server. Guided setup and task commands require 0.7.0 or later, and the demo 0.7.2. The <code>sessions</code>, <code>allow</code> and <code>cleanup</code> commands require 0.8.0. The Mac app bundles its own copy.
        </>
      }
    >
      <h2>ctxfile (default: the MCP server)</h2>
      <pre>
        <code>ctxfile [--root &lt;dir&gt;] [--config &lt;path&gt;]</code>
      </pre>
      <p>
        Starts the stdio MCP server. Your client (Claude Code, Cursor, Claude Desktop) spawns this process,
        talks JSON-RPC over stdin/stdout, and stops it when done. Nothing listens on the network. See{" "}
        <Link href="/docs/mcp">MCP surface</Link> for what it exposes.
      </p>

      <h2>ctxfile demo</h2>
      <p>Run a sample handoff with two simulated MCP clients. Nothing is saved to your project or local history.</p>

      <h2>ctxfile connect</h2>
      <pre><code>{`ctxfile connect
ctxfile connect claude-code codex --dry-run
ctxfile connect claude-code codex
ctxfile connect --print cursor`}</code></pre>
      <p>
        List detected clients, preview registration, connect selected tools or print a snippet.
        The default is user scope. Use <code>--project</code> where supported. See{" "}
        <Link href="/docs/clients">client setup</Link> for manual options.
      </p>

      <h2>ctxfile init / pause / resume</h2>
      <pre>
        <code>{`ctxfile init              # consent prompt, then installs the behavior pack per detected harness
ctxfile init --yes        # non-interactive consent
ctxfile init --no-auto    # record that auto-capture stays off
ctxfile init --uninstall  # reverse init: remove the behavior files + consent
ctxfile init --print <h>  # print one render: claude-code|cursor|agents-md|codex|generic
ctxfile pause             # refuse all automatic checkpoints (manual saves unaffected)
ctxfile resume            # re-enable`}</code>
      </pre>
      <p>
        The <Link href="/docs/automatic">Behavior Layer</Link>: agents checkpoint on their own, announced
        every time. <code>ctxfile threads private &lt;id&gt;</code> excludes a single thread from
        auto-capture.
      </p>

      <h2>ctxfile serve</h2>
      <pre>
        <code>ctxfile serve [--port &lt;n&gt;] [--host &lt;h&gt;] [--root &lt;dir&gt;] [--config &lt;path&gt;]</code>
      </pre>
      <div className="table-scroll" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th>Flag</th>
              <th>Default</th>
              <th>Effect</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>--port</td>
              <td>4949 (or <code>serve.port</code>)</td>
              <td>Port for the Streamable HTTP endpoint at <code>/mcp</code>.</td>
            </tr>
            <tr>
              <td>--host</td>
              <td>127.0.0.1 (or <code>serve.host</code>)</td>
              <td>
                Bind address. Anything beyond loopback is refused unless <code>serve.tokens</code> is
                configured.
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p>
        The HTTP door: the same nine core tools over Streamable HTTP, one MCP session per client, each session
        bound to the bearer token that opened it. Tokens are named env vars with{" "}
        <code>read:context</code>, <code>write:sessions</code>, <code>read:tasks</code>, and{" "}
        <code>write:tasks</code> scopes; without tokens the server is loopback-only and
        DNS-rebinding-protected. Your chats in other tools, encrypted memory, consult, playbooks and voice stay on
        stdio. See{" "}
        <Link href="/docs/sync">Sync &amp; roaming</Link> for the config shape and where this door leads.
      </p>

      <h2>ctxfile ui</h2>
      <pre>
        <code>ctxfile ui [--port &lt;n&gt;] [--no-open] [--root &lt;dir&gt;] [--config &lt;path&gt;]</code>
      </pre>
      <div className="table-scroll" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th>Flag</th>
              <th>Default</th>
              <th>Effect</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>--port</td>
              <td>4747</td>
              <td>Dashboard port; if busy, the next 10 ports are tried automatically.</td>
            </tr>
            <tr>
              <td>--no-open</td>
              <td>off</td>
              <td>Print the URL instead of opening the browser.</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p>
        The server binds to <code>127.0.0.1</code> only and prints a URL carrying a one-time access token in
        the fragment (<code>#token=...</code>), which never appears in HTTP requests or logs. See{" "}
        <Link href="/docs/dashboard">Dashboard</Link>.
      </p>

      <h2>ctxfile export</h2>
      <pre>
        <code>ctxfile export [--profile repo-safe|full|custom] [--stdout] [--root &lt;dir&gt;] [--config &lt;path&gt;]</code>
      </pre>
      <div className="table-scroll" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th>Flag</th>
              <th>Default</th>
              <th>Effect</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>--profile</td>
              <td>repo-safe (or <code>export.profile</code> from config)</td>
              <td>
                Redaction profile. <code>full</code> prints a loud warning; <code>custom</code> uses the{" "}
                <code>export.include</code> allowlist. A profile with your chats, notes or Notion pages counts only
                when you name it here, not when the config does.
              </td>
            </tr>
            <tr>
              <td>--stdout</td>
              <td>off</td>
              <td>
                Write the JSON envelope to stdout for piping, instead of{" "}
                <code>.ctxfile/context.&#123;json,md&#125;</code>.
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p>
        Export always rebuilds the snapshot first; it never serves a cached one, so the artifact reflects the
        working tree as it is now. Details and the file format: <Link href="/docs/export">Cloud agents</Link>{" "}
        and the <Link href="/convention">.ctxfile convention</Link>.
      </p>

      <h2>ctxfile hooks</h2>
      <pre>
        <code>{`ctxfile hooks install     # add the managed pre-commit block
ctxfile hooks uninstall   # remove it`}</code>
      </pre>
      <p>
        Installs a managed block in <code>.git/hooks/pre-commit</code> that regenerates the repo-safe export
        and stages it, so every commit carries fresh context. It is idempotent (reinstalling updates the block
        in place), appends politely to a hook you already have, and is guarded so a failed export never blocks
        a commit. Worktrees and custom <code>core.hooksPath</code> setups are resolved through git itself.
      </p>

      <h2>ctxfile ingest</h2>
      <pre>
        <code>{`ctxfile ingest list                  # this project's agent-reported sessions
ctxfile ingest rm <id>               # delete one record by its listed id
ctxfile ingest import [--file <f>]   # import an ingest_context payload (stdin or file)`}</code>
      </pre>
      <p>
        Reviews what agents pushed through <code>ingest_context</code> or <code>save_session</code>: id,
        harness, session id, revision, last update, thread (when attached), and the summary head.{" "}
        <code>import</code> is the paste door for chats without MCP: it accepts raw JSON or a whole reply
        containing a <code>```json</code> block, validated against the same schema. Provenance and the full
        flow: <Link href="/docs/ingest">Agent-assisted sessions</Link>.
      </p>

      <h2>ctxfile memory</h2>
      <pre>
        <code>{`ctxfile memory prompt [--scope global|project] [--paste] [--harness <id>]
ctxfile memory import [--file <f>] [--harness <id>]   # stdin or file
ctxfile memory list [--scope global|project|all] [--pending]
ctxfile memory approve <id> | --all
ctxfile memory reject <id>
ctxfile memory export [--format md|json] [--scope global|project|all]`}</code>
      </pre>
      <p>
        Imported memory: what assistants know about you (<code>global</code>) or this project (
        <code>project</code>). <code>prompt</code> prints the export prompt to paste into any assistant (
        <code>--paste</code> asks for a <code>```json</code> block instead of a tool call).{" "}
        <code>import</code> reads that block from stdin or a file. <code>list</code> shows id, scope, category,
        status, date, and reporting assistants. Instructions and identity entries stay pending until{" "}
        <code>approve</code>; <code>reject</code> is permanent, even on re-import. <code>export</code> prints
        approved and active entries as dated lines under category headers, or JSON. See{" "}
        <Link href="/docs/memory">Memory import</Link>.
      </p>

      <h2>ctxfile threads</h2>
      <pre>
        <code>ctxfile threads           # id, title, session count, last active, last surface</code>
      </pre>
      <p>
        The durable work identities sessions attach to, most recently active first. Threads are created by
        saving a session with a thread name; there is deliberately no create/delete ceremony here. See{" "}
        <Link href="/docs/threads">Threads &amp; handoff</Link>.
      </p>

      <h2>ctxfile tasks</h2>
      <pre>
        <code>{`ctxfile tasks [--all] [--thread <title>]   # open tasks for this project (--all adds finished ones)
ctxfile tasks show <id>                    # one task in full, as the assignee sees it, plus history
ctxfile tasks post --thread <t> --title <t> --to <client|any> [--cap <c>]... [--days <n>]
                   [--text <t> | --file <path>]   # task text from a flag, a file, or stdin
ctxfile tasks approve <id> [--grant <cap,cap>]
ctxfile tasks reject <id> [--reason <r>]
ctxfile tasks cancel <id> [--reason <r>]
ctxfile tasks approve-effect <id>          # the exact side effect the task is waiting on, once
ctxfile tasks deny-effect <id> [--reason <r>]
ctxfile tasks freeze <thread> [--off]      # cancel open tasks and block new ones; --off lifts it
ctxfile tasks off | on                     # every task tool on this machine refuses, or works again
ctxfile tasks status                       # on or off, proposal mode, and counts
ctxfile tasks target add --kind webhook --url <https-url> [--to <client|any>] [--name <n>]
ctxfile tasks target add --kind claude-code-routine --url <routine fire URL> --token-env <VAR>
                         [--to claude-code]
ctxfile tasks target list | rm <id> | test <id>`}</code>
      </pre>
      <p>
        The human side of <Link href="/docs/tasks">cross-agent tasks</Link>. Anything that widens what agents
        may do (<code>approve</code>, <code>approve-effect</code>, <code>post</code>, <code>on</code>,{" "}
        <code>freeze --off</code>) prints what you are agreeing to and asks for a yes on an interactive
        terminal. A script or an agent&apos;s shell tool is not one, so the command refuses there and points to
        the dashboard. Approvals are signed with this device&apos;s approval key. <code>approve</code> grants
        the task&apos;s non-side-effect capabilities unless <code>--grant</code> narrows them; side effects
        always ask per effect. A task you post yourself starts approved.
      </p>
      <p>
        <code>target</code> registers push targets on your vault&apos;s relay (Sync): a webhook prints its{" "}
        <code>whsec_</code> signing secret once; a Claude Code Routine target reads the routine&apos;s token
        from the named environment variable, never from the command line. See{" "}
        <Link href="/docs/tasks#push">Push</Link>.
      </p>

      <h2>ctxfile sessions</h2>
      <pre>
        <code>{`ctxfile sessions                     # which tools ctxfile may read, for this project
ctxfile sessions on [<tool>...]      # read their chats from now on; no tool means all
ctxfile sessions off [<tool>...]     # stop reading them
                                     # --everywhere sets it for every project without its own choice`}</code>
      </pre>
      <p>
        The tools are <code>claude-code</code>, <code>cursor</code>, <code>codex</code>, <code>opencode</code>,{" "}
        <code>gemini</code>, <code>aider</code>, <code>openclaw</code> and <code>hermes</code>. All are off until
        you turn them on. <code>on</code> asks you to confirm.
      </p>

      <h2>ctxfile allow</h2>
      <p>
        Shows which services and programs this project&apos;s <code>.ctxfile.json</code> names and asks for your
        OK. <code>consult</code>, <code>distill_playbook</code>, <code>transcribe_voice</code> and summaries by a
        model on another computer wait for it. See{" "}
        <Link href="/docs/pro#allow">Say yes to a project&apos;s settings</Link>.
      </p>

      <h2>ctxfile cleanup</h2>
      <p>
        Lists the license and add-on files an earlier Pro installation left in <code>~/.ctxfile/</code>.{" "}
        <code>--yes</code> removes them, and leaves anything else you keep in those folders. Your memory, playbooks, keys and vault are never touched. The former{" "}
        <code>ctxfile activate</code> and <code>ctxfile pro</code> commands only explain that nothing needs
        activating, and will be removed in a later release.
      </p>

      <h2>Global flags</h2>
      <div className="table-scroll" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th>Flag</th>
              <th>Default</th>
              <th>Effect</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>--root &lt;dir&gt;</td>
              <td>current directory</td>
              <td>Project root to snapshot. All file access is scoped to it.</td>
            </tr>
            <tr>
              <td>--config &lt;path&gt;</td>
              <td>&lt;root&gt;/.ctxfile.json</td>
              <td>Explicit config file location.</td>
            </tr>
            <tr>
              <td>--version, -v</td>
              <td></td>
              <td>Print the version and exit.</td>
            </tr>
            <tr>
              <td>--help, -h</td>
              <td></td>
              <td>Print usage and exit.</td>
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
                Notion integration token. ctxfile reads the pages in <code>notion.pageIds</code> with it once you
                said yes with <code>ctxfile allow</code>.
              </td>
            </tr>
            <tr>
              <td>OLLAMA_BASE_URL</td>
              <td>
                Overrides <code>ollama.baseUrl</code> (default <code>http://localhost:11434</code>).
              </td>
            </tr>
            <tr>
              <td>Consult API keys</td>
              <td>
                Read from whichever env vars you name in <code>consult.providers[].apiKeyEnv</code>. Keys never
                live in config files.
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <h2>Exit behavior</h2>
      <p>
        Errors print a single <code>ctxfile: ...</code> line to stderr and exit non-zero. The default command
        runs until the client closes stdio.
      </p>
    </Guide>
  );
}
