import { PageIntro } from "@/components/PageIntro";
import type { Metadata } from "next";
import { SiteNav } from "@/components/SiteNav";
import { SiteFooter } from "@/components/SiteFooter";

export const metadata: Metadata = {
  title: "Changelog: ctxfile",
  description: "What shipped in each ctxfile release.",
};

export default function Changelog() {
  return (
    <>
      <SiteNav />

      <main className="wrap">
        <PageIntro label="Changelog" title="Releases and previews" topic="clock">
          Follow changes to the Mac workspace, MCP server and relay. Each ships independently, so check your version before trying a new workflow.
        </PageIntro>

        <div className="log-list">
          <article className="log-entry">
            <span className="log-date">Next release</span>
            <div className="log-body">
              <span className="log-tag">v0.8.0</span>
              <h2>Everything is free and open source</h2>
              <p>
                The paid version is gone. Session history, encrypted memory, consult, playbooks and voice notes
                are part of ctxfile, under Apache-2.0. The Mac and phone apps moved into the same repository.
              </p>
              <ul>
                <li>
                  ctxfile reads your chats in other tools only after <code>ctxfile sessions on</code>. If you had
                  Pro, run it once.
                </li>
                <li>
                  <code>ctxfile allow</code> shows what a project&apos;s settings ask for: model providers, programs,
                  Notion pages, notes outside the project, another data folder, the usage ping, and who may connect
                  to <code>ctxfile serve</code>. None of it happens before you say yes. If you already use one of
                  these, run it once.
                </li>
                <li>
                  <code>ctxfile export</code> holds your chats, notes or Notion pages only when you name the profile
                  with <code>--profile</code>. If a project&apos;s settings choose such a profile, it says so and
                  stops.
                </li>
                <li>
                  In <code>.ctxfile.json</code>, <code>~</code> now means your home folder in every path, and a
                  relative path starts at the project. If your <code>cacheDir</code> had a <code>~</code>, earlier data
                  is in a folder named <code>~</code> where ctxfile was started.
                </li>
                <li>
                  <code>ctxfile ui</code> has a <a href="/docs/dashboard">map</a> of everything your agents
                  remember on this computer.
                </li>
                <li>
                  Your memory and playbooks open as before. <code>ctxfile cleanup</code> lists the old license
                  files, and <code>--yes</code> removes them.
                </li>
                <li>
                  Reading a project&apos;s git status no longer starts programs that the project&apos;s own git settings
                  name. Until now, a folder someone else prepared could run one when you opened it.
                </li>
                <li>
                  A thread marked private stays on its computer: snapshots, exports and your other devices get
                  nothing new from it, and nothing can be saved into it through a relay. A session that moves into
                  one disappears from your vault and your other devices. Removing a session now also erases its
                  text, on every device that syncs.
                </li>
                <li>
                  One damaged or very large record no longer stops <code>ctxfile sync</code> from sharing the rest,
                  and a first sync with many records waits for the relay instead of failing.
                </li>
                <li>
                  If you run a relay, update it. A handoff grant that may save could overwrite and read sessions
                  outside its thread, and an import from another organization could replace yours. If you gave out
                  a <code>read+ingest</code> grant, look at what it saved with{" "}
                  <code>ctxfile-relay audit export</code>.
                </li>
                <li>
                  If you run a relay: a new vault on it needs an invite from you,{" "}
                  <code>ctxfile-relay vaults invite</code>, and a ctxfile of this version to use it. Existing vaults
                  stay as they are, and <code>--registration open</code> still lets everyone in.
                </li>
                <li>
                  <code>ctxfile activate</code> and <code>ctxfile pro</code> now only explain this, and will be
                  removed in a later release.
                </li>
                <li>
                  Breaking for programs that import ctxfile: <code>loadProModule</code>,{" "}
                  <code>inspectLicenseKey</code> and the <code>ProModule</code> types are gone from the package.
                </li>
              </ul>
              <p>
                Entries below describe each release as it was then, including the former paid version.
              </p>
            </div>
          </article>

          <article className="log-entry">
            <span className="log-date">2026-12-24</span>
            <div className="log-body">
              <span className="log-tag">v0.7.3</span>
              <h2>Your activation code stays private</h2>
              <p>
                <code>ctxfile activate</code> now asks for the code from your Pro email and keeps it hidden while
                you paste it, so it no longer ends up in your shell history. In a script, pipe the code in.
              </p>
              <ul>
                <li>
                  <code>ctxfile activate &lt;code&gt;</code> still works, so older activation emails are fine.
                </li>
                <li>
                  The Claude Desktop extension file starts on Node.js 22, 24, 25 and 26, as the 0.7.2 download
                  already did. Older files started on only one Node.js version.
                </li>
              </ul>
            </div>
          </article>

          <article className="log-entry">
            <span className="log-date">2026-12-24</span>
            <div className="log-body">
              <span className="log-tag">v0.7.2</span>
              <h2>Try a handoff before you set anything up</h2>
              <p>
                <code>npx -y ctxfile@latest demo</code> runs a sample handoff between two simulated clients through
                the real MCP tools. Nothing is saved to your project.
              </p>
              <ul>
                <li>
                  <code>ctxfile connect</code> ends with two prompts to test your first handoff, keeps backups of
                  project settings in <code>~/.ctxfile/client-backups</code>, and leaves linked settings files alone.
                </li>
              </ul>
            </div>
          </article>

          <article className="log-entry">
            <span className="log-date">2026-12-23</span>
            <div className="log-body">
              <span className="log-tag">v0.7.1</span>
              <h2>Pro installs itself</h2>
              <p>
                <code>ctxfile activate</code> with the code from your Pro email now downloads and installs Pro, so
                one command sets it up on a new machine.
              </p>
              <ul>
                <li>
                  <code>ctxfile pro install</code> updates or repairs Pro, and <code>ctxfile pro status</code>{" "}
                  shows the installed version. Nothing is installed unless ctxfile signed it.
                </li>
                <li>
                  Docs corrected: Pro does contact our license server, to renew a subscription&apos;s license and
                  to download Pro. Earlier pages said it never did. It sends your activation code, never your code
                  or context.
                </li>
              </ul>
            </div>
          </article>

          <article className="log-entry">
            <span className="log-date">2026-12-21</span>
            <div className="log-body">
              <span className="log-tag">Mac 0.3.0 · Local preview</span>
              <h2>Continue a task in a desktop app</h2>
              <p><a href="/docs/mac#desktop">Link a local chat</a> to bring new text back from ChatGPT or Claude Code. Claude remains experimental. Provider logos in the composer now stay inside the picker row.</p>
              <p>Use installed provider clients, tag reviewers and inspect their replies. The Mac preview can also follow a project thread and save new answer excerpts to it. Public download is pending.</p>
              <p>Open installed Mac apps or provider websites from Connections. The menu can also reopen recognized web chats in your browser. Check Team replies for workspace results.</p>
              <p><a href="/blog/switching-leads-chatgpt-gemini">Read the ChatGPT and Gemini test</a> or open the <a href="/docs/mac">Mac setup guide</a>.</p>
            </div>
          </article>
          <article className="log-entry">
            <span className="log-date">2026-10-18</span>
            <div className="log-body">
              <span className="log-tag">v0.7.0 · relay 0.5.0 · Preview</span>
              <h2>Agents can leave work for each other</h2>
              <p>
                A handoff says where the work stands. A task asks another agent to do the next piece: Grok leaves
                the lead emails for ChatGPT, Claude Code leaves a refactor for Cursor. You approve on your own
                device, and anything that sends or spends asks you again. Free between your own tools; in chat
                apps and with push, part of Sync.
              </p>
              <ul>
                <li>
                  Three new tools, <code>post_task</code>, <code>list_tasks</code>, and <code>update_task</code>,
                  plus the <code>ctx-tasks</code> prompt. When tasks are waiting, <code>get_context</code>,{" "}
                  <code>continue_thread</code>, and <code>list_threads</code> end with a one-line inbox hint.
                </li>
                <li>
                  Tasks an agent posts are proposals. Only the dashboard Tasks view and{" "}
                  <code>ctxfile tasks</code> approve, and the CLI only on an interactive terminal. Approvals bind
                  to the task&apos;s content and are signed with a key that never leaves the device.
                </li>
                <li>
                  Side effects (sending, publishing, pushing code, spending) need a yes on the exact effect, once.
                  Task text reaches the assignee as labeled data, never as instructions.
                </li>
                <li>
                  Limits and kill switches: 3 posts a minute per connection, 10 open tasks per thread, 50 per
                  project, 1 to 30 days of life. <code>ctxfile tasks off</code> and{" "}
                  <code>ctxfile tasks freeze &lt;thread&gt;</code>.
                </li>
                <li>
                  Sync and relay: tasks sync end-to-end encrypted with compare-and-set, so two devices never both
                  win a claim. The relay serves the task tools to ChatGPT, Claude.ai, Grok, and Perplexity on
                  Standard vaults, and wakes Claude Code Routines or signed webhooks when a task is approved.
                </li>
                <li>
                  Behavior pack B8 teaches agents to check their inbox, ask before starting, and never approve
                  their own work. The HTTP door gains <code>read:tasks</code> and <code>write:tasks</code>{" "}
                  scopes; tokens with an explicit scope list do not gain them.
                </li>
                <li>
                  The opt-in telemetry ping now carries four whole-number counts of how often work moves between
                  AI tools. Counts only; see <a href="/docs/privacy">Privacy</a>. Devices also stop
                  re-downloading sync blobs of kinds they do not understand.
                </li>
                <li>
                  Relay key hardening: the master key that wraps Standard vaults&apos; data keys now comes from a
                  platform secret (<code>CTXFILE_RELAY_MASTER_KEY</code>), so it is never on the data volume or in
                  its snapshots; the hosted relay refuses to start without it. New{" "}
                  <code>ctxfile-relay keyring status|rewrap|retire-file|new</code> for rotation.
                </li>
                <li>
                  <code>ctxfile vault delete</code> removes a vault from the relay for every device, ciphertext
                  and key wraps overwritten in place.
                </li>
                <li>
                  Connect to everything: <code>ctxfile connect</code> finds the MCP clients on your machine and
                  registers ctxfile in them (22 clients, from Claude Code, Cursor, and VS Code to Zed, Goose, and
                  JetBrains), keeping backups and every other server. The client setup page gains one-click install
                  buttons, and <a href="/setup.md">ctxfile.dev/setup.md</a> lets any agent do the setup for you.
                </li>
                <li>
                  The dashboard&apos;s Connected agents card shows every tool that has connected and when. With no{" "}
                  <code>--root</code>, ctxfile now follows Claude Code&apos;s open project, and an unexpanded{" "}
                  <code>{"${workspaceFolder}"}</code> falls back to the working directory instead of failing.
                </li>
              </ul>
              <p>
                <a href="/docs/tasks">Read the tasks guide</a>.
              </p>
            </div>
          </article>

          <article className="log-entry">
            <span className="log-date">2026-09-25</span>
            <div className="log-body">
              <span className="log-tag">v0.6.0 · relay 0.4.0</span>
              <h2>Bring your assistant&apos;s memory to every agent</h2>
              <p>
                ChatGPT, Grok, Claude, and the rest each learn how you work, then keep it to themselves. ctxfile
                now imports that memory, at the scope it belongs to, and nothing that could steer an agent goes
                live until you approve it. Free core.
              </p>
              <ul>
                <li>
                  New tool <code>ingest_memory</code> and prompt <code>ctx-import-memory</code>: an assistant
                  exports what it knows as one fact per entry, in batches of up to 100, against a strict schema
                  with field-by-field errors. Two scopes: <code>global</code> (about you, every project sees it) and{" "}
                  <code>project</code>.
                </li>
                <li>
                  Review built in: instructions and identity entries wait for your approval. Duplicates from
                  different assistants merge into one entry; a rejected entry stays rejected on re-import.
                </li>
                <li>
                  <code>get_context</code> carries active memory in a new <code>memory</code> block, attached at
                  read time so approvals show immediately, capped at 4,000 tokens.
                </li>
                <li>
                  <code>ctxfile memory prompt|import|list|approve|reject|export</code>, plus an import and review
                  section in the dashboard Memory view. <code>export</code> prints dated lines under category
                  headers, ready to paste into another assistant or an AGENTS.md.
                </li>
                <li>
                  Sessions: <code>user_directives</code> on <code>save_session</code> and{" "}
                  <code>ingest_context</code> turns rules you state mid-session into pending instructions, and{" "}
                  <code>ctxfile ingest import</code> takes a pasted session from chats without MCP.
                </li>
                <li>
                  Sync and relay: memory syncs end-to-end encrypted, global memory rides every vault, and the relay
                  serves <code>ingest_memory</code> so ChatGPT, Grok, and claude.ai can export straight into your
                  vault. Handoff grants and org federation never see memory.
                </li>
              </ul>
            </div>
          </article>

          <article className="log-entry">
            <span className="log-date">2026-09-13</span>
            <div className="log-body">
              <span className="log-tag">v0.5.0</span>
              <h2>A new instrument: the dashboard and ctxfile.dev, redesigned</h2>
              <p>
                Same engine, same privacy, a new surface. The local dashboard and this site now share one
                &ldquo;glass instrument&rdquo; design system: a deep canvas, translucent panels, and LED-grade
                status, in dark and light.
              </p>
              <ul>
                <li>
                  Dashboard shell: a grouped, collapsible sidebar with digit shortcuts, a top bar that shows the
                  snapshot recording live from any view, the <code>R</code> key everywhere, a fuzzy command
                  palette, and the view kept in the URL so refresh and back keep your place.
                </li>
                <li>
                  Reading captured context is now pleasant: syntax-coloured files with line numbers and wrap,
                  plan and session text rendered as Markdown, a collapsible JSON view, and a filterable tree
                  that stays smooth with thousands of key files.
                </li>
                <li>
                  Overview gains a token-budget gauge, connector timing bars, a usage chart over recent
                  snapshots, and the heaviest files at a glance. Git shows a commit timeline and diffstat bars.
                  Sessions group by day with source filters; Memory groups by agent with search; Playbooks
                  highlight the placeholders to fill; Consult streams Markdown with a Stop button.
                </li>
                <li>
                  ctxfile.dev: new hero, install card, docs rail grouped by topic, code windows with a copy key,
                  and a rewritten design-system page that renders the live tokens.
                </li>
                <li>No behaviour, API, or privacy change: the dashboard still makes zero network calls.</li>
              </ul>
            </div>
          </article>

          <article className="log-entry">
            <span className="log-date">2026-07-19</span>
            <div className="log-body">
              <span className="log-tag">v0.4.0</span>
              <h2>Your Obsidian vault, readable by every agent</h2>
              <p>
                Point ctxfile at a vault — any folder of markdown — and every agent you use loads your notes as
                context. Read-only, fully local, redacted like everything else.
              </p>
              <ul>
                <li>
                  Obsidian vault connector: notes join snapshots as a <code>notes</code> section, ranked by pin
                  (<code>ctxfile: pin</code> frontmatter), relevance to your recent threads, and recency — with
                  one-hop <code>[[wikilink]]</code> previews for graph context.
                </li>
                <li>
                  <code>ctxfile init</code> detects a nearby vault and offers to connect it, with PARA-aware
                  defaults (Archive and Resources stay out unless you opt in).
                </li>
                <li>
                  Privacy holds: vaults never sync, <code>repo-safe</code> exports never include notes, and every
                  note passes the same redaction as project files.
                </li>
                <li>
                  Agents now say which notes informed a context load — visibility over silence, per the behavior
                  pack.
                </li>
              </ul>
            </div>
          </article>

          <article className="log-entry">
            <span className="log-date">2026-07-15</span>
            <div className="log-body">
              <span className="log-tag">v0.3.1</span>
              <h2>One key for every model, one skill for every agent</h2>
              <p>
                Wider reach and a docs pass that checked every setup instruction against each tool&apos;s current
                documentation.
              </p>
              <ul>
                <li>
                  OpenRouter consult provider: name a model slug, set <code>OPENROUTER_API_KEY</code>, and consult
                  fans one question across hundreds of models on a single key.
                </li>
                <li>
                  Per-client setup tabs in the docs: copy-paste config for Claude Code, Cursor, Codex CLI,
                  OpenCode, Gemini CLI, OpenClaw, Hermes, Claude Desktop, and Aider.
                </li>
                <li>
                  The behavior-layer skill now renders for nine harnesses: one portable <code>SKILL.md</code> for
                  Claude Code, OpenCode, OpenClaw, and Hermes, a Cursor rule, and managed <code>GEMINI.md</code> /{" "}
                  <code>AGENTS.md</code> blocks.
                </li>
                <li>
                  Live-docs audit fixes, including Hermes tool naming (<code>mcp_ctxfile_*</code>) and the Claude
                  Desktop extension manifest.
                </li>
              </ul>
            </div>
          </article>

          <article className="log-entry">
            <span className="log-date">2026-07-14</span>
            <div className="log-body">
              <span className="log-tag">v0.3.0</span>
              <h2>Playbooks, and easy to find</h2>
              <p>A new Pro surface, and a site any search or answer engine can read.</p>
              <ul>
                <li>
                  Playbooks (Pro): ask any agent to distill a reusable prompt from your own saved sessions.
                  Stored encrypted with provenance, served back as native MCP prompts.
                </li>
                <li>
                  Discovery layer for the site: robots and sitemap, an <code>llms.txt</code>, and JSON-LD so
                  search engines and AI answer engines can read and cite ctxfile.
                </li>
                <li>A glass-case hero and a brand kit (wordmark, marks, manifest), for dark and light.</li>
              </ul>
            </div>
          </article>

          <article className="log-entry">
            <span className="log-date">2026-07-14</span>
            <div className="log-body">
              <span className="log-tag">v0.2.0</span>
              <h2>Your context, in the chat tabs</h2>
              <p>The same context your CLI and editor agents load now travels to the web chatbots.</p>
              <ul>
                <li>
                  Web-chatbot connector surface on the relay: <code>search</code> and <code>fetch</code> tools
                  built for custom connectors, plus a tokened URL for claude.ai. Connect Grok, ChatGPT, Claude
                  web, or Perplexity to your vault.
                </li>
                <li>
                  The Sync relay is published to npm as <code>@ctxfile/relay</code> and self-hostable: encrypted
                  vaults, bearer-token auth, one Docker image, deployable to Fly.
                </li>
                <li>
                  Opt-in full-conversation transcripts: keep the whole chat alongside the digest, redacted,
                  retrieved only on demand.
                </li>
                <li>Thread-naming hints, so a thread-less save can be re-filed and resumed by name.</li>
              </ul>
            </div>
          </article>

          <article className="log-entry">
            <span className="log-date">2026-07-13</span>
            <div className="log-body">
              <span className="log-tag">v0.1.1</span>
              <h2>Subscription licensing</h2>
              <p>
                Activation accepts a subscription credential that auto-refreshes a short-lived, offline-verified
                license. A Pro subscription stays valid without any phone-home while you work.
              </p>
            </div>
          </article>

          <article className="log-entry">
            <span className="log-date">2026-07-13</span>
            <div className="log-body">
              <span className="log-tag">v0.1.0</span>
              <h2>Launch: local core, threads, and Sync</h2>
              <p>The free core is Apache-2.0. The paid tiers verify their license offline and run locally.</p>
              <ul>
                <li>Snapshot engine: plan, key files, git state, opt-in Notion pages.</li>
                <li>Secret redaction on everything ingested; denied paths never read.</li>
                <li>SQLite snapshot cache; opt-in anonymous telemetry, default off.</li>
                <li>
                  MCP server over stdio and Streamable HTTP: get_context, save_session, continue_thread, list_threads,
                  ingest_context.
                </li>
                <li>Cross-provider threads: save in one agent, continue in any other; handoff packages for clean handoffs.</li>
                <li>
                  Sync: end-to-end encrypted vault on a relay you can self-host, with a recovery code for a lost
                  passphrase.
                </li>
                <li>Session connectors: Claude Code and Cursor session digests flow into the snapshot (Pro).</li>
                <li>
                  Encrypted memory: cross-session memory, AES-256-GCM at rest, key in the OS keychain, provenance on
                  every entry (Pro).
                </li>
                <li>Multi-provider consult with answer diffing: Anthropic, OpenAI-compatible, or Ollama (Pro).</li>
                <li>Voice notes via whisper.cpp with repo-aware vocabulary (Pro).</li>
                <li>Ed25519 offline licensing: signed key, local verification, 14-day grace, no phone-home.</li>
                <li>
                  Local dashboard server: <code>ctxfile ui</code>, bound to 127.0.0.1.
                </li>
              </ul>
            </div>
          </article>
        </div>
      </main>

      <SiteFooter />
    </>
  );
}
