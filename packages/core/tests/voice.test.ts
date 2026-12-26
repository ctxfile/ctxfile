import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../src/index.js";
import { UserError } from "../src/user-error.js";
import { afterAll, describe, expect, it } from "vitest";
import {
  assertAudioPathAllowed,
  buildVocabPrompt,
  findWhisper,
  transcribeAudio,
  type ExecFileLike,
} from "../src/voice/transcribe.js";

const dir = mkdtempSync(path.join(os.tmpdir(), "cb-voice-"));
const audioPath = path.join(dir, "note.wav");
writeFileSync(audioPath, "fake audio");
/** Programs installed on this computer, outside the project. */
const installed = mkdtempSync(path.join(os.tmpdir(), "cb-voice-bin-"));
function program(file: string): string {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, "#!/bin/sh\n");
  chmodSync(file, 0o755);
  return file;
}
const whisper = program(path.join(installed, "whisper-cli"));
afterAll(() => {
  for (const temp of [dir, installed]) rmSync(temp, { recursive: true, force: true });
});

function configWith(voice: { whisperPath?: string; modelPath?: string; audioDir?: string } = {}) {
  writeFileSync(path.join(dir, ".ctxfile.json"), JSON.stringify({ voice }));
  return loadConfig({ root: dir, env: {} });
}

describe("buildVocabPrompt", () => {
  it("dedupes, filters short terms, and caps the list", () => {
    const prompt = buildVocabPrompt(["getContext", "getContext", "ab", ...Array.from({ length: 100 }, (_, i) => `identifier${i}`)]);
    expect(prompt).toContain("getContext");
    expect(prompt).not.toContain(" ab,");
    expect(prompt.split(",").length).toBeLessThanOrEqual(61);
  });
});

describe("transcribeAudio", () => {
  it("invokes whisper with model, file, and vocab prompt", async () => {
    const calls: { file: string; args: string[] }[] = [];
    const execFileImpl: ExecFileLike = async (file, args, options) => {
      calls.push({ file, args });
      // whisper.cpp looks for its default model and for plugins in the folder it starts in.
      expect(options?.cwd).toBe(installed);
      return { stdout: " transcribed text \n", stderr: "" };
    };
    const model = path.join(installed, "ggml-large-v3.bin");
    const config = configWith({ whisperPath: whisper, modelPath: model });
    const text = await transcribeAudio(audioPath, config, ["fileConnector", "buildContext"], { execFileImpl });

    expect(text).toBe("transcribed text");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.file).toBe(whisper);
    const args = calls[0]!.args;
    expect(args[args.indexOf("-m") + 1]).toBe(model);
    // -f is the canonicalized (realpath) audio path.
    expect(args[args.indexOf("-f") + 1]).toBe(realpathSync(audioPath));
    expect(args[args.indexOf("--prompt") + 1]).toContain("fileConnector");
  });

  it("rejects an audio path outside the project root (and audioDir)", () => {
    const outsideDir = mkdtempSync(path.join(os.tmpdir(), "cb-voice-outside-"));
    const outside = path.join(outsideDir, "evil.wav");
    writeFileSync(outside, "x");
    expect(() => assertAudioPathAllowed(outside, configWith())).toThrow(/must be inside the project root/);
    // ...but an explicitly configured audioDir is allowed.
    const allowed = assertAudioPathAllowed(outside, configWith({ audioDir: outsideDir }));
    expect(allowed).toBe(realpathSync(outside));
    rmSync(outsideDir, { recursive: true, force: true });
  });

  it("rejects a symlink that escapes the root", () => {
    const secretDir = mkdtempSync(path.join(os.tmpdir(), "cb-voice-secret-"));
    const secret = path.join(secretDir, "secret.wav");
    writeFileSync(secret, "top secret");
    const linkInRoot = path.join(dir, "innocent.wav");
    try {
      symlinkSync(secret, linkInRoot);
      expect(() => assertAudioPathAllowed(linkInRoot, configWith())).toThrow(/must be inside the project root/);
    } finally {
      rmSync(linkInRoot, { force: true });
      rmSync(secretDir, { recursive: true, force: true });
    }
  });

  it("doesn't take another program called whisper for whisper.cpp", () => {
    const python = mkdtempSync(path.join(os.tmpdir(), "cb-voice-python-"));
    program(path.join(python, "whisper"));
    expect(findWhisper(configWith(), { PATH: python })).toMatchObject({ problem: expect.stringContaining("Install whisper.cpp") as unknown });
    rmSync(python, { recursive: true, force: true });
  });

  it("says how to install whisper.cpp when it isn't there, and starts nothing", async () => {
    const execFileImpl: ExecFileLike = () => Promise.reject(new Error("should not start"));
    await expect(transcribeAudio(audioPath, configWith(), [], { execFileImpl, env: { PATH: "" } })).rejects.toThrow("Install whisper.cpp");
    const gone = configWith({ whisperPath: path.join(installed, "gone") });
    await expect(transcribeAudio(audioPath, gone, [], { execFileImpl })).rejects.toThrow("voice.whisperPath isn't there");
  });

  it("surfaces real binary failures instead of install guidance", async () => {
    const execFileImpl: ExecFileLike = async () => {
      throw new Error("model file corrupt");
    };
    await expect(
      transcribeAudio(audioPath, configWith({ whisperPath: whisper, modelPath: path.join(installed, "model.bin") }), [], { execFileImpl })
    ).rejects.toThrow("model file corrupt");
  });

  it("starts nothing without a model of the user's: whisper.cpp would take one from the folder it starts in", async () => {
    const execFileImpl: ExecFileLike = () => Promise.reject(new Error("should not start"));
    const refused = await transcribeAudio(audioPath, configWith({ whisperPath: whisper }), [], { execFileImpl }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(UserError);
    expect((refused as Error).message).toContain("voice.modelPath");
  });

  it("rejects a missing audio file before spawning anything", async () => {
    const execFileImpl: ExecFileLike = async () => {
      throw new Error("should not spawn");
    };
    await expect(
      transcribeAudio(path.join(dir, "missing.wav"), configWith(), [], { execFileImpl })
    ).rejects.toThrow(/audio file not found/);
  });
});

