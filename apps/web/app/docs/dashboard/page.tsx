import { Guide } from "@/components/Reading";
import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Dashboard",
  description:
    "Run ctxfile ui to review snapshots, sessions, tasks and memories before sharing context with another agent.",
};

export default function Dashboard() {
  return (
    <Guide
      group="Getting started"
      title="Explore the dashboard"
      topic="panel"
      summary={
        <>
          Run <code>ctxfile ui</code> from your project to inspect local snapshots, threads and memory in a browser. The dashboard is also available from a Mac project. Use Workspace in the Mac app to ask an agent to act.
        </>
      }
    >
      <h2>Starting it</h2>
      <pre>
        <code>{`ctxfile ui                # opens your browser
ctxfile ui --no-open      # just prints the URL
ctxfile ui --port 5000    # explicit port (default 4747)`}</code>
      </pre>
      <p>
        The printed URL carries a one-time access token in the URL fragment. Open the dashboard through that
        URL; a bare <code>http://127.0.0.1:4747</code> is refused. The server binds to <code>127.0.0.1</code>{" "}
        only, sends a strict Content-Security-Policy, and is never reachable from your network.
      </p>

      <h2>Views</h2>
      <div className="table-scroll" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th>View</th>
              <th>What it shows</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Overview</td>
              <td>
                Run snapshots and watch them live: each connector lights up as it starts and finishes (streamed
                over SSE), the token meter fills against the budget, and recent snapshots chart their token
                usage. Stats: tokens used, key files, redactions, snapshot age (flags stale). &ldquo;Connected
                agents&rdquo; lists every MCP client that has connected to ctxfile for this project (Claude Code,
                Cursor, Codex, VS Code, anything) with its client id and when it last connected, so you can see
                setup worked. A small &ldquo;Work
                crossing tools (30 days)&rdquo; card counts, across your projects on this machine, threads that two or
                more different tools worked on, handoffs saved, handoffs picked up by a different tool, and resumes
                that came with the suggested first prompt.
              </td>
            </tr>
            <tr>
              <td>Context</td>
              <td>
                The captured ContextObject as a filterable, virtualised tree: plan, every key file with its
                token count and redactions, git state, Notion pages, notes, sessions. Files open in a
                syntax-coloured view with line numbers and wrap; plan, notes, and session text render as
                Markdown; the JSON view is collapsible. Scope switch (full / plan / files / git) and
                &ldquo;Copy payload&rdquo;.
              </td>
            </tr>
            <tr>
              <td>Git</td>
              <td>
                Staged / modified / untracked columns, a commit timeline, and the diff summary as diffstat bars
                with a raw toggle.
              </td>
            </tr>
            <tr>
              <td>Sessions</td>
              <td>
                Choose which tools&apos; chats ctxfile may read, then see their digests grouped by day, with per-source
                filters and search.
                Each shows source, turn count, and last activity.
              </td>
            </tr>
            <tr>
              <td>Memory</td>
              <td>
                <Link href="/docs/memory">Imported memory</Link> by scope (global and this project), a
                pending queue with approve and reject, and an Import sheet that copies the export prompt and takes a
                pasted reply. Below it, the encrypted memory entries, grouped by the agent that wrote them, with
                provenance, search, and forget behind a confirmation.
              </td>
            </tr>
            <tr>
              <td>Map</td>
              <td>
                What your agents share on this computer as a 3D map: projects, named threads, decisions, imported
                facts, open tasks and the agents behind them, across all projects. The same items are in a searchable
                list. Private threads, sessions saved without a thread and what an agent stored with{" "}
                <code>remember</code> are left out.
              </td>
            </tr>
            <tr>
              <td>Tasks</td>
              <td>
                The human side of <Link href="/docs/tasks">cross-agent tasks</Link> (key 9).
                &ldquo;Waiting on you&rdquo; holds agents&apos; proposals and the side effects they want to perform;
                &ldquo;Open&rdquo; holds approved work; &ldquo;Finished&rdquo; is collapsed. Each card shows the title,
                who it is from, who it is for, the thread, its state, and when it expires. Approving shows the task
                text as plain text in a fenced block labeled as written by an agent, with a checkbox per requested
                capability (side effects start unticked; each use still asks you) and a warning when an agent-written
                task can both read private data and send or publish. Effects show their full details (recipients and
                body, the diff) before Approve once or Deny. Every approval and effect decision is signed with this
                device&apos;s approval key, the same as <code>ctxfile tasks</code>. Reject and cancel ask to confirm;
                a thread can be frozen for tasks, and one switch turns task tools off for every agent. The view
                refreshes every 10 seconds while open.
              </td>
            </tr>
            <tr>
              <td>Playbooks</td>
              <td>
                Reusable prompts distilled from your sessions: filter, copy, expand, remove; placeholders like{" "}
                <code>&lt;feature&gt;</code> are highlighted so you know what to fill in.
              </td>
            </tr>
            <tr>
              <td>Consult</td>
              <td>
                Ask your configured providers a question; answers stream as Markdown in side-by-side columns,
                with a Stop button and suggested questions to start from.
              </td>
            </tr>
            <tr>
              <td>Settings</td>
              <td>
                The network gauge (how many remote opt-ins are enabled; 0 means fully local), resolved
                configuration, connector status, how each feature stands and what it needs next, and the privacy
                defaults.
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <h2>Keyboard</h2>
      <div className="table-scroll" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th>Key</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>R</td>
              <td>Run a snapshot from any view.</td>
            </tr>
            <tr>
              <td>⌘K / Ctrl+K</td>
              <td>Command palette: fuzzy search, grouped by views, actions, and settings.</td>
            </tr>
            <tr>
              <td>1 – 9</td>
              <td>Switch views.</td>
            </tr>
            <tr>
              <td>/</td>
              <td>Focus the filter in the current view.</td>
            </tr>
            <tr>
              <td>[</td>
              <td>Collapse or expand the sidebar.</td>
            </tr>
            <tr>
              <td>?</td>
              <td>Shortcuts help.</td>
            </tr>
            <tr>
              <td>Esc</td>
              <td>Close palettes and dialogs.</td>
            </tr>
          </tbody>
        </table>
      </div>

      <h2>What a project&apos;s settings ask for</h2>
      <p>
        When <code>.ctxfile.json</code> reaches beyond the project, for example to a model provider or a program,
        Settings and Consult list exactly what it wants, with an <strong>Allow for this project</strong> button.
        None of it happens before you press it. See <Link href="/docs/pro#allow">Turn features on</Link>.
      </p>

      <h2>Behavior worth knowing</h2>
      <ul>
        <li>
          Snapshot runs are single-flight: pressing R during a run does not queue a second build.
        </li>
        <li>
          If the <code>ctxfile ui</code> process dies, the page shows a &ldquo;server unreachable&rdquo; overlay
          and reconnects automatically when you restart it.
        </li>
        <li>
          The view is in the URL hash (<code>#/context</code>), so refresh and back/forward keep your place.
        </li>
        <li>The sidebar collapses to an icon rail and becomes a drawer on narrow screens.</li>
        <li>Dark and light themes; the toggle lives in the top bar and persists.</li>
      </ul>
    </Guide>
  );
}
