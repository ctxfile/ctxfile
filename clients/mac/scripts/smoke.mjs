import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const contents = resolve(process.argv[2], "Contents");
const cwd = join(contents, "Resources");
const node = join(contents, "Helpers/node");
const cli = join(cwd, "node_modules/ctxfile/dist/cli.js");
const config = join(cwd, "defaults.json");
const home = realpathSync(mkdtempSync(join(tmpdir(), "ctxfile-smoke-")));
const root = join(home, "Test Project");
const env = { HOME: home, PATH: "/usr/bin:/bin" };
const version = JSON.parse(readFileSync(join(cwd, "node_modules/ctxfile/package.json"), "utf8")).version;

function run(input) {
  const result = JSON.parse(
    execFileSync(node, ["bridge.cjs"], {
      cwd,
      env,
      input: JSON.stringify(
        ["accounts", "subscription", "projects"].includes(input.action) ? input : { root, ...input },
      ),
      timeout: 10000,
      encoding: "utf8",
    }),
  );
  assert.equal(result.error, undefined, input.action);
  return result;
}

async function roundTrip() {
  const client = new Client({ name: "ctxfile-smoke", version: "1" });
  const transport = new StdioClientTransport({
    command: node,
    args: [cli, "--root", root, "--config", config],
    cwd,
    env,
  });
  try {
    await client.connect(transport);
    const tools = (await client.listTools()).tools.map((t) => t.name);
    for (const name of [
      "get_context",
      "save_session",
      "continue_thread",
      "list_threads",
      "ingest_memory",
      "ingest_context",
    ]) {
      assert.ok(tools.includes(name), name);
    }
    for (const name of ["list_tasks", "post_task", "update_task"]) assert.ok(tools.includes(name), name);
    // The core under test must bring what used to be sold separately, and its keychain module must load here.
    // Loading it asks the system for nothing; only using a key does.
    if (process.env.CTXFILE_CORE_DIR) {
      for (const name of ["remember", "recall", "forget", "consult", "distill_playbook", "list_playbooks",
        "get_playbook", "rm_playbook", "transcribe_voice"]) {
        assert.ok(tools.includes(name), name);
      }
      execFileSync(node, ["--input-type=module", "--eval", 'await import("@napi-rs/keyring")'], { cwd, env });
    }
    if (tools.includes("post_task")) {
      const proposed = await client.callTool({
        name: "post_task",
        arguments: {
          thread: "Desktop",
          title: "Review checkout",
          instructions: "Check the tax rules",
          assignee: "any",
        },
      });
      assert.ok(!proposed.isError, JSON.stringify(proposed.content));
      const tasks = run({ action: "threads" }).tasks;
      assert.equal(tasks[0].title, "Review checkout");
      assert.equal(tasks[0].state, "proposed");
      assert.match(run({ action: "task", taskID: tasks[0].id }).text, /Check the tax rules/);
      assert.equal(run({ action: "threads" }).tasks[0].state, "proposed");
    }
    const resumed = await client.callTool({ name: "continue_thread", arguments: { thread: "Desktop" } });
    assert.match(JSON.stringify(resumed.content), /Desktop marker/);
    const saved = await client.callTool({
      name: "save_session",
      arguments: { thread: "Client", summary: "Agent marker" },
    });
    assert.ok(!saved.isError, JSON.stringify(saved.content));
    const thread = run({ action: "threads" }).threads.find((t) => t.title === "Client");
    assert.match(run({ action: "resume", id: thread.id }).text, /Agent marker/);
    run({ action: "append", id: thread.id, title: "Client", text: "Return from Mac" });
    const updated = await client.callTool({ name: "continue_thread", arguments: { thread: "Client" } });
    assert.match(JSON.stringify(updated.content), /Return from Mac/);
    const threadID = "ef4b3591-9a44-499a-860a-1b82af7cb31c";
    const entries = [{ id: "02a815c7-6601-4011-aaf3-5fcd42c3c12b", speaker: "Gemini", text: "Seamless return" }];
    const request = { action: "exchange", threadID, entries };
    const shared = run(request);
    assert.equal(run(request).events.length, 1);
    const threadName = shared.thread.title;
    const continued = await client.callTool({ name: "continue_thread", arguments: { thread: threadName } });
    assert.match(JSON.stringify(continued.content), /Seamless return/);
    const reply = await client.callTool({
      name: "save_session",
      arguments: { thread: threadName, summary: "Claude returned" },
    });
    assert.ok(!reply.isError);
    const fresh = run({
      action: "exchange",
      discover: true,
      threadID: "75b1720e-bb58-45e4-8b5f-31331be9fbb3",
      entries: [],
    });
    assert.deepEqual(fresh.thread, shared.thread);
    assert.equal(fresh.events[1].text, "Claude returned");
    console.log("Automatic thread discovery, deduplication and exchange passed");
    console.log("MCP round trip passed with ctxfile", version, "and", tools.length, "tools");
  } finally {
    await client.close();
  }
}

