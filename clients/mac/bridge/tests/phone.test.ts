import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { parsePairing } from "../../shared/voice.js";
import { Remote, type RemoteOptions, type Socket } from "../../mobile/src/remote/remote.js";
import { newKey, openChannel, type Channel } from "../voice/channel.js";
import { stationKit } from "./support/station.js";

// The real phone code against the real station, over a real socket.
const key = newKey();
let kit: ReturnType<typeof stationKit>;
let channel: Channel;
let remotes: Remote[];

beforeEach(async () => {
  kit = stationKit();
  channel = await openChannel(kit.station, { key, name: "Studio", port: 0, host: "127.0.0.1" });
  remotes = [];
});
afterEach(async () => {
  for (const remote of remotes) remote.stop();
  kit.station.close();
  await channel.close();
});

function phone(options: Partial<RemoteOptions> & { at?: string[]; key?: string } = {}) {
  const heard: Uint8Array[] = [];
  const clear = vi.fn();
  const sockets: WebSocket[] = [];
  const remote = new Remote({
    pairing: { name: "Studio", key: options.key ?? key, at: options.at ?? ["127.0.0.1:" + channel.port] },
    phone: "My phone",
    open: (url) => {
      const socket = new WebSocket(url);
      sockets.push(socket);
      return socket as unknown as Socket;
    },
    nonce: () => randomBytes(18).toString("base64url"),
    audio: (chunk) => heard.push(chunk),
    clear,
    retries: [20],
    ...options,
  });
  remotes.push(remote);
  remote.start();
  return { remote, heard, clear, sockets, state: () => remote.getSnapshot() };
}
/** Something that isn't the paired computer. */
async function impostor(greet: (socket: WebSocket) => void) {
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise((resolve) => server.once("listening", resolve));
  server.on("connection", greet);
  const bound = server.address();
  if (!bound || typeof bound !== "object") throw new Error("No port");
  return { at: "127.0.0.1:" + bound.port, close: () => new Promise((resolve) => server.close(resolve)) };
}
const joined = (item: ReturnType<typeof phone>) => vi.waitFor(() => expect(item.state().link).toBe("joined"), 3000);

it("joins, talks and mirrors what the station is doing", async () => {
  const item = phone();
  const changed = vi.fn();
  const off = item.remote.subscribe(changed);
  await joined(item);
  expect(changed).toHaveBeenCalled();
  expect(item.state().voice).toMatchObject({ station: "Studio", phase: "idle", screens: [{ kind: "phone", name: "My phone" }] });
  item.remote.hear(new Uint8Array(480));
  item.remote.send({ type: "start" });
  await vi.waitFor(() => expect(item.state().voice?.phase).toBe("connecting"));
  kit.voice.events.ready();
  await vi.waitFor(() => expect(item.state().voice?.phase).toBe("listening"));
  expect(item.remote.talking).toBe(true);
  // Nothing recorded before the conversation started may leave the phone.
  expect(kit.voice.session.audio).not.toHaveBeenCalled();
  item.remote.hear(new Uint8Array([1, 2, 3, 4]));
  await vi.waitFor(() => expect(kit.voice.session.audio).toHaveBeenCalledWith(Buffer.from([1, 2, 3, 4])));
  kit.voice.events.audio(Buffer.from([5, 6]));
  await vi.waitFor(() => expect(item.heard.map((chunk) => [...chunk])).toEqual([[5, 6]]));
  kit.voice.events.hearing(true);
  await vi.waitFor(() => expect(item.clear).toHaveBeenCalled());

  await kit.harness.call("ask_agents", '{"agents":["claude"],"task":"Check","access":"answer"}');
  await vi.waitFor(() => expect(item.state().voice?.jobs).toHaveLength(1));
  item.remote.send({ type: "cancel", job: item.state().voice?.jobs[0]?.id ?? "" });
  await vi.waitFor(() => expect(item.state().voice?.jobs[0]?.state).toBe("stopped"));
  item.remote.send({ type: "stop" });
  await vi.waitFor(() => expect(item.remote.talking).toBe(false));
  off();
  changed.mockClear();
  kit.station.changed();
  await new Promise((resolve) => setTimeout(resolve, 120));
  expect(changed).not.toHaveBeenCalled();
});

