import { Guide } from "@/components/Reading";
import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Change leads and tag agents",
  description:
    "Delegate to another AI agent, switch leads mid-task and check which context followed in the ctxfile Mac preview.",
};

export default function LeadGuide() {
  return (
    <Guide
      group="Mac preview"
      title="Switch leads mid-task"
      topic="agents"
      summary={
        <>
          The thread belongs to your workspace. The lead is the agent responsible for the current answer. Change
          it between turns without opening a new chat.
        </>
      }
    >
      <p>
        Use the <Link href="/docs/mac">Mac preview</Link> with two{" "}
        <Link href="/docs/providers">signed-in clients</Link>. The prompts below use a fictional release. They
        work without opening a project folder.
      </p>
      <h2>Let ChatGPT delegate</h2>
      <p>
        Start a new thread. Choose <strong>Lead</strong>, set ChatGPT as lead and enable Gemini under{" "}
        <strong>May consult</strong>.
      </p>
      <pre>
        <code>{`Plan release Juniper-482 for 41 testers with a cap of 8 per batch.
Delegate the calculation to Gemini. Ask it to invent a two-word
checkpoint. Return the release ID, batch sizes and checkpoint.`}</code>
      </pre>
      <p>
        Use <strong>Review team</strong> to check recipients and context. Start the turn and expand{" "}
        <strong>Team replies</strong>. Look for five batches of eight and one of one. Keep the checkpoint in
        that reply for comparison.
      </p>
      <h2>Put Gemini in charge</h2>
      <p>
        Use the lead menu in the same thread. Choose Gemini and enable ChatGPT as an assistant. Leave the
        original numbers and name out of the follow-up.
      </p>
      <pre>
        <code>{`Add seven testers to the same plan. Keep the original batch limit.
Have ChatGPT check the math. Return the release ID, checkpoint,
new total and batch sizes.`}</code>
      </pre>
      <p>
        Check the review screen for the previous turn. The new lead should preserve both names and report 48
        testers in six groups of eight. In{" "}
        <Link href="/blog/switching-leads-chatgpt-gemini">our live test</Link>, Gemini named the checkpoint
        Cedar Pulse. Your run may use a different name.
      </p>
      <h2 id="tags">Invite specific agents</h2>
      <p>
        Use <strong>Tag</strong> or type a name such as <code>@Codex</code>, <code>@ChatGPT</code>,{" "}
        <code>@Claude</code>, <code>@Gemini</code>, <code>@Grok</code> or <code>@Muse</code> in Direct or
        Lead. Codex and ChatGPT address the same participant. Tags replace the optional assistant list for
        this turn. The selected lead still writes the final answer.
      </p>
      <pre>
        <code>@Claude @Gemini review the batch plan. Where might it fail?</code>
      </pre>
      <div className="table-scroll" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th>Team choice</th>
              <th>Requests per turn</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>One agent alone</td>
              <td>One request.</td>
            </tr>
            <tr>
              <td>Lead with optional assistants</td>
              <td>
                The lead may answer immediately. Otherwise it plans, consults each selected assistant at most
                once, then summarizes.
              </td>
            </tr>
            <tr>
              <td>One tagged assistant</td>
              <td>Two requests, including the lead’s answer.</td>
            </tr>
            <tr>
              <td>Two tagged assistants</td>
              <td>
                Up to five. Both give a first reply, review the other’s work, then the lead summarizes. Peer
                review needs two successful replies.
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p>
        All participants receive the reviewed context. Tagged peers can see excerpts of each other’s first
        replies. Requests can count toward plan limits or API billing. Stop cancels outstanding work, though
        providers may already have received a request.
      </p>
      <h2>What the next lead knows</h2>
      <p>
        The brief, pins, recent questions and final answers travel with the thread. A separate report holds
        the assistant discussion. Ask the lead to include important decisions in the final answer and pin it.{" "}
        <Link href="/docs/mac#follow">Follow a project source</Link> to bring in outside work.
      </p>
      <p>
        The lead can suggest a review screen for a project, coding session, connection or pull request. You
        still choose whether to act. For a durable assignment that waits for another client, use{" "}
        <Link href="/docs/tasks">MCP tasks</Link>.
      </p>
    </Guide>
  );
}