async function customModel() {
  let received = "";
  const server = createServer((request, response) => {
    if (request.url !== "/v1/chat/completions") {
      response.writeHead(404).end();
      return;
    }
    request.on("data", (block) => {
      received += block;
    });
    request.on("end", () => {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ choices: [{ message: { content: "Local response" } }] }));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const child = spawn(node, ["bridge.cjs"], { cwd, env, timeout: 10000 });
    const exited = once(child, "exit");
    let output = "";
    child.stdout.on("data", (block) => {
      output += block;
    });
    const secret = "sk-" + "x".repeat(32);
    child.stdin.end(
      JSON.stringify({
        action: "ask",
        agent: "custom",
        key: "",
        model: "test",
        text: "Continue",
        context: "Previous answer " + secret,
        endpoint: "http://127.0.0.1:" + server.address().port + "/v1",
      }),
    );
    assert.equal((await exited)[0], 0);
    assert.equal(JSON.parse(output).text, "Local response");
    assert.ok(!received.includes(secret));
    assert.match(received, /Previous answer/);
    assert.match(received, /Continue/);
    console.log("Custom provider request and context redaction passed on loopback");
  } finally {
    server.close();
  }
}

function localAgents() {
  const bin = join(home, ".local/bin");
  mkdirSync(bin, { recursive: true });
  // Exercise the packaged bridge without contacting accounts, starting sign-in or consuming a plan.
  const programs = {
    codex:
      'if [ "$1" = login ]; then echo "Logged in using ChatGPT" >&2; elif [ "$1" = debug ]; then echo \'{"models":[{"slug":"gpt-test","display_name":"GPT Test","visibility":"list","priority":0}]}\'; else cat >/dev/null; echo \'{"type":"item.completed","item":{"type":"agent_message","text":"First decision"}}\'; echo \'{"type":"turn.completed"}\'; fi',
    claude: 'echo \'{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty"}\'',
    agy: 'case "$1" in login) echo "Signed in as test@example.invalid (Google OAuth).";; models) echo "gemini-test-medium";; *) case "$(cat)" in *"VERDICT: AGREE"*) say="Fine\\\\nVERDICT: AGREE";; *"Give your own view"*) say="My view";; *"First decision"*) say="Continued";; *) exit 2;; esac; printf "%s\\n" "{\\"event\\":\\"result\\",\\"result\\":{\\"status\\":\\"SUCCESS\\",\\"response\\":\\"$say\\"}}";; esac',
    grok: "exit 2",
    muse: "exit 2",
  };
  for (const [name, script] of Object.entries(programs)) {
    writeFileSync(join(bin, name), "#!/bin/sh\n" + script + "\n", { mode: 0o700 });
  }
  assert.equal(run({ action: "accounts" }).accounts.chatgpt, "ready");
  const turn = { action: "subscription", text: "Test turn", context: "", agent: "chatgpt" };
  const answer = run(turn);
  assert.equal(answer.model?.name, "GPT Test");
  assert.equal(run({ ...turn, agent: "gemini", context: answer.text }).text, "Continued");
  assert.ok(run({ action: "projects" }).projects.some((project) => project.root === root));
  const handoff = run({
    action: "coding",
    agent: "claude",
    threadID: "9cbc4790-9829-440b-bfc2-bc15cc51f43c",
    text: "Prepared digest",
  });
  assert.ok(handoff.thread.id > 0 && !handoff.text.includes("Prepared digest"));
  console.log("Isolated account switch, project discovery and coding handoff passed");
}

