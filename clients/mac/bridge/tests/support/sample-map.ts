import { agentNames, type AgentID, type MemoryMap } from "../../../shared/voice.js";
import { arrange, type Unplaced } from "../../map-layout.js";

type Entry = { title: string; by: AgentID[]; decisions?: string[]; task?: [string, AgentID, waiting?: boolean] };
const everywhere = ["Answer in plain English first", "The team works from Nairobi", "Never push without asking", "Prices are in shillings"];
const projects: { name: string; facts: string[]; threads: Entry[] }[] = [
  {
    name: "storefront",
    facts: ["Checkout runs on one page", "Cards are handled by the bank, never by us", "Launch is on 3 March"],
    threads: [
      { title: "Checkout redesign", by: ["claude", "chatgpt"], decisions: ["Pay first, sign up after", "Drop the address step", "Keep the cart for 30 days"], task: ["Check the totals on a slow phone", "grok"] },
      { title: "Search feels slow", by: ["grok"], decisions: ["Search as you type, after two letters"] },
      { title: "Names for the loyalty plan", by: ["chatgpt", "gemini", "claude"], decisions: ["Call it Rafiki"] },
      { title: "Refund emails", by: ["claude"], task: ["Approve the new wording", "claude", true] },
    ],
  },
  {
    name: "field-app",
    facts: ["Must work without a signal", "Photos stay on the phone until Wi-Fi"],
    threads: [
      { title: "Offline maps", by: ["gemini", "claude"], decisions: ["Download the county, not the country"] },
      { title: "Battery drain on old phones", by: ["grok", "chatgpt"], decisions: ["Check the place every five minutes", "Stop when the phone lies still"] },
      { title: "Sign in with a phone number", by: ["muse"] },
    ],
  },
  { name: "website", facts: ["Written for shop owners, not developers"], threads: [{ title: "Pricing page", by: ["claude", "muse"], decisions: ["Show one plan"] }, { title: "Launch post", by: ["chatgpt"] }] },
  { name: "reports", facts: [], threads: [{ title: "Weekly sales summary", by: ["gemini"], task: ["Send the first one on Friday", "gemini"] }] },
];
const note = (count: number) => count + (count === 1 ? " entry" : " entries");

/** A believable memory for pictures and tests. Every app reads the same one, so none can drift from the engine. */
export function sampleMap(): MemoryMap {
  const at = Date.UTC(2026, 11, 20, 9);
  const points: Unplaced[] = [{ id: "core", kind: "core", title: "Every project", note: "What all your agents know, everywhere" }];
  const later: Unplaced[] = [];
  const ties = new Map<AgentID, string[]>();
  let id = 0;
  for (const { name, facts, threads } of projects) {
    const home = "project:/Users/you/" + name;
    const root = "/Users/you/" + name;
    points.push({ id: home, kind: "project", title: name, note: "~/" + name, at, home: "core", weight: threads.length, root });
    for (const text of facts) later.push({ id: "fact:" + ++id, kind: "fact", title: text, text, note: "Shared in " + name, at, home, root, ref: id });
    for (const { title, by, decisions = [], task } of threads) {
      const thread = "thread:" + ++id;
      const names = new Intl.ListFormat("en").format(by.map((agent) => agentNames[agent]));
      later.push({ id: thread, kind: "thread", title, text: "We looked at " + title.toLowerCase() + " together.", note: note(by.length * 4) + " with " + names, at, home, weight: by.length * 4, root, ref: id });
      for (const agent of by) ties.set(agent, [...(ties.get(agent) ?? []), thread]);
      decisions.forEach((text, index) => later.push({ id: `decision:${id}:${index}`, kind: "decision", title: text, text, note: "Decided in " + title, at, home: thread }));
      if (task) {
        const [text, agent, waiting] = task;
        const state = waiting ? "waiting for you" : "being worked on";
        later.push({ id: "task:" + id, kind: "task", title: text, text, note: `Task for ${agentNames[agent]}, ${state}`, ...(waiting ? { waiting } : {}), at, home: thread, root });
      }
    }
  }
  for (const [index, text] of everywhere.entries())
    later.push({ id: "fact:" + ++id, kind: "fact", title: text, text, note: index ? "Shared with every project" : "Shared with every project, once you approve it", ...(index ? {} : { waiting: true }), at, home: "core", ref: id });
  const order: Unplaced["kind"][] = ["thread", "decision", "fact", "task"];
  later.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  const agents = [...ties].map(([agent, threads]): Unplaced => ({ id: "agent:" + agent, kind: "agent", title: agentNames[agent], note: "Added " + note(threads.length * 4), agent, ties: threads }));
  return arrange([...points, ...later, ...agents], 3);
}
