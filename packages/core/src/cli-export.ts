import { readFileSync } from "node:fs";
import path from "node:path";
import { loadConfig } from "./config.js";
import { buildExportEnvelope, personalContent, renderExportMarkdown, type ExportProfile } from "./export.js";
import { placeInProject, replaceFile } from "./project-files.js";
import { createRuntime } from "./runtime.js";
import type { IngestStore } from "./storage/ingest-store.js";
import { UserError } from "./user-error.js";

export interface ExportArgs {
  root?: string;
  configPath?: string;
  /** As the user gave it on the command line. */
  profile?: ExportProfile;
  stdout?: boolean;
}

export interface ExportDeps {
  homedir?: string;
  /** For the person at the terminal; stdout stays for the export itself. */
  say?: (text: string) => void;
  print?: (text: string) => void;
}

const warning = (profile: ExportProfile, personal: string[]): string =>
  [`WARNING: with profile "${profile}" this export holds your ${personal.join(", ")}.`, "Committing it shares them with everyone who can clone the repository. Keep it", "out of version control unless that is exactly what you intend."]
    .map((line) => `ctxfile: ${line}`)
    .join("\n");

/** The sessions of private threads, whoever saved them: a chat read from a tool's own files goes by the same id. */
function privateSessions(root: string, ingest: IngestStore | null): Set<string> {
  const threads = ingest?.listThreads(root).filter((thread) => thread.private) ?? [];
  return new Set(threads.flatMap(({ id }) => ingest!.threadSessions(root, id).map(({ sessionId }) => sessionId)));
}

export async function runExport(
  args: ExportArgs,
  { homedir, say = (text) => console.error(text), print = (text) => void process.stdout.write(text) }: ExportDeps = {}
): Promise<void> {
  const config = loadConfig({ root: args.root, configPath: args.configPath, homedir });
  const profile = args.profile ?? config.export.profile;
  const options = { profile, customSections: config.export.include };
  const personal = personalContent(options);
  if (args.profile === undefined && personal.length > 0) {
    // The settings come with the project, so its author would decide this for the user.
    throw new UserError(
      `This project's settings put your ${personal.join(", ")} into the export. If you want that, run: ctxfile export --profile ${profile}\n` +
        "Without them: ctxfile export --profile repo-safe"
    );
  }

  const { service, ingest } = createRuntime(config, { homedir });
  // Always rebuild: an export is an explicit act and must reflect the working
  // tree as it is now, not a cache from up to cacheMaxAgeMs ago.
  const ctx = await service.rebuild();
  const hidden = privateSessions(config.root, ingest);
  const envelope = buildExportEnvelope(ctx, { ...options, privateSessions: hidden });

  if (personal.length > 0) say(warning(profile, personal));
  const leftOut = envelope.sections.includes("sessions") ? (ctx.sessions ?? []).filter(({ sessionId }) => hidden.has(sessionId)).length : 0;
  if (leftOut > 0) say(`ctxfile: left out ${leftOut === 1 ? "1 session of a private thread" : `${leftOut} sessions of private threads`}, and a summary made from them.`);

  if (args.stdout) {
    print(`${JSON.stringify(envelope, null, 2)}\n`);
    return;
  }

  const [jsonPath, mdPath] = ["context.json", "context.md"].map((name) => placeInProject(config.root, `.ctxfile/${name}`)) as [string, string];
  replaceFile(jsonPath, `${JSON.stringify(envelope, null, 2)}\n`);
  replaceFile(mdPath, renderExportMarkdown(envelope));
  say(`ctxfile export (${profile}) wrote:\n  ${jsonPath}\n  ${mdPath}`);

  if (personal.length > 0 && !gitignoreCovers(config.root)) {
    say(`ctxfile: consider adding ".ctxfile/" to .gitignore before committing.`);
  }
}

/** True when .gitignore already mentions the .ctxfile directory. */
function gitignoreCovers(root: string): boolean {
  try {
    return readFileSync(path.join(root, ".gitignore"), "utf8")
      .split("\n")
      .some((line) => line.trim().replace(/\/$/, "") === ".ctxfile");
  } catch {
    return false;
  }
}
