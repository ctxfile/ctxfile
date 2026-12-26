import { vi } from "vitest";

export interface CommandResult {
  /** What a script would read: tokens, codes, lists. */
  out: string;
  /** What the operator is told. */
  told: string;
  failed: boolean;
}

/** Runs one command of `ctxfile-relay` as its operator would type it. */
export async function operator(...args: string[]): Promise<CommandResult> {
  const result: CommandResult = { out: "", told: "", failed: false };
  const typed = process.argv;
  const spies = [
    vi.spyOn(process.stdout, "write").mockImplementation((text) => {
      result.out += String(text);
      return true;
    }),
    vi.spyOn(console, "error").mockImplementation((text: unknown) => {
      result.told += `${String(text)}\n`;
    }),
    vi.spyOn(process, "exit").mockImplementation((code) => {
      result.failed = code !== 0;
      return undefined as never;
    }),
  ];
  process.argv = ["node", "ctxfile-relay", ...args];
  try {
    vi.resetModules();
    await ((await import("../../src/cli.js")) as { finished: Promise<void> }).finished;
  } finally {
    process.argv = typed;
    for (const spy of spies) spy.mockRestore();
  }
  return result;
}