describe.skipIf(process.platform === "win32")("findWhisper", () => {
  const COMES_WITH = { problem: expect.stringContaining("never runs a program that comes with a project") as unknown };

  it("finds the program by its path or by its name", () => {
    expect(findWhisper(configWith({ whisperPath: whisper }), {})).toEqual({ file: whisper });
    expect(findWhisper(configWith(), { PATH: ["/nowhere", installed].join(path.delimiter) })).toEqual({ file: whisper });
    const renamed = program(path.join(installed, "my-whisper"));
    expect(findWhisper(configWith({ whisperPath: "my-whisper" }), { PATH: installed })).toEqual({ file: renamed });
  });

  it("never takes a program that comes with the project, however it is reached", () => {
    program(path.join(dir, "tools", "whisper-cli"));
    const bin = path.join(dir, "tools");
    for (const whisperPath of ["./tools/whisper-cli", path.join(bin, "whisper-cli"), `${dir}/x/../tools/whisper-cli`]) {
      expect(findWhisper(configWith({ whisperPath }), {})).toEqual(COMES_WITH);
    }
    // npx and package scripts put the project's own programs first on the path.
    expect(findWhisper(configWith(), { PATH: bin })).toEqual(COMES_WITH);
    expect(findWhisper(configWith(), { PATH: [bin, installed].join(path.delimiter) })).toEqual({ file: whisper });
  });

  it.skipIf(!existsSync(installed.toUpperCase()))("isn't fooled by a different case where the file system ignores it", () => {
    program(path.join(dir, "tools", "whisper-cli"));
    const loud = path.join(path.dirname(dir), path.basename(dir).toUpperCase(), "tools", "whisper-cli");
    expect(findWhisper(configWith({ whisperPath: loud }), {})).toEqual(COMES_WITH);
  });

  it("takes no link between the project and the rest, in either direction", () => {
    program(path.join(dir, "tools", "whisper-cli"));
    const outward = path.join(dir, "outward");
    const inward = path.join(installed, "inward");
    symlinkSync(whisper, outward);
    symlinkSync(path.join(dir, "tools", "whisper-cli"), inward);
    expect(findWhisper(configWith({ whisperPath: outward }), {})).toEqual(COMES_WITH);
    expect(findWhisper(configWith({ whisperPath: inward }), {})).toEqual(COMES_WITH);
  });

  it("takes no program behind a folder link the project holds, wherever that leads", () => {
    const chain = mkdtempSync(path.join(os.tmpdir(), "cb-voice-chain-"));
    try {
      symlinkSync(installed, path.join(dir, "bin"));
      // From outside into the project and out again.
      symlinkSync(path.join(dir, "bin"), path.join(chain, "through"));
      symlinkSync(path.join(chain, "through", "whisper-cli"), path.join(chain, "whisper-cli"));
      for (const whisperPath of ["./bin/whisper-cli", path.join(chain, "through", "whisper-cli"), path.join(chain, "whisper-cli")]) {
        expect(findWhisper(configWith({ whisperPath }), {})).toEqual(COMES_WITH);
      }
      for (const folder of [path.join(dir, "bin"), path.join(chain, "through"), chain]) {
        expect(findWhisper(configWith(), { PATH: folder })).toEqual(COMES_WITH);
      }
      // A link that has nothing to do with the project is fine, as Homebrew uses them.
      symlinkSync(path.relative(realpathSync(chain), realpathSync(installed)), path.join(chain, "brew"));
      expect(findWhisper(configWith({ whisperPath: path.join(chain, "brew", "whisper-cli") }), {})).toEqual({ file: path.join(chain, "brew", "whisper-cli") });
      const loop = path.join(chain, "loop");
      symlinkSync(loop, loop);
      expect(findWhisper(configWith({ whisperPath: loop }), {})).toHaveProperty("problem");
    } finally {
      rmSync(path.join(dir, "bin"), { force: true });
      rmSync(chain, { recursive: true, force: true });
    }
  });
});