it("reaches a computer with several addresses as one phone", async () => {
  // A stranger on the same address as the paired computer somewhere else, and a port nobody uses.
  let greeted = false;
  const stranger = await impostor((socket) => {
    socket.send(JSON.stringify({ type: "challenge", version: 1, nonce: "x".repeat(32) }));
    socket.on("message", () => {
      greeted = true;
      socket.send(Buffer.from("not sealed with the key"));
    });
  });
  const only = phone({ at: [stranger.at] });
  await vi.waitFor(() => expect(greeted).toBe(true));
  expect(only.state().link).toBe("looking");
  only.remote.stop();
  const item = phone({ at: [stranger.at, "127.0.0.1:1", "127.0.0.1:" + channel.port, "localhost:" + channel.port] });
  await joined(item);
  await vi.waitFor(() => expect(kit.station.view().screens).toHaveLength(1));
  await vi.waitFor(() => expect(item.sockets.filter((socket) => socket.readyState === WebSocket.OPEN)).toHaveLength(1));
  await stranger.close();
});

it("isn't stopped by a stranger while the paired computer answers elsewhere", async () => {
  const newer = await impostor((socket) => socket.send(JSON.stringify({ type: "challenge", version: 99, nonce: "x".repeat(32) })));
  const refusing = await impostor((socket) => {
    socket.send(JSON.stringify({ type: "challenge", version: 1, nonce: "x".repeat(32) }));
    socket.on("message", () => socket.close(4401, "pairing"));
  });
  const item = phone({ at: [newer.at, refusing.at, "127.0.0.1:" + channel.port] });
  const links = new Set<string>();
  item.remote.subscribe(() => links.add(item.state().link));
  await joined(item);
  // Nor blamed on that stranger when the good connection drops later.
  expect([...links]).toEqual(["joined"]);
  item.sockets.at(-1)?.terminate();
  await vi.waitFor(() => expect(links).toContain("looking"));
  await joined(item);
  expect([...links].filter((link) => link === "refused" || link === "outdated")).toEqual([]);
  item.remote.stop();
  await newer.close();
  await refusing.close();
});

it("keeps trying quietly after being turned away", async () => {
  const { port } = channel;
  await channel.close();
  channel = await openChannel(kit.station, { key: newKey(), name: "Studio", port, host: "127.0.0.1" });
  const item = phone({ at: ["127.0.0.1:" + port], recheck: 60 });
  await vi.waitFor(() => expect(item.state().link).toBe("refused"));
  await channel.close();
  channel = await openChannel(kit.station, { key, name: "Studio", port, host: "127.0.0.1" });
  await joined(item);
});

it("only opens the microphone when someone tapped to talk on this phone", async () => {
  const item = phone();
  await joined(item);
  // A computer that claims this phone is talking.
  kit.station.handle(item.state().id ?? "", { type: "start" });
  await vi.waitFor(() => expect(item.state().voice?.floor).toBe(item.state().id));
  expect(item.remote.talking).toBe(false);
  item.remote.send({ type: "stop" });
  await vi.waitFor(() => expect(kit.station.view().floor).toBeUndefined());
  // Once it ended on the computer, it can't be started again from there either.
  item.remote.send({ type: "start" });
  await vi.waitFor(() => expect(item.remote.talking).toBe(true));
  kit.station.handle(item.state().id ?? "", { type: "stop" });
  await vi.waitFor(() => expect(item.remote.talking).toBe(false));
  kit.station.handle(item.state().id ?? "", { type: "start" });
  await vi.waitFor(() => expect(item.state().voice?.floor).toBe(item.state().id));
  expect(item.remote.talking).toBe(false);
});

it("forgets a tap the computer didn't answer", async () => {
  const item = phone({ answer: 60 });
  await joined(item);
  // The computer can't start: there is no key for its voice.
  kit.station.configure({ provider: "scripted", key: "" });
  item.remote.send({ type: "start" });
  await vi.waitFor(() => expect(item.state().voice?.notice).toMatch(/voice key/));
  await new Promise((resolve) => setTimeout(resolve, 80));
  kit.station.configure({ provider: "scripted", key: "test-key" });
  kit.station.handle(item.state().id ?? "", { type: "start" });
  await vi.waitFor(() => expect(item.state().voice?.floor).toBe(item.state().id));
  expect(item.remote.talking).toBe(false);
});

