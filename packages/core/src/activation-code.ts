import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { text } from "node:stream/consumers";

export interface CodeStreams {
  input: NodeJS.ReadableStream & { isTTY?: boolean };
  output: NodeJS.WritableStream;
}

/**
 * Asks for the Pro activation code so it never has to be a command argument,
 * where shell history and the process list would keep it. Hidden on a terminal;
 * otherwise read from stdin (`pbpaste | ctxfile activate`).
 */
export async function readActivationCode({ input, output }: CodeStreams): Promise<string> {
  const entered = input.isTTY ? await askHidden({ input, output }) : await text(input);
  // People paste the whole command, or the whole email, as readily as the code.
  const code = /ctxsub_[\w-]+\.[\w-]+/.exec(entered)?.[0] ?? entered.trim();
  if (!code) {
    throw new Error("no activation code given; run 'ctxfile activate' and paste the code from your ctxfile Pro email");
  }
  return code;
}

function askHidden({ input, output }: CodeStreams): Promise<string> {
  return new Promise((resolve, reject) => {
    // terminal: true switches off the terminal's own echo; readline's echo goes nowhere.
    const muted = new Writable({ write: (_chunk, _encoding, done) => done() });
    const rl = createInterface({ input, output: muted, terminal: true });
    output.write("Paste your activation code and press Enter (it stays hidden): ");
    let answer: string | null = null;
    rl.once("line", (line) => {
      answer = line;
      rl.close();
    });
    rl.once("SIGINT", () => rl.close());
    rl.once("close", () => {
      output.write("\n");
      if (answer === null) reject(new Error("activation cancelled; nothing was stored"));
      else resolve(answer);
    });
  });
}
