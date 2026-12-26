import type { Runtime } from "../../src/runtime.js";

/** Closes every database, so that Windows lets the test delete its folder. */
export function closeRuntime({ cache, ingest, stores }: Runtime): void {
  cache?.close();
  ingest?.close();
  stores.close();
}
