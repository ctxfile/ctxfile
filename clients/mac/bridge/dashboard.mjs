// The dashboard lives exactly as long as the app's private input pipe.
import { resolve } from "node:path";
const root = process.argv[2];
if (!root || !root.startsWith("/") || root.includes("\n")) process.exit(2);
process.stdin.on("end", () => process.exit(0));
process.stdin.resume();
const cli = resolve(import.meta.dirname, "node_modules/ctxfile/dist/cli.js");
process.argv = [process.execPath, cli, "ui", "--root", root, "--config", resolve(import.meta.dirname, "defaults.json"), "--no-open"];
const startup = setTimeout(() => process.exit(1), 15000);
console.error = (message) => {
  const url = String(message).trim();
  if (/^http:\/\/127\.0\.0\.1:\d+\/#token=[A-Za-z0-9_-]+$/.test(url)) {
    clearTimeout(startup);
    process.stdout.write(url + "\n");
  }
};
await import("./node_modules/ctxfile/dist/cli.js");
