import type { AgentDetails, AgentState } from "../../shared/voice";
import { advice, captions, cards, clock, credits, facts, list, modelLine, moodOf, note, recent, rounds, status, statusOf, took, who } from "../src/view";
import { agents, job, state } from "./support/computer";

describe("what the scene is told", () => {
  it("shows every agent as dust until a computer answers", () => {
    const waiting = moodOf({ link: "looking", slow: false, ahead: 0 }, false, false);
    expect(waiting.phase).toBe("connecting");
    expect(waiting.figures.map(({ presence }) => presence)).toEqual([0.35, 0.35, 0.35, 0.35, 0.35]);
    expect(moodOf(undefined, false, true)).toMatchObject({ phase: "idle", still: true });
  });
  it("tells agents apart by whether they can work", () => {
    const voice = state({
      phase: "thinking",
      agents: agents({ claude: { availability: "installed" }, gemini: { availability: "checking" }, grok: { availability: "signIn" }, muse: { availability: "missing" } }),
    });
    const mood = moodOf({ link: "joined", slow: false, ahead: 0, voice }, true, false);
    expect(mood.figures.map(({ presence }) => presence)).toEqual([1, 1, 0.4, 0.4, 0.16]);
    expect(mood).toMatchObject({ phase: "thinking", measured: true });
  });
  it("links partners to their lead", () => {
    const voice = state({
      jobs: [job({ kind: "team", lead: "grok", agents: ["grok", "chatgpt"] })],
      agents: agents({ grok: { job: "j1", with: ["chatgpt"] }, chatgpt: { job: "j1", with: ["grok"] } }),
    });
    const { figures, measured } = moodOf({ link: "joined", slow: false, ahead: 0, voice }, false, false);
    expect(figures[0]).toEqual({ presence: 1, working: true, lead: 3 });
    expect(figures[3]).toEqual({ presence: 1, working: true, lead: 3 });
    expect(figures[1]).toEqual({ presence: 1, working: false, lead: 1 });
    expect(measured).toBe(false);
  });
  it("shows who is talking to whom in a discussion, and who waits", () => {
    const talk = job({ kind: "team", agents: ["claude", "chatgpt", "grok"], discussion: { status: "", open: true, stands: [], turns: [] } });
    const voice = state({
      jobs: [talk],
      agents: agents({ claude: { job: "j1", step: "Answering ChatGPT", to: "chatgpt" }, chatgpt: { job: "j1" }, grok: { job: "j1", step: "Forming a view" } }),
    });
    const { figures } = moodOf({ link: "joined", slow: false, ahead: 0, voice }, false, false);
    expect(figures[1]).toMatchObject({ working: true, lead: 0 });
    expect(figures[0]).toMatchObject({ working: false, lead: 0 });
    expect(figures[3]).toMatchObject({ working: true, lead: 3 });
  });
});

