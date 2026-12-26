import { afterEach, beforeEach, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IngestStore, memoryInputSchema, writeBehaviorState } from "ctxfile";
import { perform, type DesktopServices } from "../service.js";
import { draftPull, reviewBranch, type Runner } from "../github.js";

let home: string;
let root: string;
let services: DesktopServices;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "ctx-projects-")));
  root = join(home, "A");
  mkdirSync(root);
  services = {
    cacheDir: home,
    request: async () => {
      throw new Error("unexpected network");
    },
  };
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

it("indexes distinct local projects without loading transcript content or arbitrary folders", async () => {
  expect(await perform({ action: "projects" }, services)).toEqual({ projects: [] });
  for (const title of ["First", "Second"]) {
    await perform({ action: "share", root, title, text: "private contents" }, services);
  }
  const result = await perform({ action: "projects" }, services);
  expect(result.projects?.map((p) => p.root)).toEqual([root]);
  expect(result.projects?.[0]?.count).toBe(2);
  expect(JSON.stringify(result)).not.toContain("private contents");
  expect(JSON.stringify(result)).not.toContain("Second");
});

it("excludes global memory when following a project source", async () => {
  const store = new IngestStore(join(home, "ingest.db"));
  try {
    for (const scope of ["global", "project"]) {
      store.memory.import(
        root,
        memoryInputSchema.parse({
          ctxfile_memory_schema: "1",
          source: { harness: "custom:ctxfile-mac" },
          scope,
          complete: true,
          entries: [{ category: "fact", text: scope + " detail", origin: "stored" }],
        }),
      );
    }
    store.memory.approveAllPending(root);
  } finally {
    store.close();
  }
  const result = await perform({ action: "memory", root, projectOnly: true }, services);
  expect(result.text).toContain("project detail");
  expect(result.text).not.toContain("global detail");
});

// GitHub answers with the name the repository really has, whatever way it was cloned.
it.each(["example/tools", "Example/Tools"])("binds approval to the reviewed branch and creates a draft without any git writes (%s)", async (name) => {
  const commands: string[][] = [];
  let sha = "a".repeat(40);
  let arrived = sha;
  const run: Runner = async ({ command, args, input }) => {
    commands.push([command, ...args]);
    if (command === "git") {
      if (args.includes("--show-toplevel")) return root;
      if (args.includes("remote.origin.url")) return "git@github.com:example/tools.git";
      if (args.includes("refs/remotes/origin/HEAD")) return "origin/main";
      if (args.includes("symbolic-ref")) return "feature";
      if (args.includes("rev-parse")) return sha;
    }
    if (args.includes("repos/example/tools/commits/feature")) return sha;
    if (args.includes("user")) return "example-user";
    if (args.includes("repos/example/tools/pulls")) {
      expect(JSON.parse(input ?? "")).toEqual({
        draft: true,
        title: "Title",
        body: "Reviewed changes",
        head: "feature",
        base: "main",
      });
      const answer: Record<string, unknown> = { ".number": 2, ".html_url": `https://github.com/${name}/pull/2`, ".head.sha": arrived };
      const wanted = args[args.indexOf("--jq") + 1]?.match(/\.[a-z_.]+/g) ?? [];
      return wanted.map((field) => answer[field]).join(" ");
    }
    if (args.includes("repos/example/tools/pulls/2")) return "closed";
    throw new Error("unexpected call");
  };
  const approved = await reviewBranch(root, run);
  expect(approved.repo).toBe("example/tools");
  expect(approved.head).toBe("feature");
  const submission = { root, approved, title: "Title", body: "Reviewed changes" };
  expect(await draftPull(submission, run)).toBe("https://github.com/example/tools/pull/2");
  expect(commands.some((args) => args.includes("PATCH"))).toBe(false);
  // Someone pushed to the branch in the moment before GitHub made the draft.
  arrived = "c".repeat(40);
  await expect(draftPull(submission, run)).rejects.toThrow("Remote changed");
  expect(commands.at(-1)).toEqual(expect.arrayContaining(["PATCH", "repos/example/tools/pulls/2", "state=closed"]));
  sha = "b".repeat(40);
  await expect(draftPull(submission, run)).rejects.toThrow("Review required");
  expect(commands.filter((args) => args.includes("POST"))).toHaveLength(2);
  expect(commands.some((args) => args.includes("push"))).toBe(false);
});

it("fails closed on credential-bearing remotes, unpublished branches and untrusted folders", async () => {
  writeFileSync(join(root, "file"), "a");
  const runner =
    (remote: string): Runner =>
    async ({ args }) => {
      if (args.includes("--show-toplevel")) return root;
      if (args.includes("remote.origin.url")) return remote;
      if (args.includes("refs/remotes/origin/HEAD")) return "origin/main";
      if (args.includes("symbolic-ref")) return "feature";
      if (args.includes("rev-parse")) return args.includes("HEAD") ? "a".repeat(40) : "b".repeat(40);
      return "example-user";
    };
  for (const remote of [
    "https://token@github.com/example/tools.git",
    "https://github.com.evil.test/example/tools",
    "https://github.com/example/tools",
  ]) {
    await expect(reviewBranch(root, runner(remote))).rejects.toThrow();
  }
});

it("saves nothing by itself while ctxfile is paused, but still what the person shares", async () => {
  const share = { action: "share", root, title: "Plan", text: "Shared by hand" };
  const { thread } = await perform(share, services);
  const turn = { action: "append", root, id: thread?.id, title: "Plan", text: "Saved after a reply" };
  writeBehaviorState(home, { autoCapture: true, paused: true });
  expect(await perform(turn, services)).toEqual({ error: "paused" });
  expect((await perform({ ...share, text: "Again by hand" }, services)).thread?.id).toBe(thread?.id);
  const read = async () => (await perform({ action: "resume", root, id: thread?.id }, services)).text;
  expect(await read()).toContain("Again by hand");
  expect(await read()).not.toContain(turn.text);
  writeBehaviorState(home, { autoCapture: true, paused: false });
  expect((await perform(turn, services)).thread?.id).toBe(thread?.id);
  expect(await read()).toContain(turn.text);
});

it("keeps repeated decisions in their original threads and checks the exact target before automatic saves", async () => {
  const save = { action: "share", root, title: "One", text: "Keep it local" };
  const first = (await perform(save, services)).thread;
  const second = (await perform({ ...save, title: "Two" }, services)).thread;
  expect(first?.id).not.toBe(second?.id);
  const read = (id?: number) => perform({ action: "resume", root, id }, services);
  expect((await read(first?.id)).text).toContain(save.text);
  const update = { action: "append", root, id: first?.id, title: save.title, text: "Appended answer" };
  expect(await perform({ ...update, id: second?.id }, services)).toEqual({ error: "folder" });
  expect((await perform(update, services)).thread?.id).toBe(first?.id);
  expect((await read(first?.id)).text).toContain(update.text);
  expect((await read(second?.id)).text).not.toContain(update.text);
});
