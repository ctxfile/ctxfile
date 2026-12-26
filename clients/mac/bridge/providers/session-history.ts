import { spawn } from "node:child_process";
import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { z } from "zod";
import { environment, type Client } from "../clients.js";
import { Family } from "../family.js";

export type HistoryQuery = { client: Client; cwd: string; sessionID: string; cursor?: string };
export type Entry = { role: "user" | "assistant"; text: string };
type Turn = { id: string; messages: Entry[] };
const limit = 16 * 1024 * 1024;
/** What one message may have to be shared, and what is read at once. */
const messageLimit = 100_000;
const batchLimit = 500_000;
const shortened = "\n\n(Shortened here. All of it is in the original chat.)";
/** After this long without a new line, whatever Claude said last was its answer. */
const quiet = 60_000;
const unsupported = Symbol("unsupported");
const rpcResponse = z.object({
  id: z.number().optional(),
  result: z.unknown().optional(),
  error: z.object({ code: z.number() }).optional(),
});
const textBlock = z.object({ type: z.string(), text: z.string().optional() });
const item = z.object({
  type: z.string(),
  text: z.string().nullish(),
  phase: z.string().nullish(),
  content: z.unknown().optional(),
});
const turn = z.object({ id: z.string().min(1), status: z.string(), items: item.array() });
const page = z.object({ data: turn.array(), nextCursor: z.string().nullish() });

function plainText(content: unknown) {
  if (typeof content === "string") return content.trim();
  const parsed = textBlock.array().safeParse(content);
  return parsed.success
    ? parsed.data
        .filter((b) => b.type === "text")
        .map((b) => b.text ?? "")
        .join("\n")
        .trim()
    : "";
}

function codexTurn(value: z.infer<typeof turn>): Turn {
  const messages: Entry[] = [];
  for (const part of value.items) {
    if (part.type === "userMessage") {
      const text = plainText(part.content);
      if (text) messages.push({ role: "user", text });
    } else if (part.type === "agentMessage" && part.phase !== "commentary" && part.text?.trim()) {
      messages.push({ role: "assistant", text: part.text.trim() });
    }
  }
  return { id: value.id, messages };
}

// Read from the official local app server. No thread/resume, execution or history listing.
export async function codexHistory({ client, cwd, sessionID, cursor }: HistoryQuery, patience = 12_000): Promise<Turn[]> {
  const child = spawn(
    client.binary,
    ["app-server", "--listen", "stdio://", "--disable", "hooks", "--disable", "plugins", "--disable", "apps"],
    { cwd, env: environment(client), stdio: ["pipe", "pipe", "ignore"], detached: true },
  );
  const family = child.pid ? new Family(child.pid) : undefined;
  const lines = createInterface({ input: child.stdout });
  // Ending the program isn't enough: whatever it started can keep its output open, and reading would never end.
  const giveUp = () => {
    lines.close();
    child.stdout.destroy();
  };
  const timer = setTimeout(giveUp, patience);
  let size = 0;
  child.stdout.on("data", (chunk: Buffer) => {
    size += chunk.length;
    if (size > limit) giveUp();
  });
  child.on("error", () => lines.close());
  child.stdin.on("error", () => lines.close());
  const iterator = lines[Symbol.asyncIterator]();
  let sequence = 0;
  async function call(method: string, params: object): Promise<unknown> {
    const id = ++sequence;
    child.stdin.write(JSON.stringify({ method, params, id }) + "\n");
    while (size <= limit) {
      const next = await iterator.next();
      if (next.done) break;
      const response = rpcResponse.safeParse(JSON.parse(next.value));
      if (response.success && response.data.id === id) {
        if (response.data.error?.code === -32601) return unsupported;
        if (response.data.error) throw new Error("Read request rejected");
        return response.data.result;
      }
    }
    throw new Error("History read failed");
  }
  try {
    await call("initialize", { clientInfo: { name: "ctxfile", title: "ctxfile", version: "0.3.0" } });
    child.stdin.write('{"method":"initialized"}\n');
    const metadata = z.object({ thread: z.object({ id: z.literal(sessionID), cwd: z.literal(cwd) }) });
    metadata.parse(await call("thread/read", { threadId: sessionID, includeTurns: false }));
    let next: string | null | undefined;
    const turns: Turn[] = [];
    const seen = new Set<string>();
    do {
      const response = await call("thread/turns/list", {
        threadId: sessionID,
        limit: 30,
        itemsView: "full",
        sortDirection: "desc",
        cursor: next,
      });
      if (response === unsupported) {
        const legacy = z
          .object({ thread: metadata.shape.thread.extend({ turns: turn.array() }) })
          .parse(await call("thread/read", { threadId: sessionID, includeTurns: true }));
        return legacy.thread.turns.filter((t) => t.status === "completed").map(codexTurn);
      }
      const result = page.parse(response);
      for (const record of result.data) {
        if (record.status === "completed") turns.push(codexTurn(record));
        if (record.id === cursor) return turns.reverse();
      }
      next = result.nextCursor;
      if (next && (seen.has(next) || seen.size >= 100)) throw new Error("Invalid page");
      if (next) seen.add(next);
    } while (next);
    return turns.reverse();
  } finally {
    clearTimeout(timer);
    lines.close();
    child.stdin.end();
    await family?.end();
  }
}