it("doesn't start again by itself when the drop outlasts the conversation", async () => {
  const item = phone();
  await joined(item);
  item.remote.send({ type: "start" });
  await vi.waitFor(() => expect(item.remote.talking).toBe(true));
  const { port } = channel;
  await channel.close();
  await vi.waitFor(() => expect(item.state().link).toBe("looking"));
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now + 60_000);
  channel = await openChannel(kit.station, { key, name: "Studio", port, host: "127.0.0.1" });
  await joined(item);
  kit.station.handle(item.state().id ?? "", { type: "start" });
  await vi.waitFor(() => expect(item.state().voice?.floor).toBe(item.state().id));
  expect(item.remote.talking).toBe(false);
  clock.mockRestore();
});

it("stays muted until this phone lifts it, also after a drop", async () => {
  const item = phone();
  await joined(item);
  item.remote.send({ type: "start" });
  await vi.waitFor(() => expect(kit.voice.opened).toHaveLength(1));
  kit.voice.events.ready();
  await vi.waitFor(() => expect(item.state().voice?.phase).toBe("listening"));
  item.remote.send({ type: "mute", on: true });
  expect(item.state().voice?.muted).toBe(true);
  await vi.waitFor(() => expect(kit.station.view().muted).toBe(true));
  // The computer says it isn't.
  kit.station.handle(item.state().id ?? "", { type: "mute", on: false });
  await new Promise((resolve) => setTimeout(resolve, 120));
  expect(kit.station.view().muted).toBe(false);
  expect(item.state().voice?.muted).toBe(true);
  item.remote.hear(new Uint8Array([1, 2]));

  item.sockets.at(-1)?.terminate();
  await vi.waitFor(() => expect(kit.voice.opened).toHaveLength(2));
  kit.voice.events.ready();
  await vi.waitFor(() => expect(kit.station.view()).toMatchObject({ phase: "listening", muted: true }));
  await vi.waitFor(() => expect(item.remote.talking).toBe(true));
  expect(item.state().voice?.muted).toBe(true);
  item.remote.hear(new Uint8Array([3, 4]));
  item.remote.send({ type: "mute", on: false });
  await vi.waitFor(() => expect(item.state().voice?.muted).toBe(false));
  item.remote.hear(new Uint8Array([5, 6]));
  await vi.waitFor(() => expect(kit.voice.session.audio).toHaveBeenCalledWith(Buffer.from([5, 6])));
  // Apart from the silence that ends what was said before.
  expect(kit.voice.session.audio.mock.calls.filter(([chunk]) => chunk.some((byte) => byte !== 0))).toHaveLength(1);
});

it("doesn't pick a conversation up again with another voice service", async () => {
  const quiet = { ...kit.voice.provider, id: "quiet", label: "Quiet", needsKey: false, typed: true };
  const other = stationKit({ providers: { quiet, scripted: kit.voice.provider } });
  other.station.configure({ provider: "quiet", key: "" });
  await channel.close();
  channel = await openChannel(other.station, { key, name: "Studio", port: channel.port, host: "127.0.0.1" });
  const item = phone({ retries: [300] });
  await joined(item);
  item.remote.send({ type: "start" });
  await vi.waitFor(() => expect(kit.voice.opened).toHaveLength(1));
  kit.voice.events.ready();
  await vi.waitFor(() => expect(item.remote.talking).toBe(true));
  item.sockets.at(-1)?.terminate();
  await vi.waitFor(() => expect(item.state().link).toBe("looking"));
  other.station.configure({ provider: "scripted", key: "key" });
  await joined(item);
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(kit.voice.opened).toHaveLength(1);
  expect(item.remote.talking).toBe(false);
  other.station.close();
});

it("names the voice service when it picks a conversation up again, so a switch at that moment is refused", async () => {
  const item = phone();
  await joined(item);
  item.remote.send({ type: "start", provider: "scripted" });
  await vi.waitFor(() => expect(kit.voice.opened).toHaveLength(1));
  kit.voice.events.ready();
  await vi.waitFor(() => expect(item.remote.talking).toBe(true));
  const handle = vi.spyOn(kit.station, "handle");
  item.sockets.at(-1)?.terminate();
  await vi.waitFor(() => expect(handle).toHaveBeenCalledWith(expect.any(String), { type: "start", provider: "scripted" }));
  await vi.waitFor(() => expect(kit.voice.opened).toHaveLength(2));
  // The Mac had switched already when it arrived.
  kit.station.handle(item.state().id ?? "", { type: "stop" });
  kit.station.handle(item.state().id ?? "", { type: "start", provider: "quiet" });
  expect(kit.voice.opened).toHaveLength(2);
  expect(kit.station.view()).toMatchObject({ phase: "idle", floor: undefined });
});

