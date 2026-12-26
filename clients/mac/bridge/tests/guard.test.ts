import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";

const guard = fileURLToPath(new URL("../guard.ts", import.meta.url));
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** A stand-in for the station: starts three stubborn agents in groups of their own, and lets go of the second. */
async function station() {
  const script = `
    import { spawn } from "node:child_process";
    import { guard } from ${JSON.stringify(guard)};
    const pids = [0, 1, 2].map((index) => {
      const child = spawn("/bin/sh", ["-c", "trap '' TERM; while :; do sleep 0.2; done"], { detached: true, stdio: "ignore" });
      const release = guard(child.pid);
      if (index === 1) release();
      return child.pid;
    });
    console.log(JSON.stringify(pids));
    setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "inherit"] });
  const [data] = (await once(child.stdout, "data")) as [Buffer];
  return { child, pids: JSON.parse(data.toString()) as [number, number, number] };
}

it.skipIf(process.platform === "win32")("ends agents whose station was killed outright, and only those still running", async () => {
  const { child, pids } = await station();
  try {
    expect(pids.map(alive)).toEqual([true, true, true]);
    child.kill("SIGKILL");
    await vi.waitFor(() => expect(pids.map(alive)).toEqual([false, true, false]), { timeout: 8000, interval: 100 });
  } finally {
    for (const pid of pids) if (alive(pid)) process.kill(-pid, "SIGKILL");
  }
}, 12_000);

it.skipIf(process.platform === "win32")("doesn't keep a finished program open", async () => {
  const script = `import { guard } from ${JSON.stringify(guard)}; guard(999999)();`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: "ignore" });
  const [code] = (await once(child, "exit")) as [number];
  expect(code).toBe(0);
}, 5_000);