const event = z.object({
  type: z.enum(["user", "assistant"]),
  uuid: z.string().min(1),
  sessionId: z.string(),
  isSidechain: z.boolean().optional(),
  isMeta: z.boolean().optional(),
  isCompactSummary: z.boolean().optional(),
  message: z.object({ role: z.string(), content: z.unknown(), stop_reason: z.string().nullish() }),
});

// Claude Desktop prepends internal instructions to human messages, sometimes
// in the same string. Only the user's visible text belongs in shared context.
function claudeQuestion(content: unknown): string {
  return plainText(content)
    .replace(/<system-reminder>[\s\S]*?(?:<\/system-reminder>|$)/gi, "")
    .trim();
}

const usesTool = (content: unknown) => {
  const parsed = textBlock.array().safeParse(content);
  return parsed.success && parsed.data.some(({ type }) => type === "tool_use" || type === "tool_result");
};

// Only the transcript created for this dedicated folder and exact --resume ID.
export function claudeHistory({ client, cwd, sessionID, cursor }: HistoryQuery): Turn[] {
  const path = join(client.home, ".claude/projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"), sessionID + ".jsonl");
  if (realpathSync(path) !== path) throw new Error("Linked transcript");
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let raw: string;
  let still: boolean;
  try {
    const file = fstatSync(fd);
    if (
      !file.isFile() ||
      file.nlink !== 1 ||
      file.uid !== process.getuid?.() ||
      file.size > limit ||
      realpathSync(path) !== path
    )
      throw new Error("Invalid transcript");
    still = Date.now() - file.mtimeMs > quiet;
    raw = readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
  const turns: Turn[] = [];
  let questions: Entry[] = [];
  let said: { id: string; text: string }[] = [];
  /** Everything Claude said before it last used a tool was only on the way to its answer. */
  let onTheWay = 0;
  let stop: string | null | undefined;
  const finish = (over: boolean) => {
    const read = said.findIndex(({ id }) => id === cursor);
    // The cursor can be in the middle of a turn. What came up to there is already shared, questions included.
    if (read >= 0) {
      turns.push({ id: said[read]?.id ?? "", messages: [] });
      questions = [];
    }
    const answer = said.slice(Math.max(onTheWay, read + 1));
    const last = answer.at(-1);
    if (over && last && (questions.length || read >= 0)) {
      const text = answer.map((part) => part.text).join("\n\n");
      turns.push({ id: last.id, messages: [...questions, { role: "assistant", text }] });
      questions = [];
    }
    said = [];
    onTheWay = 0;
  };
  // Ignore a partial final line while the provider is appending to its transcript.
  for (const line of raw.split("\n").slice(0, -1)) {
    if (!line.trim()) continue;
    const row = event.safeParse(JSON.parse(line));
    if (!row.success) continue;
    const { sessionId, type, uuid, message, isSidechain, isMeta, isCompactSummary } = row.data;
    if (sessionId !== sessionID || type !== message.role || isSidechain || isMeta || isCompactSummary)
      continue;
    const text = type === "user" ? claudeQuestion(message.content) : plainText(message.content);
    if (type === "assistant") {
      stop = message.stop_reason;
      if (text) said.push({ id: uuid, text });
    }
    if (stop === "tool_use" || usesTool(message.content)) onTheWay = said.length;
    if (type === "user" && text) {
      finish(true);
      questions.push({ role: "user", text });
    }
  }
  // Claude writes down each part of a reply on its own, and at first not always whether more follows. Older
  // versions never said so. The first reply is the one ctxfile itself waited for.
  finish(stop !== null || still || !turns.length);
  return turns;
}

/** Without half a sign at the end. */
const shorten = (text: string, most: number) =>
  text.length > most ? text.slice(0, Math.max(0, most - shortened.length)).replace(/[\uD800-\uDBFF]$/, "") + shortened : text;
/** One message that is too long must not hold up everything after it, so it goes out shortened. */
function fitting(messages: Entry[]): Entry[] {
  const capped = messages.map(({ role, text }) => ({ role, text: shorten(text, messageLimit) }));
  if (sizeOf(capped) <= batchLimit) return capped;
  const share = batchLimit / capped.length;
  // Three bytes are the most that one unit of text takes up.
  return capped.map(({ role, text }) => ({ role, text: Buffer.byteLength(text) > share ? shorten(text, Math.floor(share / 3)) : text }));
}
const sizeOf = (messages: Entry[]) => messages.reduce((total, { text }) => total + Buffer.byteLength(text), 0);

export async function updates(query: HistoryQuery, clean: (text: string) => string) {
  const turns = query.client.agent === "chatgpt" ? await codexHistory(query) : claudeHistory(query);
  // The reviewed handoff and the seed reply are already in the workspace.
  const anchor = query.cursor ? turns.findIndex((t) => t.id === query.cursor) : 0;
  if (anchor < 0 || !turns[anchor]) throw new Error("Missing checkpoint");
  let cursor = turns[anchor].id;
  const messages: Entry[] = [];
  let bytes = 0;
  for (const record of turns.slice(anchor + 1)) {
    const items = fitting(record.messages.map(({ role, text }) => ({ role, text: clean(text) })));
    const count = sizeOf(items);
    if (messages.length && bytes + count > batchLimit) break;
    bytes += count;
    messages.push(...items);
    cursor = record.id;
  }
  return { messages, cursor };
}
