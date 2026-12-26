import { homedir } from "node:os";
import { dirname } from "node:path";
import { z } from "zod";
import { linkedFolders, places, real, secretFiles, secretFilesAround, secretFolders, signIns } from "../protection.js";
import { chat, CONTROL_WAIT, modelArgs, type ProviderAdapter } from "./contract.js";

const event = z.object({
  type: z.string(),
  message: z.string().optional(),
  error: z.object({ message: z.string() }).optional(),
  item: z
    .object({
      type: z.string(),
      text: z.string().optional(),
      message: z.string().optional(),
    })
    .optional(),
});

const catalog = z.object({
  models: z.array(z.object({ slug: z.string(), display_name: z.string(), visibility: z.string(), priority: z.number() })),
});

function read(line: string) {
  try {
    return event.safeParse(JSON.parse(line)).data;
  } catch {
    return;
  }
}

/** A folder at the start of a pattern. "?" stands for any one character, so odd names are still met. */
const literally = (folder: string) => folder.replace(/[*?[\]{}\\!]/g, "?");

/** Codex sets its own limits on macOS and Linux. This adds the protected files to its usual ones. */
function limits(root: string, edit: boolean) {
  const denied = (names: string[]) => names.map((name) => JSON.stringify(name) + '="deny"');
  const inside = denied(secretFiles.map((name) => "**/" + name));
  // It may read outside the project, so this has to hold for other projects too. Linux would search
  // all of these folders before every turn.
  const around = process.platform === "darwin" ? [...new Set([real(homedir()), real(dirname(root))])].filter((folder) => folder !== "/") : [];
  const beside = denied(around.flatMap((folder) => secretFilesAround(root).map((name) => literally(folder) + "/**/" + name)));
  const files = ['":root"="read"', ...beside, '":workspace_roots"={' + inside.join(",") + "}", ...denied([...[...secretFolders, ...Object.values(signIns)].map((path) => "~/" + path), ...linkedFolders(), ...places(root)])];
  return [
    'default_permissions="ctxfile"',
    'permissions.ctxfile.extends=":' + (edit ? "workspace" : "read-only") + '"',
    "permissions.ctxfile.filesystem={" + files.join(",") + "}",
  ].flatMap((setting) => ["-c", setting]);
}

/** No shell, no files to change, and nothing the person set up for themselves. */
const toolless = [
  "exec",
  "--ignore-user-config",
  "--skip-git-repo-check",
  "--sandbox",
  "read-only",
  ...["shell_tool", "hooks", "plugins", "apps", "multi_agent"].flatMap((feature) => ["--disable", feature]),
  "-c",
  'web_search="disabled"',
  "-c",
  'forced_login_method="chatgpt"',
];

export const codex: ProviderAdapter = {
  executable: "codex",
  announces: true,
  extraBins: [
    "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS",
    "/Applications/Codex.app/Contents/Resources",
  ],
  login: ["login"],
  coding: (server, prompt) => [
    "--sandbox",
    "workspace-write",
    "--ask-for-approval",
    "on-request",
    "-c",
    "mcp_servers.ctxfile.command=" + JSON.stringify(server.command),
    "-c",
    "mcp_servers.ctxfile.args=" + JSON.stringify(server.args),
    "--",
    prompt,
  ],
  status: {
    args: ["login", "status"],
    signedIn: (output) => /^\s*logged in using chatgpt\b/im.test(output.stderr + "\n" + output.stdout),
  },
  models: {
    args: ["debug", "models"],
    // Codex itself defaults to the first model by priority that its picker shows.
    read(output) {
      const shown = catalog.parse(JSON.parse(output)).models.filter((item) => item.visibility === "list");
      const all = shown.sort((a, b) => a.priority - b.priority).map((item) => ({ id: item.slug, name: item.display_name }));
      return { usual: all[0], all };
    },
  },
  // Codex only mentions a model when the service switched to another one.
  model(line) {
    const item = read(line)?.item;
    return item?.type === "error" ? /^model rerouted: \S+ -> (\S+)/.exec(item.message ?? "")?.[1] : undefined;
  },
  invoke: ({ prompt, model, persistent }) => ({
    input: prompt,
    args: [...toolless, ...(persistent ? [] : ["--ephemeral"]), ...modelArgs(model), "--json", "-"],
  }),
  control: ({ prompt, model, url, tokenName }) => ({
    input: prompt,
    args: [
      ...toolless,
      "--ephemeral",
      ...[
        "url=" + JSON.stringify(url),
        "bearer_token_env_var=" + JSON.stringify(tokenName),
        "required=true",
        'default_tools_approval_mode="approve"',
        "tool_timeout_sec=" + CONTROL_WAIT / 1000,
      ].flatMap((setting) => ["-c", "mcp_servers.computer." + setting]),
      ...modelArgs(model),
      "--json",
      "-",
    ],
  }),
  work: ({ prompt, model, root, edit }) => ({
    input: prompt,
    args: [
      "exec",
      "--ignore-user-config",
      "--skip-git-repo-check",
      "--ephemeral",
      ...limits(root, edit),
      "--cd",
      root,
      ...["hooks", "plugins", "apps", "multi_agent"].flatMap((feature) => ["--disable", feature]),
      "-c",
      'web_search="disabled"',
      "-c",
      'forced_login_method="chatgpt"',
      ...modelArgs(model),
      "--json",
      "-",
    ],
  }),
  step(line) {
    const row = read(line);
    if (row?.type !== "item.started" && row?.type !== "item.completed") return;
    const kind = row.item?.type;
    if (kind === "command_execution") return "Running a command";
    if (kind === "file_change") return "Editing files";
    return kind === "reasoning" ? "Thinking it through" : undefined;
  },
  // It also warns about things that didn't stop it, and those say nothing about why it failed.
  problem(stdout) {
    const rows = stdout.split("\n").map(read);
    return rows.findLast((row) => row?.type === "turn.failed")?.error?.message ?? rows.findLast((row) => row?.type === "error")?.message;
  },
  answer(stdout) {
    let text = "";
    for (const line of stdout.split("\n").filter((s) => s.trim())) {
      const { type, item } = event.parse(JSON.parse(line));
      if (type === "turn.failed") return "";
      if (type === "item.completed" && item?.type === "agent_message") text = item.text ?? "";
      if (type === "turn.completed") return text.trim();
    }
    return "";
  },
  api: chat("https://api.openai.com/v1"),
};
