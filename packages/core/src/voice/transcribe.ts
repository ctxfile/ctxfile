import { execFile } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { ResolvedConfig } from "../config.js";
import { UserError } from "../user-error.js";

export type ExecFileLike = (
  file: string,
  args: string[]
) => Promise<{ stdout: string; stderr: string }>;

const defaultExecFile: ExecFileLike = async (file, args) => {
  const { stdout, stderr } = await promisify(execFile)(file, args, { maxBuffer: 16 * 1024 * 1024 });
  return { stdout: String(stdout), stderr: String(stderr) };
};

export const WHISPER_BINARIES = ["whisper-cli", "whisper-cpp", "whisper"];
const MAX_VOCAB_TERMS = 60;

export const WHISPER_MISSING_MESSAGE =
  "whisper.cpp not found. Install it (macOS: `brew install whisper-cpp`) and/or set voice.whisperPath " +
  "and voice.modelPath in .ctxfile.json.";

/** Builds the biasing prompt from repo vocabulary (file names, identifiers). */
export function buildVocabPrompt(vocab: string[]): string {
  const unique = [...new Set(vocab.filter((term) => term.length > 2))].slice(0, MAX_VOCAB_TERMS);
  return `Software project transcript. Vocabulary: ${unique.join(", ")}`;
}

export interface TranscribeDeps {
  execFileImpl?: ExecFileLike;
}

function isWithin(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * Canonicalizes audioPath (resolving symlinks and `..`) and requires it to sit
 * inside config.root or the configured voice.audioDir. Prevents an agent (or a
 * prompt-injected instruction) from reading arbitrary files off the machine.
 */
export function assertAudioPathAllowed(audioPath: string, config: ResolvedConfig): string {
  if (!existsSync(audioPath)) {
    throw new UserError(`audio file not found: ${audioPath}`);
  }
  const real = realpathSync(audioPath);
  const allowedRoots = [config.root, config.voice.audioDir].filter((r): r is string => r !== null);
  if (!allowedRoots.some((rootDir) => isWithin(real, realpathSync(rootDir)))) {
    throw new UserError(
      `audio file must be inside the project root${config.voice.audioDir ? " or the configured voice.audioDir" : ""}: ${audioPath}`
    );
  }
  return real;
}

export async function transcribeAudio(
  audioPath: string,
  config: ResolvedConfig,
  vocab: string[],
  deps: TranscribeDeps = {}
): Promise<string> {
  const resolvedAudioPath = assertAudioPathAllowed(audioPath, config);
  const execFileImpl = deps.execFileImpl ?? defaultExecFile;
  const candidates = config.voice.whisperPath ? [config.voice.whisperPath] : WHISPER_BINARIES;

  const args = (): string[] => {
    const result: string[] = [];
    if (config.voice.modelPath) result.push("-m", config.voice.modelPath);
    result.push("-f", resolvedAudioPath, "--no-timestamps", "--prompt", buildVocabPrompt(vocab));
    return result;
  };

  let lastError: unknown = null;
  for (const binary of candidates) {
    try {
      const { stdout } = await execFileImpl(binary, args());
      const text = stdout.trim();
      if (text) return text;
      lastError = new Error(`${binary} produced no output`);
    } catch (error) {
      lastError = error;
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") continue; // try next candidate
      throw error; // binary exists but failed: surface the real error
    }
  }
  const code = (lastError as NodeJS.ErrnoException | null)?.code;
  if (code === "ENOENT") {
    throw new UserError(WHISPER_MISSING_MESSAGE);
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}
