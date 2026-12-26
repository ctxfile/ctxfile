import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { z } from "zod";

const ref = z
  .string()
  .max(200)
  .regex(/^[a-z0-9][a-z0-9._/-]*$/i);
export const branch = z.strictObject({
  repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  head: ref,
  base: ref,
  sha: z.string().regex(/^[a-f0-9]{40}$/),
  login: z.string().regex(/^[\w-]+$/),
});
export type Branch = z.infer<typeof branch>;
interface Command {
  command: "git" | "gh";
  args: string[];
  root: string;
  input?: string;
}
export type Runner = (command: Command) => Promise<string>;

export const execute: Runner = ({ command, args, root, input }) =>
  new Promise((resolve, reject) => {
    const gh = ["/opt/homebrew/bin/gh", "/usr/local/bin/gh"].find((path) => existsSync(path));
    const bin = command === "git" ? "/usr/bin/git" : gh;
    if (!bin) return reject(new Error("GitHub CLI unavailable"));
    const child = execFile(
      bin,
      args,
      {
        cwd: root,
        timeout: 30000,
        maxBuffer: 131072,
        env: {
          HOME: homedir(),
          PATH: "/usr/bin:/bin",
          GH_PROMPT_DISABLED: "1",
          GH_NO_UPDATE_NOTIFIER: "1",
          GIT_OPTIONAL_LOCKS: "0",
          GIT_NO_LAZY_FETCH: "1",
          GIT_ALLOW_PROTOCOL: "",
          GIT_TERMINAL_PROMPT: "0",
        },
      },
      (error, stdout) => (error ? reject(error) : resolve(args.includes("-z") ? stdout : stdout.trim())),
    );
    child.stdin?.on("error", reject);
    child.stdin?.end(input);
  });

export async function githubOrigin(root: string, run: Runner = execute) {
  const origin = await run({ command: "git", root, args: ["config", "--local", "--get", "remote.origin.url"] });
  const repo = /^(?:git@github\.com:|https:\/\/github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(origin)?.[1];
  return repo && !repo.split("/").some((part) => part.startsWith(".")) ? repo : undefined;
}

export async function reviewBranch(root: string, run: Runner = execute): Promise<Branch> {
  const git = (...args: string[]) => run({ command: "git", args, root });
  if ((await git("rev-parse", "--show-toplevel")) !== root) throw new Error("Choose repository root");
  const repo = await githubOrigin(root, run);
  if (!repo) throw new Error("Unsupported remote");
  const [head, baseRef, sha] = await Promise.all([
    git("symbolic-ref", "--short", "HEAD"),
    git("symbolic-ref", "--short", "refs/remotes/origin/HEAD"),
    git("rev-parse", "--verify", "HEAD"),
  ]);
  const base = baseRef.replace(/^origin\//, "");
  if (!baseRef.startsWith("origin/") || base === head || !ref.safeParse(head).success)
    throw new Error("Feature branch required");
  if ((await git("rev-parse", "--verify", "refs/remotes/origin/" + head)) !== sha)
    throw new Error("Publish the branch first");
  const login = await run({
    command: "gh",
    root,
    args: ["api", "--hostname", "github.com", "user", "--jq", ".login"],
  });
  return branch.parse({ repo, login, head, base, sha });
}

interface Submission {
  root: string;
  approved: Branch;
  title: string;
  body: string;
}
export async function draftPull(
  { root, approved, title, body }: Submission,
  run: Runner = execute,
): Promise<string> {
  const current = await reviewBranch(root, run);
  for (const field of branch.keyof().options) {
    if (approved[field] !== current[field]) throw new Error("Review required");
  }
  const { repo, head, base, sha } = current;
  const remote = await run({
    command: "gh",
    root,
    args: [
      "api",
      "--hostname",
      "github.com",
      "repos/" + repo + "/commits/" + encodeURIComponent(head),
      "--jq",
      ".sha",
    ],
  });
  if (remote !== sha) throw new Error("Remote changed");
  const created = await run({
    command: "gh",
    root,
    args: [
      "api",
      "--hostname",
      "github.com",
      "--method",
      "POST",
      "repos/" + repo + "/pulls",
      "--input",
      "-",
      "--jq",
      '"\\(.number) \\(.head.sha)"',
    ],
    input: JSON.stringify({ title, body, head, base, draft: true }),
  });
  // The number is the same whatever the repository is called by now, or however it is written.
  const [id = "", arrived] = created.split(" ");
  if (!/^\d+$/.test(id)) throw new Error("Unexpected answer");
  if (arrived !== sha) {
    // GitHub takes the branch as it is by then. A draft with something nobody reviewed doesn't stay open.
    const args = ["api", "--hostname", "github.com", "--method", "PATCH", "repos/" + repo + "/pulls/" + id, "-f", "state=closed", "--jq", ".state"];
    await run({ command: "gh", root, args });
    throw new Error("Remote changed");
  }
  return "https://github.com/" + repo + "/pull/" + id;
}
