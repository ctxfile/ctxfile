import { Guide } from "@/components/Reading";
import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Privacy",
  description:
    "What stays on your device, when ctxfile sends data to an agent, how optional Sync works and where history lives.",
};

export default function Privacy() {
  return (
    <Guide
      group="Trust"
      title="Protect project data"
      topic="shield"
      summary={
        <>
          By default, the local MCP server reads your project and answers a local client over stdio without calling the network. The client you connect may send tool results to its model provider.
        </>
      }
    >
      <h2>Mac conversations</h2>
      <p>The Mac app checks installed clients for status. A client may contact its provider. Direct and Lead use your selected clients or enabled APIs. A team request can share your prompt, project brief, recent messages, pinned decisions and selected sources with the lead and assistants. They can also receive one another’s replies. Review the recipients and context before sending.</p>
      <p>Threads start in session-only mode. Encrypted local history is optional. API keys use Keychain. Saving answers to a shared MCP thread creates a separate project record. Clearing workspace history won’t delete that record, a synchronized copy or any provider-held data.</p>
      <p><Link href="/docs/mac#desktop">Continue in</Link> sends a reviewed handoff to a saved provider session. While its workspace thread is open, ctxfile reads that session for new text. The provider copy can remain on disk even in session-only mode. Disconnecting stops future imports and leaves past messages in place.</p>
      <p>Web chats are isolated browser sessions. Opening a website or Mac app sends no thread. Opening an existing web chat in your browser uses its conversation URL. Uploads inside web chats go directly to that service. Check each provider’s retention settings.</p>
      <h2>Network connections</h2>
      <p>Optional <Link href="/docs/sync">Sync</Link> transfers encrypted records to your chosen relay. Standard vaults allow remote access to decrypted results with authorization. Strict vaults require decryption on your device. The following settings enable other network activity.</p>
      <div className="table-scroll" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th>Opt-in</th>
              <th>What enables it</th>
              <th>Where traffic goes</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>notion</td>
              <td>
                <code>NOTION_TOKEN</code> env var set, <code>notion.pageIds</code> listed in config, and your OK with{" "}
                <code>ctxfile allow</code>
              </td>
              <td>Notion&apos;s API, fetching only the pages you named</td>
            </tr>
            <tr>
              <td>ollama</td>
              <td>
                <code>ollama.summarize: true</code> in config
              </td>
              <td>
                Your local Ollama endpoint (default <code>http://localhost:11434</code>). An address on another
                computer also needs <code>ctxfile allow</code>
              </td>
            </tr>
            <tr>
              <td>consult providers</td>
              <td>
                <code>consult.providers</code> configured, and your OK with <code>ctxfile allow</code>
              </td>
              <td>Only the providers you listed, using API keys from env vars you named</td>
            </tr>
            <tr>
              <td>telemetry ping</td>
              <td>
                <code>telemetry.enabled: true</code> in config, and your OK with <code>ctxfile allow</code>
              </td>
              <td>An anonymous weekly ping: install count plus four usage counts (see below)</td>
            </tr>
          </tbody>
        </table>
      </div>

      <h2>Redaction</h2>
      <p>
        Everything ingested (files, Notion pages, session transcripts) passes redaction before it enters a
        snapshot. Secret-looking content (AWS keys, GitHub/Notion/Slack tokens, private keys, JWTs, quoted{" "}
        <code>password=</code>/<code>api_key=</code> assignments) is replaced, and each redaction is counted in
        the snapshot metadata so you can see it happened.
      </p>
      <p>
        Denied paths go further: <code>.env*</code>, key files, and credential files are <strong>never read at
        all</strong>. They are excluded before ingestion, not redacted after.
      </p>

      <h2>What gets written</h2>
      <p>Snapshot connectors read project sources. ctxfile keeps its cache, sessions, tasks and other saved records in local storage. Explicit commands such as export, init, hooks install and connect can write files or client settings. Review generated files before sharing them.</p>
      <p>The Mac workspace can propose a coding handoff or a draft pull request. Review the repository, branch and requested action. Authorizing a coding client can let it edit files. Creating a draft sends data to GitHub.</p>
      <p>
        <Link href="/docs/tasks">Cross-agent tasks</Link> do not change this. ctxfile stores tasks in its own
        local database, redacted like everything else, and never carries one out itself. The agent that picks up
        a task does the work with its own host&apos;s tools.
      </p>

      <h2>This website</h2>
      <p>The static site can send interaction counts, such as a demo click and its short label, to <code>ping.ctxfile.dev</code>. A site build can also enable Plausible. Site counters are independent of the optional CLI telemetry below. The handoff replays use fixed examples and make no AI requests.</p>
      <h2>Exports</h2>
      <p>
        For sharing files, <code>ctxfile export</code> defaults to the <strong>repo-safe</strong> profile. It includes the plan, Git state and a key-file
        manifest, and excludes file bodies, Notion pages, and session digests entirely. The <code>full</code>{" "}
        profile, and a custom one with your chats, notes or Notion pages, requires an explicit flag and prints a loud
        warning. Private threads never go into an export. Every profile re-runs secret redaction on
        every exported text field, and your absolute local path never appears in an export (directory basename
        only). Details: the <a href="/docs/export">export guide</a> and the{" "}
        <a href="/convention">convention spec</a>.
      </p>

      <h2>Memory encryption</h2>
      <p>
        Agents&apos; cross-session memory and your playbooks have their own encrypted
        stores under <code>~/.ctxfile/</code>. Their content is encrypted with AES-256-GCM; the key lives
        in your OS keychain, not on disk next to the data. If ctxfile can&apos;t reach a keychain when it first
        needs a key, for example on a server, it keeps the key in <code>~/.ctxfile/memory.key</code>, a file only
        your user can read. Protect that file like the data itself. Every entry records its provenance: which tool wrote
        it, when, and from what source. A playbook&apos;s title and source are not encrypted (the source names the
        thread it came from), nor are a memory entry&apos;s agent name, kind, source and date.
      </p>

      <h2>The device approval key</h2>
      <p>
        The first time it needs one (usually your first task approval in the dashboard or the CLI), ctxfile
        creates an Ed25519 key pair at{" "}
        <code>~/.ctxfile/approval-key.json</code> (inside <code>cacheDir</code>), readable only by you (mode
        600). It signs your task approvals and side-effect decisions, so a forged &ldquo;approved&rdquo; written
        by anything else fails verification. The file is never synced and never sent anywhere. With a Sync
        vault, <code>ctxfile sync</code> enrolls the public key with the vault so the relay can check
        signatures before it wakes an agent; the private key stays on the device.
      </p>

      <h2>Which clients connected</h2>
      <p>
        When an MCP client connects, ctxfile notes its name and version (as the client reports them), which
        project it connected to, whether it came in locally or over HTTP, and when. The dashboard&apos;s
        Connected agents card reads it. It lives in the local store on this machine, is never synced, and is
        never part of telemetry.
      </p>

      <h2>Telemetry, precisely</h2>
      <p>
        <strong>Off by default.</strong> If, and only if, you set <code>telemetry.enabled: true</code> and say yes to it with <code>ctxfile allow</code>, an
        anonymous ping is sent at most once a week containing: a random install UUID, the version string, a
        coarse OS platform name, and, since 0.7.0, four whole numbers counted from your local store across all
        projects on this machine:
      </p>
      <div className="table-scroll" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th>Count</th>
              <th>What it counts, over the last 30 days</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>cross_vendor_threads_30d</code>
              </td>
              <td>Threads that sessions or resumes from two or more different clients touched.</td>
            </tr>
            <tr>
              <td>
                <code>handoffs_saved_30d</code>
              </td>
              <td>Handoff packages saved.</td>
            </tr>
            <tr>
              <td>
                <code>handoffs_resumed_cross_vendor_30d</code>
              </td>
              <td>Resumes of a handoff that a different client saved in the 7 days before.</td>
            </tr>
            <tr>
              <td>
                <code>resumes_with_prompt_30d</code>
              </td>
              <td>Resumes that returned a suggested first prompt.</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p>
        Counts only: never thread titles, task text, ids, code, paths, content, or identity. The install count
        tells us how many people run ctxfile; the four numbers tell us how often work actually moves between AI
        tools, which decides how much further cross-agent features are worth building. Leave the flag unset and
        no ping ever happens.
      </p>

      <h2>What you allow stays on this computer</h2>
      <p>
        Reading your chats in other tools is off until you turn it on. Services and programs named in a
        project&apos;s <code>.ctxfile.json</code> wait for your OK. Both answers are kept in{" "}
        <code>~/.ctxfile/permissions.json</code>, so a project can&apos;t answer for you. There is no license
        check and no account.
      </p>
    </Guide>
  );
}
