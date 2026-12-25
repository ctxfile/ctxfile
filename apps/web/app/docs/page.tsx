import { Guide } from "@/components/Reading";
import type { Metadata } from "next";
import { CONNECT_COMMAND, DEMO_COMMAND, SAVE_PROMPT, RESUME_PROMPT } from "@/lib/handoff";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Quickstart",
  description:
    "Connect Claude Code and Codex to the same local project, save a decision and verify the next agent can resume the thread.",
};

export default function Quickstart() {
  return (
    <Guide
      group="Getting started"
      title="Your first agent handoff"
      topic="agents"
      summary={
        <>
          Start a task in Claude Code and pick it up in Codex. The MCP server gives both agents a shared project thread. You can also switch leads inside one conversation in the Mac preview.
        </>
      }
    >
      <div className="callout">
        <p><strong>Using ctxfile for Mac?</strong> Start with the <Link href="/docs/mac">Mac setup guide</Link>, check <Link href="/docs/providers">provider sign-in</Link> and try a <Link href="/docs/lead">two-agent handoff</Link>. The Mac app includes its own server.</p>
      </div>
      <h2>Connect Claude Code and Codex</h2>
      <p>Use Node.js 20+ on macOS or Linux and 22+ on Windows. Run these once from the same project directory with Claude Code and Codex CLI installed. These commands work with ctxfile 0.6.0 and later. No ctxfile account is required.</p>
      <pre><code>{`claude mcp add ctxfile -- npx -y ctxfile --root .
codex mcp add ctxfile -- npx -y ctxfile --root .`}</code></pre>
      <p>Use the same folder when you restart both clients. Jump to <a href="#resume">Save and resume</a> or see <Link href="/docs/clients#manual">other client instructions</Link>. Each client controls how its model receives the context.</p>
      <h2>Try a sample handoff</h2>
      <pre><code>{DEMO_COMMAND}</code></pre>
      <p>
        Available from 0.7.2. The demo uses simulated clients and an in-memory database.
        Look for the checkout decision and the missing timeout test in the second client’s response.
        The demo leaves your project and client settings alone.
      </p>
      <h2>Guided setup (0.7.0+)</h2>
      <p>Skip this if you already connected your tools. Run this in your project. Replace <code>codex</code> with <code>cursor</code> if needed.</p>
      <pre><code>{CONNECT_COMMAND} claude-code codex</code></pre>
      <p>
        This changes both clients’ user settings. Append <code>--dry-run</code> to preview.
        For manual setup or older releases, use the <Link href="/docs/clients">per-client instructions</Link>.
        To use the shorter commands below, install the CLI with <code>npm install -g ctxfile@latest</code>.
      </p>
      <h2 id="resume">Save and resume</h2>
      <p>Restart both tools in the same folder. After working on a change, ask the first agent to save it.</p>
      <pre><code>{SAVE_PROMPT}</code></pre>
      <p>Open a new chat in the other tool and ask it to pick up the thread.</p>
      <pre><code>{RESUME_PROMPT}</code></pre>
      <p>
        Check that the second agent reports the same decision and next step. If the thread is missing,
        compare the <code>get_context</code> project root in both clients and run <code>ctxfile threads</code>
        in that directory. See <Link href="/docs/threads">threads and handoffs</Link> for more.
      </p>

      <h2>What your agent sees</h2>
      <div className="table-scroll" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th>Surface</th>
              <th>What it does</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>save_session · continue_thread · list_threads</td>
              <td>Save a summary, resume named work, or find your existing threads.</td>
            </tr>
            <tr>
              <td>get_context</td>
              <td>
                Tool the model calls to pull the snapshot. Optional <code>scope</code>:{" "}
                <code>full</code> | <code>plan</code> | <code>files</code> | <code>git</code>.
              </td>
            </tr>
            <tr>
              <td>ingest_context</td>
              <td>
                Any agent pushes its own session digest in: the universal session capture for unsupported
                harnesses. See <Link href="/docs/ingest">Agent-assisted sessions</Link>.
              </td>
            </tr>
            <tr>
              <td>ingest_memory</td>
              <td>
                Any assistant exports what it knows about you, reviewed before it steers anything. See{" "}
                <Link href="/docs/memory">Memory import</Link>.
              </td>
            </tr>
            <tr>
              <td>post_task · list_tasks · update_task</td>
              <td>
                Agents leave work for each other on a thread; you approve on your own device. See{" "}
                <Link href="/docs/tasks">Tasks</Link>.
              </td>
            </tr>
            <tr>
              <td>context://current</td>
              <td>Resource returning the full ContextObject as JSON.</td>
            </tr>
            <tr>
              <td>context://plan · context://git</td>
              <td>Scoped resources: just the plan, just the git state.</td>
            </tr>
            <tr>
              <td>load-context</td>
              <td>Prompt that injects the snapshot into the conversation.</td>
            </tr>
            <tr>
              <td>remember · recall · forget · consult · distill_playbook · transcribe_voice</td>
              <td>
                Memory, second opinions, playbooks and voice notes, on your computer only. See{" "}
                <Link href="/docs/pro">Turn features on</Link>.
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p>
        In practice: open your agent, say &ldquo;load context&rdquo; or let it call <code>get_context</code>, and
        it starts working with your plan, key files, and git state already in hand. No re-explaining. The full
        reference is on <Link href="/docs/mcp">MCP surface</Link>.
      </p>

      <h2>Cloud agents</h2>
      <pre>
        <code>ctxfile export</code>
      </pre>
      <p>
        Agents that don&apos;t run on your machine (hosted coding agents, CI bots) read a committed{" "}
        <code>.ctxfile/context.json</code> instead of talking MCP. The default profile is repo-safe. See{" "}
        <Link href="/docs/export">Cloud agents &amp; export</Link>.
      </p>

      <h2>Local dashboard</h2>
      <pre>
        <code>ctxfile ui</code>
      </pre>
      <p>
        Opens a dashboard bound to <code>127.0.0.1</code>. It is never exposed to your network. The access token
        is carried in the URL fragment, which never leaves the browser in HTTP requests.
      </p>

      <h2>Next steps</h2>
      <ul>
        <li>
          The complete <Link href="/docs/cli">CLI reference</Link> and <Link href="/docs/mcp">MCP surface</Link>.
        </li>
        <li>
          <Link href="/docs/configuration">Configure</Link> token budgets, includes/excludes, and opt-in
          connectors.
        </li>
        <li>
          Read the <Link href="/docs/privacy">privacy model</Link>: what runs locally (everything, by default)
          and what each opt-in enables.
        </li>
        <li>
          Tour the <Link href="/docs/dashboard">dashboard</Link>, then see{" "}
          <Link href="/docs/clients">client setup</Link> for Claude Desktop, MCP Inspector, and generic stdio
          clients.
        </li>
      </ul>
    </Guide>
  );
}
