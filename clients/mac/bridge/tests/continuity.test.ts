import { afterEach, beforeEach, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codexHistory, updates } from "../providers/session-history.js";
import { perform, type DesktopServices } from "../service.js";
import { running } from "./support/running.js";

let home: string, services: DesktopServices;
const threadID = "26a7c9bd-817d-470f-942b-7c35b2caa476";
const sessionID = "11111111-1111-4111-9111-111111111111";
const secret = "sk-" + "s".repeat(30);
const send = { action: "linkSession", agent: "chatgpt", threadID, text: "Where next? " + secret };
const read = { action: "readSession", agent: "chatgpt", threadID, sessionID };
const folder = () => join(home, "Library/Application Support/ctxfile/Conversations", threadID);

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "ctxfile-link-")));
  mkdirSync(join(home, ".local/bin"), { recursive: true });
  services = {
    clientHome: home,
    request: async () => {
      throw new Error("unexpected HTTP");
    },
  };
});
afterEach(() => rmSync(home, { force: true, recursive: true }));

function program(name: string, script: string) {
  writeFileSync(join(home, ".local/bin", name), "#!" + process.execPath + "\n" + script, { mode: 0o700 });
}
const codex = `
const args=process.argv.slice(2)
if (args.includes("status")) console.error("Logged in using ChatGPT");
else if (args[0]==="exec") {
  const input=require("node:fs").readFileSync(0,"utf8")
  if (args.includes("--ephemeral") || !args.includes("read-only") || args.join(" ").includes("Where") ||
     input.includes("${secret}") || !input.includes("Where next?")) process.exit(1)
  console.log(JSON.stringify({type:"thread.started",thread_id:"${sessionID}"}))
  console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:"Seed"}}))
  console.log(JSON.stringify({type:"turn.completed"}))
} else if (args[0]==="app-server") {
  require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
    const {id,method,params}=JSON.parse(line)
    if(method==="initialized") return
    if(method!=="initialize"&&params.threadId!=="${sessionID}")process.exit(1)
    const turn = (id,status="completed")=>({id,status,items:[
      {type:"userMessage",content:[{type:"text",text:"Question "+id}]},
      {type:"commandExecution",text:"private"},
      {type:"agentMessage",phase:"commentary",text:"private"},
      {type:"agentMessage",phase:"final_answer",text:"Answer ${secret}"}]})
    const result=method==="initialize"?{}:method==="thread/read"?
      {thread:{cwd:"ROOT",id:params.threadId}}:params.cursor?
      {data:[turn("first")], nextCursor:null}:
      {data:[turn("busy","inProgress"),turn("second")],nextCursor:"older"}
    console.log(JSON.stringify({id,result}))
  })
}`;

it("creates a persistent thread only after review, pages completed turns and never imports tool traces", async () => {
  program("codex", codex.replace("ROOT", folder()));
  expect(await perform(send, services)).toEqual({ sessionID, text: "Seed" });
  const batch = await perform(read, services);
  expect(batch).toEqual({
    cursor: "second",
    messages: [
      { role: "user", text: "Question second" },
      { role: "assistant", text: "Answer [REDACTED:api-key]" },
    ],
  });
  expect(await perform({ ...read, cursor: batch.cursor }, services)).toEqual({
    cursor: "second",
    messages: [],
  });
  expect(await perform({ ...read, cursor: "removed" }, services)).toEqual({ error: "session" });
  program("codex", codex.replace("ROOT", "/another/project"));
  expect(await perform(read, services)).toEqual({ error: "session" });
});

it("reads an older Codex thread when pagination is unsupported without resuming", async () => {
  const legacy = codex
    .replace("ROOT", folder())
    .replace(
      "const result=method",
      'if(method==="thread/turns/list"){console.log(JSON.stringify({id,error:{code:-32601}}));return} const result=method',
    )
    .replace("id:params.threadId", 'id:params.threadId,turns:params.includeTurns?[turn("first"),turn("second")]:[]');
  program("codex", legacy);
  expect(await perform(send, services)).toEqual({ sessionID, text: "Seed" });
  expect((await perform(read, services)).cursor).toBe("second");
});

it("waits until the program it read from has really ended, even one that won't listen", async () => {
  const pid = join(home, "pid");
  program("codex", "process.on('SIGTERM',()=>{});setInterval(()=>{},1000);require('node:fs').writeFileSync(" + JSON.stringify(pid) + ",String(process.pid));" + codex.replace("ROOT", home));
  const client = { agent: "chatgpt", binary: join(home, ".local/bin/codex"), home } as const;
  expect(await codexHistory({ client, cwd: home, sessionID })).toHaveLength(2);
  const id = Number(readFileSync(pid, "utf8"));
  const left = running(id);
  if (left) process.kill(id, "SIGKILL");
  expect(left).toBe(false);
});

