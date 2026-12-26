import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { finishedJob, serveLocal, type LocalFrame } from "../voice/local.js";
import { follow } from "../voice/workspace.js";
import { screen, stationKit } from "./support/station.js";

const home = realpathSync(mkdtempSync(join(tmpdir(), "ctxfile-workspace-")));
const [shop, tideline] = [join(home, "shop"), join(home, "tideline")];
for (const folder of [shop, tideline]) mkdirSync(folder);
process.on("exit", () => rmSync(home, { recursive: true, force: true }));

let kit: ReturnType<typeof stationKit>;
let frames: LocalFrame[];
let log: ReturnType<typeof vi.spyOn>;
let send: (value: object) => Promise<void>;
const phones = vi.fn<(on: boolean, port?: number) => void>();

/** Everything the app allows, for a chat about the shop. */
const everything = {
  type: "configure",
  provider: "scripted",
  key: "key",
  edits: true,
  control: true,
  memory: true,
  phone: true,
  attentive: true,
  hears: true,
  root: shop,
  folders: [shop, tideline],
  reference: "What the shop chat said",
  thread: "shop-chat",
};

beforeEach(() => {
  kit = stationKit();
  frames = [];
  log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  phones.mockClear();
  const input = new PassThrough();
  const output = new PassThrough();
  output.on("data", (data: Buffer) => {
    for (const line of data.toString().split("\n").filter(Boolean)) frames.push(JSON.parse(line) as LocalFrame);
  });
  serveLocal({ station: kit.station, input, output, configure: follow(kit.station, phones), renew: () => undefined });
  send = async (value) => {
    input.write(JSON.stringify(value) + "\n");
    await new Promise((resolve) => setImmediate(resolve));
  };
});
afterEach(() => {
  kit.station.close();
  log.mockRestore();
});

describe("settings from the app", () => {
  const nothing = { edits: false, control: false, memory: false, phone: false, attentive: false, hears: false };

  it.each([
    ["a model name that is too long", { model: "m".repeat(129) }, "That voice model’s name can’t be used, so the usual one is. Change it in voice settings."],
    ["a voice name that is too long", { voice: "v".repeat(129) }, "That voice’s name can’t be used, so the usual one is. Change it in voice settings."],
    ["too many projects", { folders: [shop, ...Array.from({ length: 200 }, (_, index) => "/work/" + index)] }, "Voice can work in 200 projects at most, so the rest are left out."],
    ["a very long chat", { reference: "x".repeat(100_001) }, undefined],
    ["a setting this station doesn't know", { surprise: true }, undefined],
  ])("takes away what the user turned off, even along with %s", async (_what, refused, notice) => {
    await send(everything);
    kit.station.attach(screen("phone"));
    expect(phones).toHaveBeenLastCalledWith(true, undefined);
    expect(kit.harness.settings).toMatchObject({ edits: true, control: true, memory: true });
    expect(kit.station.view().notice).toBeUndefined();

    await send({ ...everything, ...nothing, ...refused });
    expect(kit.harness.settings).toMatchObject({ edits: false, control: false, memory: false, root: shop });
    expect(phones).toHaveBeenLastCalledWith(false, undefined);
    expect(kit.station.view().notice).toBe(notice);
    expect(kit.station.view().provider).toMatchObject({ id: "scripted", model: "scripted-1", voice: "nova", ready: true });

    // It is only said for as long as it is so.
    await send({ ...everything, ...nothing });
    expect(kit.station.view().notice).toBeUndefined();
  });

  it("keeps what is known to be good, and the end of a very long chat", async () => {
    const folders = [shop, 7, "not a path", ...Array.from({ length: 300 }, (_, index) => "/work/" + index)];
    await send({ ...everything, folders, models: { claude: "opus", grok: "g".repeat(200), nobody: "x" }, reference: "x".repeat(100_000) + "the end" });
    expect(kit.harness.settings.folders).toHaveLength(200);
    expect(kit.harness.settings.folders.slice(0, 2)).toEqual([shop, "/work/0"]);
    expect(kit.harness.settings.models).toEqual({ claude: "opus" });
    expect(kit.harness.context.reference).toHaveLength(100_000);
    expect(kit.harness.context.reference).toMatch(/the end$/);
  });

  it("takes whatever it can't read as the answer that allows less", async () => {
    await send(everything);
    const unreadable = { edits: "yes", control: 1, memory: null, phone: "on", attentive: {}, hears: [], private: "no" };
    await send({ ...everything, ...unreadable });
    expect(kit.harness.settings).toMatchObject({ edits: false, control: false, memory: false });
    expect(phones).toHaveBeenLastCalledWith(false, undefined);
    expect(kit.harness.context.place).toEqual({ thread: "shop-chat", private: true });
    expect(kit.station.view().notice).toBe("Some voice settings couldn’t be read, so they are off.");
  });

  it("never sends the key of one service to another when an address can't be used", async () => {
    await send({ ...everything, endpoint: "wss://voice.example.com/" + "x".repeat(300) });
    await send({ type: "start" });
    expect(kit.voice.opened).toHaveLength(0);
    expect(kit.station.view()).toMatchObject({ phase: "idle", provider: { ready: false } });
    await send({ ...everything, provider: 12 });
    expect(kit.station.view().provider).toMatchObject({ id: "practice" });
  });

  it("gives a conversation that starts afresh the new project and permissions, not the ones before", async () => {
    await send({ ...everything, edits: false });
    await send({ type: "start" });
    kit.voice.events.ready();
    await send({ ...everything, edits: true, root: tideline, thread: "secret", private: true });
    expect(kit.voice.opened).toHaveLength(2);
    expect(kit.voice.opened[1]?.options.instructions).toContain("tideline");
    expect(kit.voice.opened[1]?.options.instructions).not.toContain("shop");
  });
});

