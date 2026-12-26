import { Guide } from "@/components/Reading";
import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Threads & handoff",
  description:
    "Save decisions and next steps to an MCP thread. Resume it in another client or follow it in the Mac workspace.",
};

export default function ThreadsDocs() {
  return (
    <Guide
      group="Guides"
      title="Share a project thread"
      topic="switch"
      summary={
        <>
          An MCP thread holds the decisions, files and next steps you save under a shared name. To use one in a Mac conversation, open Shared context, follow the thread and choose whether to save new replies back to it.
        </>
      }
    >
      <h2>The model</h2>
      <pre>{`thread   { id, title, status, tags, created_at, last_active }
session  { ..., thread_id, continues_from }   // an ingested digest`}</pre>
      <p>
        Sessions attach to threads by <code>thread</code> title on save. Lineage runs through{" "}
        <code>continues_from</code> (the predecessor&apos;s session id), which also inherits the thread when
        the reporting agent never names one. The result is a provenance chain across providers: a ChatGPT
        digest, a Claude continuation, a local Cursor session, one timeline. Everything lives in the same local
        SQLite as <Link href="/docs/ingest">session ingest</Link>.
      </p>

      <h2>Saving: save_session</h2>
      <pre>{`"Save this session to ctxfile, thread Q3 campaign."`}</pre>
      <p>
        The agent summarizes the conversation and calls <code>save_session</code> with the digest and the
        thread name. No envelope, no harness enum to memorize: the client surface is inferred from the MCP
        client info (declare <code>harness</code> to override). Records are redacted at write,
        provenance-stamped (<code>reported_by: agent</code>, the door, revision history), and reviewable with{" "}
        <code>ctxfile ingest list</code>.
      </p>

      <h2>Resuming: continue_thread</h2>
      <pre>{`"Pick up my Q3 campaign thread. What were we doing?"`}</pre>
      <p>The resolution rules are built for &ldquo;you know what I mean&rdquo;:</p>
      <ul>
        <li>A named thread is fuzzy-matched against titles and tags (exact, containment, token overlap).</li>
        <li>
          No name defaults to the most recently active thread, and the result says so:{" "}
          <em>Resuming &ldquo;Q3 campaign&rdquo; (assumed: most recently active thread)</em>.
        </li>
        <li>Genuine ambiguity returns a shortlist so the agent can ask the user instead of guessing.</li>
      </ul>
      <p>
        The result is the merged, chronological history: every entry labeled with its harness, its door, and
        its timestamp; token budgeting keeps the newest sessions detailed and summarizes the older ones; the
        latest open items ride on top. The whole payload is marked agent-reported untrusted data, and it ends
        by pointing the model at <code>get_context</code> for the full project snapshot.
      </p>

      <h2>The handoff package</h2>
      <p>
        &ldquo;Hand this off so someone else can take over&rdquo; has a defined meaning here. When the agent
        sets <code>handoff: true</code>, validation enforces everything a cold takeover needs, and rejects
        anything less with per-section errors the agent self-corrects from:
      </p>
      <div className="table-scroll" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th>Section</th>
              <th>What it must contain</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>state</td>
              <td>What is done, what is in progress, what is not started.</td>
            </tr>
            <tr>
              <td>key_decisions</td>
              <td>The choices made and the rationale, the part chat history loses first.</td>
            </tr>
            <tr>
              <td>open_items</td>
              <td>Next actions, ordered, with blockers named.</td>
            </tr>
            <tr>
              <td>gotchas</td>
              <td>Quirks, constraints, dead ends already tried.</td>
            </tr>
            <tr>
              <td>artifacts</td>
              <td>Files/docs/links that matter, each with a one-line role.</td>
            </tr>
            <tr>
              <td>suggested_first_prompt</td>
              <td>The prompt the next agent should receive to resume cold.</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p>
        Because the contract lives in the tool description and the validator, any agent on any harness produces
        the same artifact without per-agent training. That is the point: the intelligence lives in the MCP
        surface. A handoff is presented with priority when the thread is resumed, suggested first prompt
        included.
      </p>
      <p>
        A handoff describes where the work stands, for whoever resumes next. To ask a specific agent to do the
        next piece (&ldquo;have ChatGPT draft the emails&rdquo;, &ldquo;leave the refactor for Cursor&rdquo;),
        post a <strong>task</strong> on the thread instead. The assignee finds it in its inbox, and you approve
        it on your own device before it runs. See <Link href="/docs/tasks">Tasks &amp; handoff between agents</Link>.
      </p>

      <h2>Person-to-person takeover</h2>
      <p>
        With a Sync relay and a Standard vault you can share one thread through a{" "}
        <strong>handoff grant</strong>: a token for that thread alone, read-only unless you allow more, which
        expires after seven days by default and can be revoked. A Strict vault cannot be shared this way, since
        the relay cannot read it. On the relay&apos;s computer, run{" "}
        <code>ctxfile-relay grants issue --vault &lt;id&gt; --thread &lt;title&gt; --data-dir &lt;folder&gt;</code>{" "}
        with the data folder the relay was started with. The recipient adds the relay&apos;s <code>/mcp</code> address with that token to their AI tool, and
        their agent calls <code>continue_thread</code>. The relay writes down every use of the grant. See{" "}
        <Link href="/docs/sync">Sync</Link>. There is no shared context for several users yet.
      </p>

      <h2>Seeing what you have</h2>
      <pre>{`ctxfile threads            # id, title, sessions, last active, last surface
ctxfile ingest list        # the sessions themselves, thread shown per record
ctxfile ingest rm <id>     # delete one record`}</pre>

      <h2>Slash commands</h2>
      <p>
        Client surfaces that expose MCP prompts get <code>ctx-save</code> and <code>ctx-continue</code> as
        one-tap versions of the two verbs. See the <Link href="/docs/mcp">MCP surface</Link> for the full tool
        contracts.
      </p>
    </Guide>
  );
}