it.each([
  ["stops answering", "", 4000],
  ["never comes to the end of a line", "const talk=()=>process.stdout.write('x'.repeat(1<<20),talk);talk();", 20_000],
])("gives up when a program that another one started %s", { timeout: 20_000 }, async (_, script, patience) => {
  const pid = join(home, "pid");
  const child = "require('node:fs').writeFileSync(" + JSON.stringify(pid) + ",String(process.pid));setInterval(()=>{},1000);" + script;
  // Its output stays open when only the one that was started is ended.
  program("codex", "require('node:child_process').spawn(process.execPath,['-e'," + JSON.stringify(child) + "],{stdio:'inherit'});setInterval(()=>{},1000)");
  const client = { agent: "chatgpt", binary: join(home, ".local/bin/codex"), home } as const;
  const outcome = codexHistory({ client, cwd: home, sessionID }, patience).then(() => "read", () => "failed");
  const waited = new Promise((done) => setTimeout(done, 12_000, "still waiting").unref());
  expect(await Promise.race([outcome, waited])).toBe("failed");
  expect(running(Number(readFileSync(pid, "utf8")))).toBe(false);
});

type Row = [id: string, type: "user" | "assistant", content: unknown, stop?: string | null];
const says = (text: string) => [{ type: "text", text }];
const calls = [{ type: "tool_use", id: "t", name: "Read", input: {} }];
const returns = [{ type: "tool_result", tool_use_id: "t", content: "private" }];
/** What is new in a Claude session with these rows after the seed. */
async function news(rows: Row[], { cursor = "seed", age = 0, clean = (text: string) => text } = {}) {
  const directory = join(home, ".claude/projects", home.replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(directory, { recursive: true });
  const path = join(directory, sessionID + ".jsonl");
  const all: Row[] = [["handoff", "user", "Where next?"], ["seed", "assistant", says("Seed"), "end_turn"], ...rows];
  writeFileSync(path, all.map(([uuid, type, content, stop]) => JSON.stringify({ uuid, sessionId: sessionID, type, message: { role: type, content, stop_reason: stop } }) + "\n").join(""));
  const written = Date.now() / 1000 - age;
  utimesSync(path, written, written);
  return updates({ client: { agent: "claude", binary: "", home }, cwd: home, sessionID, cursor }, clean);
}
const user = (text: string) => ({ role: "user", text });
const assistant = (text: string) => ({ role: "assistant", text });

it("waits for Claude's answer instead of taking what it says on the way for it", async () => {
  const rows: Row[] = [
    ["1", "user", "Is it fixed?"],
    ["2", "assistant", says("Let me check"), null],
    ["3", "assistant", calls, null],
    ["4", "user", returns],
    ["5", "assistant", says("Yes, it is."), "end_turn"],
    ["6", "assistant", says("It was the cache."), "end_turn"],
  ];
  for (const count of [2, 3, 4]) expect(await news(rows.slice(0, count)), String(count)).toEqual({ cursor: "seed", messages: [] });
  expect(await news(rows)).toEqual({ cursor: "6", messages: [user("Is it fixed?"), assistant("Yes, it is.\n\nIt was the cache.")] });
  // Read in between, the rest follows.
  expect(await news(rows.slice(0, 5))).toEqual({ cursor: "5", messages: [user("Is it fixed?"), assistant("Yes, it is.")] });
  expect(await news(rows, { cursor: "5" })).toEqual({ cursor: "6", messages: [assistant("It was the cache.")] });
  // An earlier version took the remark for the answer and went on from there.
  expect(await news(rows.slice(0, 4), { cursor: "2" })).toEqual({ cursor: "2", messages: [] });
  expect(await news(rows, { cursor: "2" })).toEqual({ cursor: "6", messages: [assistant("Yes, it is.\n\nIt was the cache.")] });
});

it("takes the last thing Claude said for its answer once the session has been quiet, or without being told how it ended", async () => {
  const rows = (stop?: null): Row[] => [["1", "user", "Is it fixed?"], ["2", "assistant", says("Yes"), stop]];
  const answer = { cursor: "2", messages: [user("Is it fixed?"), assistant("Yes")] };
  expect(await news(rows(null))).toEqual({ cursor: "seed", messages: [] });
  expect(await news(rows(null), { age: 90 })).toEqual(answer);
  expect(await news(rows())).toEqual(answer);
});

it("keeps a question that was cut off together with the next one", async () => {
  expect(
    await news([
      ["1", "user", "Look at the cart"],
      ["2", "assistant", says("Let me check"), null],
      ["3", "assistant", calls, "tool_use"],
      ["4", "user", "Rather the shop"],
      ["5", "assistant", says("The shop is fine"), "end_turn"],
    ]),
  ).toEqual({ cursor: "5", messages: [user("Look at the cart"), user("Rather the shop"), assistant("The shop is fine")] });
});

it("shortens what is too long to share, says so, and goes on with what follows", async () => {
  const note = "\n\n(Shortened here. All of it is in the original chat.)";
  const rows = (text: string): Row[] => [
    ["1", "user", text],
    ["2", "assistant", says("Read it"), "end_turn"],
    ["3", "user", "And now?"],
    ["4", "assistant", says("Done"), "end_turn"],
  ];
  expect((await news(rows("a".repeat(100_000)))).messages[0]?.text).toBe("a".repeat(100_000));
  // Never cut in the middle of a sign, and counted after secrets have been replaced.
  const long = await news(rows("a" + "😀".repeat(60_000)));
  expect(long.cursor).toBe("4");
  expect(long.messages).toHaveLength(4);
  const [first] = long.messages;
  expect(first?.text.endsWith("😀" + note)).toBe(true);
  expect(first?.text.length).toBeGreaterThan(99_900);
  expect(first?.text.length).toBeLessThanOrEqual(100_000);
  expect((await news(rows("short"), { clean: (text) => text.replace("short", "b".repeat(100_001)) })).messages[0]?.text.length).toBeLessThanOrEqual(100_000);
  // Many long ones in a single turn take turns of their own to send, but are all there.
  const many = await news([...Array.from({ length: 8 }, (_, index): Row => ["q" + index, "user", index + "€".repeat(90_000)]), ["a", "assistant", says("All read"), "end_turn"]]);
  expect(many.cursor).toBe("a");
  expect(many.messages.map(({ text }) => text[0]).join("")).toBe("01234567A");
  expect(many.messages.reduce((total, { text }) => total + Buffer.byteLength(text), 0)).toBeLessThanOrEqual(500_000);
});

it("rejects an unrelated ID, unsafe directory, unsupported provider and a missing login", async () => {
  for (const data of [
    { ...read, sessionID: "../other" },
    { ...send, agent: "grok" },
    { ...send, key: "no API" },
    { ...read, threadID: "x" },
  ])
    expect(await perform(data, services)).toEqual({ error: "invalid" });
  program("codex", 'console.error("not logged in")');
  expect(await perform(send, services)).toEqual({ error: "signIn" });
  program("codex", codex);
  rmSync(folder(), { recursive: true, force: true });
  mkdirSync(join(folder(), ".."), { recursive: true });
  symlinkSync(tmpdir(), folder());
  expect(await perform(send, services)).toEqual({ error: "session" });
});

it("binds Claude Desktop to the exact Claude Code session, skipping tools, partial lines and other sessions", async () => {
  program(
    "claude",
    `
    const a=process.argv.slice(2);
    if(a.includes("status")) console.log(JSON.stringify({loggedIn:true,authMethod:"claude.ai",apiProvider:"firstParty"}))
    else if(a.includes("--desktop")){
       if(a.at(-1)!=="${sessionID}" || !a.includes("--resume"))process.exit(1)
    } else {
      if(!a.includes("--safe-mode")||a.includes("--no-session-persistence")||!a.includes("json")) process.exit(1);
      console.log(JSON.stringify({session_id:"${sessionID}",result:"Claude seed",is_error:false}))
    }`,
  );
  const linked = await perform({ ...send, agent: "claude" }, services);
  expect(linked).toEqual({ sessionID, text: "Claude seed" });
  const request = { ...read, agent: "claude" };
  expect(await perform({ ...request, action: "openClaude" }, services)).toEqual({});
  const directory = join(home, ".claude/projects", folder().replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(directory, { recursive: true });
  const path = join(directory, sessionID + ".jsonl");
  const say = (uuid: string, type: string, content: unknown) => ({
    uuid,
    sessionId: sessionID,
    type,
    message: { role: type, content },
  });
  const rows = [
    say("1", "user", "seed"),
    say("2", "assistant", [{ type: "text", text: "Claude seed" }]),
    { ...say("3", "user", "private"), sessionId: threadID },
    say("4", "user", "Hello"),
    say("5", "assistant", [{ type: "tool_use", text: "private" }]),
    say("6", "user", [{ type: "tool_result", content: "private" }]),
    say("7", "assistant", [
      { type: "thinking", thinking: "private" },
      { type: "text", text: "Hi " + secret },
    ]),
  ];
  writeFileSync(path, rows.map((r) => JSON.stringify(r)).join("\n") + "\n{");
  expect(await perform(request, services)).toEqual({
    cursor: "7",
    messages: [
      { role: "user", text: "Hello" },
      { role: "assistant", text: "Hi [REDACTED:api-key]" },
    ],
  });
  expect(await perform({ ...request, cursor: "7" }, services)).toEqual({ cursor: "7", messages: [] });
  rmSync(path);
  symlinkSync(join(home, ".local/bin/claude"), path);
  expect(await perform(request, services)).toEqual({ error: "session" });
});

it("opens the saved Claude session on a terminal and propagates launcher failures", async () => {
  mkdirSync(folder(), { recursive: true });
  const open = { action: "openClaude", agent: "claude", threadID, sessionID };
  program(
    "claude",
    `
    const args = process.argv.slice(2)
    if (!process.stdout.isTTY || args.join(" ") !== "--desktop --resume ${sessionID}") process.exit(1)
  `,
  );
  expect(await perform(open, services)).toEqual({});
  program("claude", "process.exit(1)");
  expect(await perform(open, services)).toEqual({ error: "session" });
});

it("imports only the typed desktop question and final answer, excluding Claude's system reminders", async () => {
  program("claude", "process.exit(1)");
  mkdirSync(folder(), { recursive: true });
  const directory = join(home, ".claude/projects", folder().replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(directory, { recursive: true });
  const block = (text: string) => ({ type: "text", text });
  const reminder = "<system-reminder>\n<tools>private</tools>\n</system-reminder>\n";
  const rows = [
    ["user", "handoff"],
    ["assistant", [block("first answer")]],
    ["user", [block(reminder), block("Add six")]],
    ["assistant", [{ type: "thinking", thinking: "private" }]],
    ["assistant", [block("42")]],
    ["user", reminder + "Keep the group cap"],
    ["assistant", [block("Seven groups")]],
  ].map(([type, content], index) =>
    JSON.stringify({
      uuid: String(index),
      sessionId: sessionID,
      type,
      message: { role: type, content },
    }),
  );
  writeFileSync(join(directory, sessionID + ".jsonl"), rows.join("\n") + "\n");
  const request = { ...read, agent: "claude" };
  expect(await perform(request, services)).toEqual({
    cursor: "6",
    messages: [
      { role: "user", text: "Add six" },
      { role: "assistant", text: "42" },
      { role: "user", text: "Keep the group cap" },
      { role: "assistant", text: "Seven groups" },
    ],
  });
  expect(await perform({ ...request, cursor: "6" }, services)).toEqual({ cursor: "6", messages: [] });
});

it("distinguishes an already open Claude session from a lost link", async () => {
  mkdirSync(folder(), { recursive: true });
  const open = { action: "openClaude", agent: "claude", threadID, sessionID };
  program(
    "claude",
    `console.log("Session ${sessionID} is open in another terminal. Run /desktop there instead.");process.exit(1)`,
  );
  expect(await perform(open, services)).toEqual({ error: "sessionInUse" });
  program("claude", `console.log("Session ${threadID} is open in another terminal.");process.exit(1)`);
  expect(await perform(open, services)).toEqual({ error: "session" });
});

it("connects detected clients once, keeps existing servers and never sends their settings back", async () => {
  const { readFileSync } = await import("node:fs");
  const folder = join(home, "Library/Application Support/Claude");
  mkdirSync(folder, { recursive: true });
  const file = join(folder, "claude_desktop_config.json");
  writeFileSync(file, JSON.stringify({ mcpServers: { other: { token: secret } } }));
  mkdirSync(join(home, ".cursor"));
  symlinkSync(file, join(home, ".cursor/mcp.json"));
  program("codex", 'if(process.argv[3]!=="get")process.exit(2);console.log("existing")');
  const register = () => perform({ action: "registerClients" }, services);
  const first = await register();
  expect(first.registrations?.["Claude Desktop"]).toBe("connected");
  expect(first.registrations?.["Cursor"]).toBe("review");
  expect(first.registrations?.["Codex"]).toBe("existing");
  expect(JSON.stringify(first)).not.toContain(secret);
  const content = readFileSync(file, "utf8");
  expect(content).toContain(secret);
  expect(content).toContain("Workspace");
  expect((await register()).registrations?.["Claude Desktop"]).toBe("existing");
  expect(readFileSync(file, "utf8")).toBe(content);
});

it("uses user scope for installed coding clients with no configuration", async () => {
  for (const name of ["codex", "claude"]) {
    program(
      name,
      `
      const args = process.argv.slice(2);
      if(args[1]==="get"){console.error("No MCP server named 'ctxfile' found");process.exit(1)}
      if(!args.includes("add")||!args.includes("ctxfile")||!args.includes("--")||
        !args.some(s=>s.endsWith("agent.mjs"))||("${name}"==="claude"&&!args.includes("user")))process.exit(2);`,
    );
  }
  const result = await perform({ action: "registerClients" }, services);
  expect(result.registrations).toEqual({ Codex: "connected", "Claude Code": "connected" });
});
