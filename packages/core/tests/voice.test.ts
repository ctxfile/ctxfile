import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../src/index.js";
import { afterAll, describe, expect, it } from "vitest";
import {
  assertAudioPathAllowed,
  buildVocabPrompt,
  transcribeAudio,
  WHISPER_MISSING_MESSAGE,
  type ExecFileLike,
} from "../src/voice/transcribe.js";

const dir = mkdtempSync(path.join(os.tmpdir(), "cb-voice-"));
const audioPath = path.join(dir, "note.wav");
writeFileSync(audioPath, "fake audio");
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function configWith(voice: { whisperPath?: string; modelPath?: string; audioDir?: string } = {}) {
  writeFileSync(path.join(dir, ".ctxfile.json"), JSON.stringify({ voice }));
  return loadConfig({ root: dir, env: {} });
}

const enoent = (): never => {
  const error = new Error("not found") as NodeJS.ErrnoException;
  error.code = "ENOENT";
  throw error;
};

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
    const execFileImpl: ExecFileLike = async (file, args) => {
      calls.push({ file, args });
      return { stdout: " transcribed text \n", stderr: "" };
    };
    const config = configWith({ whisperPath: "/opt/whisper-cli", modelPath: "/models/ggml-large-v3.bin" });
    const text = await transcribeAudio(audioPath, config, ["fileConnector", "buildContext"], { execFileImpl });

    expect(text).toBe("transcribed text");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.file).toBe("/opt/whisper-cli");
    const args = calls[0]!.args;
    expect(args[args.indexOf("-m") + 1]).toBe("/models/ggml-large-v3.bin");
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

  it("falls through candidate binaries on ENOENT and reports install guidance", async () => {
    const tried: string[] = [];
    const execFileImpl: ExecFileLike = async (file) => {
      tried.push(file);
      return enoent();
    };
    await expect(transcribeAudio(audioPath, configWith(), [], { execFileImpl })).rejects.toThrow(
      WHISPER_MISSING_MESSAGE
    );
    expect(tried.length).toBeGreaterThan(1);
  });

  it("surfaces real binary failures instead of install guidance", async () => {
    const execFileImpl: ExecFileLike = async () => {
      throw new Error("model file corrupt");
    };
    await expect(
      transcribeAudio(audioPath, configWith({ whisperPath: "/opt/whisper-cli" }), [], { execFileImpl })
    ).rejects.toThrow("model file corrupt");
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