async function dashboard() {
  const child = spawn(node, ["dashboard.mjs", root], { cwd, env });
  const exited = once(child, "exit");
  const timer = setTimeout(() => child.kill(), 20000);
  try {
    const data = await Promise.race([once(child.stdout, "data"), exited]);
    assert.ok(Buffer.isBuffer(data[0]), "Dashboard failed to start");
    const url = new URL(data[0].toString().trim());
    assert.ok(url.host.startsWith("127.0.0.1:") && url.hash.startsWith("#token="));
    const response = await fetch(url.origin, { redirect: "error", signal: AbortSignal.timeout(5000) });
    assert.equal(response.status, 200);
    assert.match(await response.text(), /ctxfile/i);
    child.stdin.end();
    assert.equal((await exited)[0], 0);
    console.log("Dashboard started, served the local UI and stopped on disconnect");
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null) child.kill();
  }
}

/** The Mac app starts this exact process for voice mode. */
async function voiceStation() {
  const child = spawn(node, ["voice.cjs", "--stdio"], { cwd, env, stdio: ["pipe", "pipe", "inherit"] });
  const exited = once(child, "exit");
  const timer = setTimeout(() => child.kill(), 15000);
  const frames = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  // Several changes can come in one frame, and then no other follows. So the latest one counts too.
  let latest;
  const next = async (wanted) => {
    while (!latest || !wanted(latest)) {
      const { value, done } = await frames.next();
      assert.ok(!done, "Voice station ended before this was true: " + wanted);
      latest = JSON.parse(value);
    }
    return latest;
  };
  const send = (frame) => child.stdin.write(JSON.stringify(frame) + "\n");
  try {
    const { providers } = await next((frame) => frame.type === "providers");
    assert.ok(providers.some(({ id }) => id === "grok") && providers.some(({ id }) => id === "practice"));
    send({ type: "configure", provider: "practice" });
    send({ type: "prefer", kind: "coding", agent: "claude" });
    await next(({ type, state }) => type === "state" && state.preferences.coding === "claude");
    assert.deepEqual(JSON.parse(readFileSync(join(home, ".ctxfile/preferences.json"), "utf8")), { coding: "claude" });
    // The agents' own programs are the stand-ins from localAgents, so this also proves details reach the screen.
    await next(({ type, state }) => type === "state" && state.agents.some(({ details }) => details?.model?.name === "GPT Test"));
    send({ type: "start" });
    await next(({ type, state }) => type === "state" && state.phase === "listening");
    send({ type: "text", text: "What is everyone working on?" });
    await next(({ type, state }) => type === "state" && state.lines.some(({ who }) => who === "voice"));
    // ChatGPT's stand-in never says whether it agrees, so this runs every round.
    send({ type: "text", text: "ChatGPT, discuss a name with Gemini" });
    const { state } = await next(({ type, state }) => type === "state" && state.jobs[0]?.state === "done");
    const { status, turns } = state.jobs[0].discussion;
    assert.equal(status, "Still not settled after 2 rounds");
    assert.deepEqual(turns.map(({ round }) => round), [0, 0, 1, 1, 2, 2]);
    assert.ok(turns.some(({ agent, text, stand }) => agent === "gemini" && text === "Fine" && stand === "Agrees"));
    console.log("Two agents discussed a task over two rounds and the lead answered");
    child.stdin.end();
    assert.equal((await exited)[0], 0);
    console.log("Voice station started, answered a typed request and stopped on disconnect");
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null) child.kill();
  }
}

try {
  mkdirSync(root);
  writeFileSync(join(root, "index.ts"), "export const example = true");
  assert.match(run({ action: "snapshot" }).text, /index.ts/);
  assert.equal(run({ action: "memory" }).text, "");
  run({ action: "share", title: "Desktop", text: "Desktop marker" });
  await roundTrip();
  localAgents();
  await customModel();
  await dashboard();
  await voiceStation();
} finally {
  rmSync(home, { recursive: true, force: true });
}