it("says so when the code is no longer valid, and tries again when asked", async () => {
  const item = phone({ key: newKey() });
  await vi.waitFor(() => expect(item.state().link).toBe("refused"));
  const tries = item.sockets.length;
  await new Promise((resolve) => setTimeout(resolve, 80));
  expect(item.sockets).toHaveLength(tries);
  item.remote.start();
  expect(item.state().link).toBe("looking");
  await vi.waitFor(() => expect(item.sockets.length).toBeGreaterThan(tries));
});

it("asks for an update when the station speaks another version", async () => {
  const newer = await impostor((socket) => socket.send(JSON.stringify({ type: "challenge", version: 99, nonce: "x".repeat(32) })));
  const item = phone({ at: [newer.at] });
  await vi.waitFor(() => expect(item.state().link).toBe("outdated"));
  await newer.close();
});

it("comes back by itself after a drop and picks the conversation up again", async () => {
  const item = phone();
  await joined(item);
  item.remote.send({ type: "start" });
  await vi.waitFor(() => expect(kit.voice.opened).toHaveLength(1));
  kit.voice.events.ready();
  await vi.waitFor(() => expect(item.remote.talking).toBe(true));
  const { port } = channel;
  await channel.close();
  await vi.waitFor(() => expect(item.state()).toMatchObject({ link: "looking", voice: undefined }));
  await vi.waitFor(() => expect(item.state().slow).toBe(true));
  channel = await openChannel(kit.station, { key, name: "Studio", port, host: "127.0.0.1" });
  await joined(item);
  await vi.waitFor(() => expect(kit.voice.opened).toHaveLength(2));
  // Ending it on purpose is different. Then a drop must not turn the microphone back on.
  kit.voice.events.ready();
  await vi.waitFor(() => expect(item.remote.talking).toBe(true));
  item.remote.send({ type: "stop" });
  await vi.waitFor(() => expect(item.remote.talking).toBe(false));
  const before = item.sockets.length;
  item.sockets.at(-1)?.terminate();
  await vi.waitFor(() => expect(item.sockets.length).toBeGreaterThan(before));
  await joined(item);
  await new Promise((resolve) => setTimeout(resolve, 80));
  expect(kit.voice.opened).toHaveLength(2);
});

it("leaves the conversation alone when another screen took it over during the drop", async () => {
  const item = phone({ retries: [400] });
  await joined(item);
  item.remote.send({ type: "start" });
  await vi.waitFor(() => expect(item.remote.talking).toBe(true));
  item.sockets.at(-1)?.terminate();
  await vi.waitFor(() => expect(kit.station.view().floor).toBeUndefined());
  const taker = phone({ phone: "Other" });
  await joined(taker);
  taker.remote.send({ type: "start" });
  await vi.waitFor(() => expect(taker.remote.talking).toBe(true));
  await joined(item);
  await new Promise((resolve) => setTimeout(resolve, 80));
  expect(taker.remote.talking).toBe(true);
});

it("notices a computer that went quiet, and stays while it can hear it", async () => {
  await channel.close();
  channel = await openChannel(kit.station, { key, name: "Studio", port: 0, host: "127.0.0.1", beat: 40 });
  const item = phone({ silence: 160 });
  await joined(item);
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(item.sockets).toHaveLength(1);
  // A computer that falls asleep doesn't close its connections. They just stop.
  item.sockets[0]?.pause();
  await vi.waitFor(() => expect(item.sockets.length).toBeGreaterThan(1), 2000);
  await joined(item);
});

it("checks the link when the app comes back to the front", async () => {
  const item = phone();
  await joined(item);
  item.remote.wake();
  expect(item.sockets).toHaveLength(1);
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now + 20_000);
  item.remote.wake();
  clock.mockRestore();
  expect(item.sockets).toHaveLength(2);
  await joined(item);
  item.remote.stop();
  item.remote.wake();
  expect(item.sockets).toHaveLength(2);
  await vi.waitFor(() => expect(kit.station.view().screens).toHaveLength(0));
});

it("pairs from the link the station shows", () => {
  const pairing = parsePairing((channel.link ?? "").replace(/at=.*/, "at=" + encodeURIComponent("127.0.0.1:" + channel.port)));
  expect(pairing).toEqual({ name: "Studio", key, at: ["127.0.0.1:" + channel.port] });
});
