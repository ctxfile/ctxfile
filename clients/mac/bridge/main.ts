import { readFileSync } from "node:fs";
import { perform } from "./service.js";

async function run(): Promise<void> {
  const request: unknown = JSON.parse(readFileSync(0, "utf8"));
  const result = await perform(request, { request: (url, init) => fetch(url, init) });
  process.stdout.write(JSON.stringify(result));
}

run().catch(() => {
  console.error("ctxfile helper could not process the request");
  process.stdout.write(JSON.stringify({ error: "invalid" }));
});