describe("words", () => {
  it("groups a discussion by round", () => {
    const turns = [{ round: 0, text: "A" }, { round: 1, text: "B" }, { round: 1, text: "C" }];
    expect(rounds({ status: "", open: false, stands: [], turns })).toEqual([
      { title: "First views", turns: [turns[0]] },
      { title: "Round 1", turns: [turns[1], turns[2]] },
    ]);
  });
  it("says what an agent is doing, or why it can't", () => {
    expect(note({ id: "claude", availability: "ready", with: [] })).toBeUndefined();
    expect(note({ id: "claude", availability: "installed", with: [] })).toBeUndefined();
    expect(note({ id: "claude", availability: "checking", with: [] })).toBe("Checking");
    expect(note({ id: "claude", availability: "missing", with: [] })).toBe("Not installed");
    expect(note({ id: "claude", availability: "signIn", with: [] })).toBe("Needs sign-in");
    expect(note({ id: "claude", availability: "ready", with: [], job: "j1" })).toBe("Working");
    expect(note({ id: "claude", availability: "ready", with: ["grok"], job: "j1", step: "Reading cart.ts" })).toBe("Working");
  });
  const claude = (change: Partial<AgentState> = {}, details: Partial<AgentDetails> = {}): AgentState => ({
    id: "claude",
    availability: "ready",
    with: [],
    details: { picked: false, replies: 0, ...details },
    ...change,
  });
  it.each([
    ["update", "Needs an update"],
    ["signIn", "Needs sign-in"],
    ["limit", "At its limit"],
    ["blocked", "Couldn’t start"],
  ] as const)("says what is wrong after a task failed: %s", (trouble, words) => {
    expect(note(claude({}, { trouble }))).toBe(words);
    expect(advice(claude({}, { trouble }))).toBeTruthy();
    // Work in progress matters more than an old problem.
    expect(note(claude({ job: "j1" }, { trouble }))).toBe("Working");
  });
  it("says in full what an agent is up to", () => {
    expect(statusOf(claude())).toBe("Ready");
    expect(advice(claude())).toBeUndefined();
    expect(statusOf(claude({ job: "j1" }))).toBe("Working");
    expect(statusOf(claude({ job: "j1", with: ["grok", "gemini"] }))).toBe("Working with Grok and Gemini");
    expect(statusOf(claude({ job: "j1", step: "Reading cart.ts" }))).toBe("Reading cart.ts");
    expect(statusOf(claude({ availability: "missing" }))).toBe("Not installed");
    expect(statusOf(claude({ availability: "installed" }))).toMatch(/first task/);
    expect(statusOf(claude({ availability: "installed" }, { last: { task: "Hi", failed: false, excerpt: "Hi" } }))).toBe("Ready");
  });
  it("lists only what is known about an agent", () => {
    expect(facts({ id: "muse", availability: "ready", with: [] })).toEqual([{ name: "This session", value: "No replies yet" }]);
    expect(modelLine(claude())).toBe("Named with its first reply");
    expect(modelLine(claude({ availability: "missing" }))).toBe("No model yet");
    expect(modelLine(claude({}, { model: { id: "o", name: "Opus 9" } }))).toBe("Opus 9");
    expect(facts(claude({}, { replies: 1, plan: "Max" }), { coding: "claude", other: "claude", review: "grok" })).toEqual([
      { name: "This session", value: "1 reply" },
      { name: "Preferred for", value: "coding and everything else" },
      { name: "Plan", value: "Max" },
    ]);
  });
  it("credits replies with their model and time", () => {
    const reply = { agent: "claude" as const, model: "Opus 9", ms: 8200, failed: false };
    expect(credits(job())).toEqual([]);
    expect(credits(job({ replies: [reply] }))).toEqual(["Opus 9, 8 s"]);
    expect(credits(job({ replies: [{ ...reply, model: undefined }] }))).toEqual(["8 s"]);
    const team = job({ agents: ["claude", "grok"], replies: [{ agent: "grok", ms: 150_000, failed: true }, reply] });
    expect(credits(team)).toEqual(["Grok couldn’t answer, 2 min 30 s", "Claude with Opus 9, 8 s"]);
    expect([took(200), took(60_000)]).toEqual(["1 s", "1 min"]);
  });
  it("names who has a job", () => {
    expect(who(job())).toBe("Claude");
    expect(who(job({ kind: "team", lead: "grok", agents: ["grok", "chatgpt"] }))).toBe("Grok with ChatGPT");
    expect(who(job({ lead: "grok", agents: ["grok", "chatgpt", "claude"] }))).toBe("Grok and ChatGPT and Claude");
    expect(list([])).toBe("");
    expect(list(["claude", "gemini", "muse"])).toBe("Claude, Gemini and Muse");
  });
  it("keeps working jobs and the newest result", () => {
    const jobs = [
      job({ id: "a", state: "done", startedAt: 1, endedAt: 20 }),
      job({ id: "b", state: "failed", startedAt: 2, endedAt: 30 }),
      job({ id: "c", state: "stopped", startedAt: 3, endedAt: 40 }),
      job({ id: "d", startedAt: 10 }),
    ];
    expect(cards(jobs, new Set()).map(({ id }) => id)).toEqual(["d", "b"]);
    expect(cards(jobs, new Set(["b"])).map(({ id }) => id)).toEqual(["d", "a"]);
    expect(cards([], new Set())).toEqual([]);
    const next = job({ id: "e", startedAt: 50 });
    expect(cards([...jobs, next], new Set()).map(({ id }) => id)).toEqual(["d", "e"]);
    // Stopping that newer job doesn't bring an old result back.
    expect(cards([...jobs, { ...next, state: "stopped", endedAt: 60 }], new Set()).map(({ id }) => id)).toEqual(["d"]);
  });
  it("captions the latest whole sentences", () => {
    expect(recent("One. Two! Three?")).toBe("One. Two! Three?");
    expect(recent("First sentence here. Second one. Third", 20)).toBe("Second one. Third");
    expect(recent("Look in cart.ts for version 3.2 first. Then stop.", 12)).toBe("Then stop.");
    expect(recent("  ")).toBe("");
    expect(recent("Line one\nstill one. Two.", 5)).toBe("Two.");
    const long = "a".repeat(400);
    expect(recent(long)).toBe(long);
  });
  it("shows the question until its reply begins", () => {
    const you = { id: 1, who: "you" as const, text: "Hi", final: true };
    const voice = { id: 2, who: "voice" as const, text: "Hello.", final: true };
    expect(captions([you])).toEqual({ you });
    expect(captions([you, voice])).toEqual({ voice: { id: 2, text: "Hello." } });
    expect(captions([you, voice, { ...you, id: 3, text: "Next" }])).toEqual({ you: { ...you, id: 3, text: "Next" } });
    expect(captions([voice])).toEqual({ voice: { id: 2, text: "Hello." } });
    expect(captions([])).toEqual({ you: undefined });
    // What was asked can be written down after the reply began. It still comes before it.
    const late = { ...you, id: 3 };
    expect(captions([late, { ...voice, final: false }])).toEqual({ voice: { id: 2, text: "Hello." } });
    expect(captions([late, voice])).toEqual({ voice: { id: 2, text: "Hello." } });
  });
  it("has a word for every phase", () => {
    const phases = ["idle", "connecting", "listening", "hearing", "thinking", "speaking"] as const;
    expect(phases.map((phase) => status(state({ phase })))).toEqual(["Off", "Connecting", "Listening", "Hearing you", "Thinking", "Speaking"]);
    expect(status(state({ phase: "listening", muted: true }))).toBe("Muted");
    const typed = { ...state().provider, typed: true };
    expect(status(state({ phase: "listening", provider: typed }))).toBe("Ready");
  });
  it("counts time up from zero", () => {
    expect([clock(-500), clock(9_000), clock(61_000), clock(3_600_000)]).toEqual(["0:00", "0:09", "1:01", "60:00"]);
  });
});
