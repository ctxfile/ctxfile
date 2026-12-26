import { Guide } from "@/components/Reading";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Playbooks",
  description:
    "Turn a successful session into a reusable prompt. Review it, then give another agent the same steps.",
};

export default function PlaybooksPage() {
  return (
    <Guide
      group="Features"
      title="Turn sessions into playbooks"
      topic="list"
      summary={
        <>
          Distill a repeatable method from saved sessions. Review the reusable prompt for private details before applying it to a new project or passing it to another agent.
        </>
      }
    >
      <p>
        Playbooks need at least one model under <code>consult.providers</code>. See{" "}
        <a href="/docs/pro#playbooks">Turn features on</a>.
      </p>

      <h2>How it works</h2>
      <ol>
        <li>
          Work normally. Sessions accumulate through <code>save_session</code>, threads, and (optionally)
          full <a href="/docs/webchat">transcripts</a>.
        </li>
        <li>
          Ask an agent connected on this computer: <em>&quot;distill a playbook from the &lt;thread&gt; thread&quot;</em>.
          The <code>distill_playbook</code> tool runs your sessions through the models configured under{" "}
          <code>consult.providers</code>: a local Ollama model means <strong>nothing leaves your
          machine</strong>; a cloud key is your explicit choice.
        </li>
        <li>
          Candidates land in the playbook library. The prompt is encrypted at rest (AES-256-GCM, key in your OS keychain, or in a file only you can read where there is none).
          Its title and source are not encrypted, so that lists work without the key; the source says which
          model made it and names the thread. All of it is redacted before write like everything ctxfile stores.
        </li>
        <li>
          Reuse anywhere: playbooks appear in the <code>ctxfile ui</code> dashboard with one-click copy, and
          the newest 50 are also served as <strong>native MCP prompts</strong> to clients that start ctxfile on
          this computer (stdio), so those with a prompt picker list them automatically. Clients connected through{" "}
          <code>ctxfile serve</code> don&apos;t get them.
        </li>
      </ol>

      <h2>A real example</h2>
      <p>
        The first playbook ever distilled came from a real session: hours of university research for a
        student blocked by one grade. The local model (qwen3:8b, on a laptop) produced a general
        &quot;educational pathway planning with constraints&quot; prompt that preserved every hard-won
        gotcha: hidden mandatory fees, conditional credit transfers, checking the department page instead of
        aggregators, even the required neutral tone. That method is now reusable for any student, in any
        chatbot, forever.
      </p>

      <h2>The tools</h2>
      <div className="table-scroll" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th>Tool</th>
              <th>What it does</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><code>distill_playbook</code></td>
              <td>Analyze a thread (or the most recent sessions) and store candidate playbooks</td>
            </tr>
            <tr>
              <td><code>list_playbooks</code></td>
              <td>Titles, ids, and provenance</td>
            </tr>
            <tr>
              <td><code>get_playbook</code></td>
              <td>One playbook&apos;s full prompt</td>
            </tr>
            <tr>
              <td><code>rm_playbook</code></td>
              <td>Delete an entry permanently</td>
            </tr>
          </tbody>
        </table>
      </div>

      <h2>Honest edges</h2>
      <ul>
        <li>
          Distillation quality tracks the model: a local 8B produces genuinely usable playbooks (that is the
          tested floor); frontier models via an API key produce sharper ones. You choose per{" "}
          <code>consult.providers</code>.
        </li>
        <li>
          Playbooks generalize what the sessions show. If the session record is thin, the playbook will be
          too; rich saves (decisions, gotchas, transcripts) distill best.
        </li>
        <li>
          The library is local and encrypted; it does not sync in this release. Distill on the machine where
          you want the prompts.
        </li>
      </ul>
    </Guide>
  );
}
