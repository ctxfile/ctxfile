import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { linkedFolders, secretFolders, signIns, secretsIn } from "../protection.js";
import { chat, describeTool, modelArgs, type Invocation, type ProviderAdapter } from "./contract.js";

const result = z.object({
  event: z.literal("result"),
  result: z.object({
    status: z.literal("SUCCESS"),
    response: z.string(),
  }),
});

const failed = z.object({ event: z.literal("result"), result: z.object({ error: z.string() }) });

const started = z.object({ event: z.literal("init"), init: z.object({ model: z.string() }) });

const activity = z.object({
  step_update: z.object({
    state: z.literal("ACTIVE"),
    tool_name: z.string(),
    tool_info: z.object({ parameters: z.object({ Path: z.string().optional() }) }),
  }),
});

function turn(options: { prompt: string; model?: string; access: "none" | "read" | "edit"; limit: string; root?: string }): Invocation {
  const { access } = options;
  // Plan mode is ignored while slash commands are disabled, so these rules are the limits. Denials
  // win over anything the user allows elsewhere. No shell, network or connected tools in any turn.
  const deny = ["command(*)", "mcp(*)", "read_url(*)", "execute_url(*)"];
  if (access !== "edit") deny.push("write_file(*)");
  if (access === "none") deny.push("read_file(*)");
  // Patterns are ignored here, so every file is named. Without a rule it asks about .env, which nobody
  // can answer, and then ends the whole turn without a reply. No reading also means no writing.
  if (options.root) {
    const { files, skipped, unseen } = secretsIn(options.root);
    // On the Mac the system's own limits cover the rest. Elsewhere only these rules do.
    const closed = [...secretFolders.map((folder) => join(homedir(), folder)), ...linkedFolders(), ...(process.platform === "darwin" ? [] : [...skipped, ...unseen])];
    deny.push(...[...files, ...Object.values(signIns).map((file) => join(homedir(), file)), ...closed.map((folder) => folder + "/")].map((path) => "read_file(" + path + ")"));
  }
  return {
    args: [
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      ...modelArgs(options.model),
      "--disable-slash-commands",
      "--sandbox",
      "--settings",
      JSON.stringify({ permissions: { deny } }),
      ...(access === "edit" ? ["--mode", "accept-edits"] : []),
      "--no-server",
      "--print-timeout",
      options.limit,
    ],
    input: JSON.stringify({ event: "user", message: { content: options.prompt } }) + "\n",
  };
}

export const antigravity: ProviderAdapter = {
  executable: "agy",
  login: ["login"],
  status: {
    args: ["login", "--status"],
    signedIn: (output) =>
      /^\s*signed in(?: as [^\r\n]+)? \(Google OAuth\)\.?\s*$/im.test(output.stdout + "\n" + output.stderr),
  },
  models: {
    args: ["models"],
    // It also offers models from other companies.
    required: true,
    read(output) {
      const all = output.split("\n").flatMap((line) => {
        const [, id, name] = /(?:^|\s)(gemini-[\w.-]+)(?:\s+(\S.*?))?\s*$/i.exec(line) ?? [];
        return id ? [{ id, name: name ?? id }] : [];
      });
      return { usual: all.find(({ id }) => id.endsWith("-medium")) ?? all[0], all };
    },
  },
  model(line) {
    try {
      return started.safeParse(JSON.parse(line)).data?.init.model;
    } catch {
      return;
    }
  },
  invoke: ({ prompt, model }) => turn({ prompt, model, access: "none", limit: "165s" }),
  bounded: true,
  work: ({ prompt, model, root, edit }) => turn({ prompt, model, root, access: edit ? "edit" : "read", limit: "870s" }),
  step(line) {
    try {
      const row = activity.safeParse(JSON.parse(line)).data?.step_update;
      return row && describeTool(row.tool_name, { path: row.tool_info.parameters.Path });
    } catch {
      return;
    }
  },
  problem(stdout) {
    for (const line of stdout.split("\n").reverse()) {
      try {
        const row = failed.safeParse(JSON.parse(line));
        if (row.success) return row.data.result.error;
      } catch {
        continue;
      }
    }
    return undefined;
  },
  answer(stdout) {
    for (const line of stdout.split("\n").filter((s) => s.trim())) {
      const row = result.safeParse(JSON.parse(line));
      if (row.success) return row.data.result.response.trim();
    }
    return "";
  },
  api: chat("https://generativelanguage.googleapis.com/v1beta/openai"),
};
