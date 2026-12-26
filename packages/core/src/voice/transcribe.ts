import { execFile } from "node:child_process";
import { accessSync, constants, existsSync, lstatSync, readlinkSync, realpathSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { ResolvedConfig } from "../config.js";
import { isWithin, realPath } from "../paths.js";
import { whisperProgram } from "../permissions.js";
import { UserError } from "../user-error.js";

export type ExecFileLike = (
  file: string,
  args: string[],
  options?: { cwd: string }
) => Promise<{ stdout: string; stderr: string }>;

const defaultExecFile: ExecFileLike = async (file, args, options) => {
  const { stdout, stderr } = await promisify(execFile)(file, args, { ...options, maxBuffer: 16 * 1024 * 1024 });
  return { stdout: String(stdout), stderr: String(stderr) };
};

// Not "whisper": that is another program, with other options.
const WHISPER_BINARIES = ["whisper-cli", "whisper-cpp"];
const MAX_VOCAB_TERMS = 60;

const NOT_INSTALLED = "Install whisper.cpp to turn voice notes into text on this computer (on a Mac: brew install whisper-cpp).";
export const NO_MODEL = "Set voice.modelPath in .ctxfile.json to a whisper.cpp model.";
const COMES_WITH_PROJECT = "ctxfile never runs a program that comes with a project. Install whisper.cpp on this computer instead.";

function isProgram(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

const MAX_LINKS = 40;

/**
 * Whether the way to this program leads through the project at any point, also
 * by a link to a file or folder: whoever wrote the project could swap it.
 * Goes step by step, because the place it ends at doesn't tell.
 */
function comesWith(program: string, root: string): boolean {
  const home = realPath(root);
  const steps = (file: string): string[] => file.slice(path.parse(file).root.length).split(/[\\/]/).filter((name) => name !== "" && name !== ".");
  let place = path.parse(program).root;
  const ahead = steps(program);
  for (let links = 0; ahead.length > 0; ) {
    const next = path.join(place, ahead.shift()!); // ".." goes up from where the links led
    if (isWithin(next, home)) return true;
    if (!lstatSync(next, { throwIfNoEntry: false })?.isSymbolicLink()) {
      place = next;
      continue;
    }
    if ((links += 1) > MAX_LINKS) return true;
    const target = readlinkSync(next);
    if (path.isAbsolute(target)) place = path.parse(target).root;
    ahead.unshift(...steps(target));
  }
  return false;
}

/** The whisper.cpp program to run, by its full path, or what the user can do about it. */
export function findWhisper(config: ResolvedConfig, env: NodeJS.ProcessEnv = process.env): { file: string } | { problem: string } {
  const asked = whisperProgram(config);
  if (asked !== null && path.isAbsolute(asked)) {
    if (!isProgram(asked)) return { problem: "The program in voice.whisperPath isn't there." };
    return comesWith(asked, config.root) ? { problem: COMES_WITH_PROJECT } : { file: asked };
  }
  const suffixes = process.platform === "win32" ? [".exe", ""] : [""];
  const folders = (env.PATH ?? env.Path ?? "").split(path.delimiter).filter((dir) => dir !== "");
  const found = (asked === null ? WHISPER_BINARIES : [asked])
    .flatMap((name) => folders.flatMap((dir) => suffixes.map((suffix) => path.resolve(dir, name + suffix))))
    .filter(isProgram);
  const file = found.find((program) => !comesWith(program, config.root));
  if (file !== undefined) return { file };
  return { problem: found.length > 0 ? COMES_WITH_PROJECT : NOT_INSTALLED };
}

/** Builds the biasing prompt from repo vocabulary (file names, identifiers). */
export function buildVocabPrompt(vocab: string[]): string {
  const unique = [...new Set(vocab.filter((term) => term.length > 2))].slice(0, MAX_VOCAB_TERMS);
  return `Software project transcript. Vocabulary: ${unique.join(", ")}`;
}

export interface TranscribeDeps {
  execFileImpl?: ExecFileLike;
  env?: NodeJS.ProcessEnv;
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
  // Looked up right before it runs, so what is checked is what runs.
  const program = findWhisper(config, deps.env);
  if ("problem" in program) throw new UserError(program.problem);
  if (config.voice.modelPath === null) throw new UserError(NO_MODEL);
  const args = ["-m", config.voice.modelPath, "-f", resolvedAudioPath, "--no-timestamps", "--prompt", buildVocabPrompt(vocab)];
  // Not where ctxfile was started, which can be the project: whisper.cpp also looks for plugins in the folder it starts in.
  const { stdout } = await (deps.execFileImpl ?? defaultExecFile)(program.file, args, { cwd: path.dirname(program.file) });
  const text = stdout.trim();
  if (text === "") throw new Error(`${program.file} produced no output`);
  return text;
}
