import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readActivationCode } from "../src/activation-code.js";

const CODE = "ctxsub_eyJ0ZXN0Ijp0cnVlfQ.c2lnbmF0dXJl";

/** A keyboard and screen: records raw mode (what stops the terminal echoing) and everything shown. */
function terminal() {
  const rawModes: boolean[] = [];
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode(on: boolean) {
      rawModes.push(on);
    },
  });
  const output = new PassThrough();
  let shown = "";
  output.on("data", (chunk: Buffer) => (shown += chunk.toString()));
  return { input, output, rawModes, shown: () => shown };
}

function piped(text: string) {
  const input = new PassThrough();
  input.end(text);
  return { input, output: new PassThrough() };
}

describe("readActivationCode on a terminal", () => {
  it("returns the typed code without ever showing it", async () => {
    const tty = terminal();
    const pending = readActivationCode(tty);
    tty.input.write(`${CODE}\r`);
    expect(await pending).toBe(CODE);
    expect(tty.shown()).toContain("activation code");
    expect(tty.shown()).not.toContain("ctxsub_");
    expect(tty.shown()).not.toContain(CODE.slice(7, 15));
  });

  it("turns terminal echo off while asking and restores it afterwards", async () => {
    const tty = terminal();
    const pending = readActivationCode(tty);
    tty.input.write(`${CODE}\r`);
    await pending;
    expect(tty.rawModes[0]).toBe(true);
    expect(tty.rawModes.at(-1)).toBe(false);
  });

  it("finds the code when the whole command from the email is pasted", async () => {
    const tty = terminal();
    const pending = readActivationCode(tty);
    tty.input.write(`  ctxfile activate ${CODE}\r`);
    expect(await pending).toBe(CODE);
  });

  it("refuses an empty answer", async () => {
    const tty = terminal();
    const pending = readActivationCode(tty);
    tty.input.write("\r");
    await expect(pending).rejects.toThrow(/no activation code/);
  });

  it.each([
    ["Ctrl+C", "\u0003"],
    ["Ctrl+D", "\u0004"],
  ])("stops on %s and restores the terminal", async (_name, key) => {
    const tty = terminal();
    const pending = readActivationCode(tty);
    tty.input.write(key);
    await expect(pending).rejects.toThrow(/cancelled/);
    expect(tty.rawModes.at(-1)).toBe(false);
  });
});

describe("readActivationCode from a pipe", () => {
  it("reads the code and ignores surrounding whitespace", async () => {
    expect(await readActivationCode(piped(`\n  ${CODE} \n`))).toBe(CODE);
  });

  it("finds the code in the whole activation email", async () => {
    const email = `Set it up:\n\n  npm install -g ctxfile@latest\n  ctxfile activate ${CODE}\n\nTier: pro\n`;
    expect(await readActivationCode(piped(email))).toBe(CODE);
  });

  it("passes a plain license key through unchanged", async () => {
    expect(await readActivationCode(piped("cGF5bG9hZA.c2ln\n"))).toBe("cGF5bG9hZA.c2ln");
  });

  it("refuses empty input", async () => {
    await expect(readActivationCode(piped(" \n"))).rejects.toThrow(/no activation code/);
  });
});

describe("ctxfile activate", () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(path.join(os.tmpdir(), "ctx-activate-"));
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  const stored = (): string => path.join(home, ".ctxfile", "license.key");

  function activate(args: string[], stdin: string): Promise<{ code: number | null; output: string }> {
    const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [cli, "activate", "--no-install", ...args], {
        env: { ...process.env, HOME: home, USERPROFILE: home },
      });
      let output = "";
      child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
      child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
      child.once("error", reject);
      child.once("close", (code) => resolve({ code, output }));
      child.stdin.end(stdin);
    });
  }

  it("stores a piped code and never prints it", async () => {
    const { code, output } = await activate([], `${CODE}\n`);
    expect(output).toContain("license stored");
    expect(output).not.toContain(CODE);
    expect(code).toBe(0);
    expect(readFileSync(stored(), "utf8").trim()).toBe(CODE);
  });

  it("still accepts the code as an argument", async () => {
    const { code } = await activate([CODE], "");
    expect(code).toBe(0);
    expect(readFileSync(stored(), "utf8").trim()).toBe(CODE);
  });

  it("rejects text that is not a code, without storing or repeating it", async () => {
    const { code, output } = await activate([], "my-secret-password\n");
    expect(code).not.toBe(0);
    expect(output).toContain("refusing to store license");
    expect(output).not.toContain("my-secret-password");
    expect(existsSync(stored())).toBe(false);
  });
});