describe("a project chosen by voice", () => {
  const choose = (project: string) => {
    vi.spyOn(kit.harness, "projects").mockResolvedValue([{ root: shop, name: "shop" }, { root: tideline, name: "tideline" }]);
    return kit.harness.call("choose_project", JSON.stringify({ name: project }));
  };
  const review = async () => {
    await kit.harness.call("ask_agents", '{"agents":["claude"],"task":"Review it","access":"read"}');
    const run = kit.runs.at(-1);
    run?.finish({ text: "Tideline has a leak" });
    await vi.waitFor(() => expect(kit.harness.jobs.working).toHaveLength(0));
    const job = kit.harness.jobs.all.at(-1);
    if (!run || !job) throw new Error("Nothing ran");
    return { run: run.run, job: finishedJob(job) };
  };

  it("takes nothing from the chat about another project, and puts nothing into it", async () => {
    await send(everything);
    expect((await review()).job.thread).toBe("shop-chat");
    await choose("tideline");
    const first = await review();
    expect(first.run.root).toBe(tideline);
    expect(first.run.context).not.toContain("What the shop chat said");
    expect(first.job.thread).toBeUndefined();

    // The app sends its chat again whenever something is written there.
    await send({ ...everything, reference: "What the shop chat said later" });
    const second = await review();
    expect(second.run.context).not.toContain("What the shop chat said later");
    expect(second.job.thread).toBeUndefined();
    // It is still there to be seen and stopped.
    expect(kit.station.view().jobs).toHaveLength(3);
  });

  it("belongs to the open chat again once both are about the same project", async () => {
    await send(everything);
    await choose("tideline");
    await choose("shop");
    const back = await review();
    expect(back.run.context).toContain("What the shop chat said");
    expect(back.job.thread).toBe("shop-chat");
    await choose("tideline");
    await send({ ...everything, root: tideline, thread: "tide-chat", reference: "What the tide chat said" });
    const moved = await review();
    expect(moved.run.context).toContain("What the tide chat said");
    expect(moved.job.thread).toBe("tide-chat");
  });

  it("tells the engine which project the open chat is about", async () => {
    await send(everything);
    expect(kit.harness.context.root).toBe(shop);
    await send({ ...everything, thread: "tideline-chat", root: tideline });
    expect(kit.harness.context.root).toBe(tideline);
    await send({ ...everything, thread: "loose-chat", root: undefined });
    expect(kit.harness.context.root).toBeUndefined();
  });

  it("knows a project by its folder, not by how the path is written", async () => {
    const link = join(home, "link-" + Math.random().toString(36).slice(2));
    symlinkSync(shop, link);
    await send({ ...everything, root: link });
    expect((await review()).job.thread).toBe("shop-chat");
    await choose("shop");
    expect((await review()).job.thread).toBe("shop-chat");
  });

  it("never leaves a private chat by itself", async () => {
    await send({ ...everything, private: true });
    await choose("tideline");
    expect((await review()).job.thread).toBe("shop-chat");
    expect(kit.harness.context.place).toEqual({ thread: "shop-chat", private: true });
    await send({ ...everything, thread: "other" });
    expect(kit.station.view().jobs).toEqual([]);
  });
});
