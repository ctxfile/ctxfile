import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, Server } from "node:net";
import { tmpdir, type networkInterfaces } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { screenProof, SecureLink } from "../../shared/seal.js";
import { parsePairing, PROTOCOL, socketURL, type StationFrame } from "../../shared/voice.js";
import { channelKey, newKey, openChannel, type Channel } from "../voice/channel.js";
import { serveLocal, type Configuration, type LocalFrame } from "../voice/local.js";
import { addresses, isNearby } from "../voice/network.js";
import { grok } from "../voice/providers/grok.js";
import { realtimeServer } from "./support/realtime.js";
import { stationKit } from "./support/station.js";

const key = newKey();

/** A phone as small as it can be: it answers the challenge, opens what arrives and seals what it sends. */
function connect(port: number, options: { key?: string; version?: number; raw?: string } = {}) {
  const socket = new WebSocket("ws://127.0.0.1:" + port + "/channel");
  const frames: StationFrame[] = [];
  const audio: Buffer[] = [];
  const wire: Buffer[] = [];
  let closed: number | undefined;
  let link: SecureLink | undefined;
  socket.on("close", (code) => (closed = code));
  socket.on("message", (data: Buffer) => {
    wire.push(data);
    if (link) {
      const content = link.open(data);
      if (typeof content === "string") frames.push(JSON.parse(content) as StationFrame);
      else audio.push(Buffer.from(content));
      return;
    }
    const frame = JSON.parse(data.toString()) as StationFrame;
    if (frame.type !== "challenge") return;
    const greeting = { key: options.key ?? key, stationNonce: frame.nonce, screenNonce: "n".repeat(24) };
    const proof = screenProof(greeting, "My phone");
    const reply = { type: "hello", version: options.version ?? PROTOCOL, kind: "phone", name: "My phone", nonce: greeting.screenNonce, proof };
    socket.send(options.raw ?? JSON.stringify(reply));
    link = new SecureLink(greeting, "screen");
  });
  return {
    socket,
    frames,
    audio,
    wire,
    get closed() {
      return closed;
    },
    find: <Type extends StationFrame["type"]>(type: Type) =>
      frames.findLast((frame): frame is Extract<StationFrame, { type: Type }> => frame.type === type),
    seal: (value: unknown) => link!.seal(Buffer.isBuffer(value) ? value : JSON.stringify(value)),
    send(value: unknown) {
      socket.send(this.seal(value));
    },
  };
}

const at = (address: string, internal = false) => ({ address, internal, family: "IPv4" as const, netmask: "", mac: "", cidr: null });

describe("phone channel", () => {
  let kit: ReturnType<typeof stationKit>;
  let channel: Channel;
  beforeEach(async () => {
    kit = stationKit();
    channel = await openChannel(kit.station, { key, name: "Studio Mac", port: 0, host: "127.0.0.1", interfaces: () => ({ en0: [at("192.168.1.5")] }) });
  });
  afterEach(async () => {
    kit.station.close();
    await channel.close();
  });

  it("shows the map of memory only to the phone that asked, and only while memory is shared with voice", async () => {
    const [asking, other] = [connect(channel.port), connect(channel.port)];
    await vi.waitFor(() => expect(asking.find("welcome") && other.find("welcome")).toBeTruthy());
    asking.send({ type: "map" });
    await vi.waitFor(() => expect(asking.find("map")?.problem).toContain("Turn on automatic memory"));
    expect(asking.find("map")).not.toHaveProperty("map");
    kit.harness.settings = { ...kit.harness.settings, memory: true };
    asking.send({ type: "map" });
    await vi.waitFor(() => expect(asking.find("map")?.map?.points[0]).toMatchObject({ kind: "core" }));
    expect(other.find("map")).toBeUndefined();
  });

  it("takes the map back from the phone that has it once memory is no longer shared", async () => {
    const [reading, other] = [connect(channel.port), connect(channel.port)];
    await vi.waitFor(() => expect(reading.find("welcome") && other.find("welcome")).toBeTruthy());
    const share = (memory: boolean) => {
      kit.harness.settings = { ...kit.harness.settings, memory };
      kit.station.configure({ provider: "scripted", key: "key" });
    };
    share(true);
    reading.send({ type: "map" });
    await vi.waitFor(() => expect(reading.find("map")?.map).toBeDefined());
    share(false);
    share(false);
    await vi.waitFor(() => expect(reading.find("map")?.problem).toContain("Turn on automatic memory"));
    expect(reading.find("map")).not.toHaveProperty("map");
    // Once is enough, and nobody else needs to know.
    expect(reading.frames.filter(({ type }) => type === "map")).toHaveLength(2);
    expect(other.find("map")).toBeUndefined();
  });

  it("pairs without sending the key and shows nothing readable on the network afterwards", async () => {
    const phone = connect(channel.port);
    await vi.waitFor(() => expect(phone.find("welcome")).toBeDefined());
    expect(phone.find("welcome")?.state.screens).toMatchObject([{ kind: "phone", name: "My phone" }]);
    // The phone times running work by the computer's clock.
    expect(Math.abs((phone.find("welcome")?.now ?? 0) - Date.now())).toBeLessThan(5_000);
    const wire = Buffer.concat(phone.wire).toString("latin1");
    expect(wire).toContain("challenge");
    expect(wire).not.toContain(key);
    expect(wire).not.toContain("welcome");
    expect(wire).not.toContain("Claude");
  });

  it("disconnects when a message is changed, repeated or forged on the way", async () => {
    const start = { type: "text", text: "hello" };
    const attacks: ((phone: ReturnType<typeof connect>) => void)[] = [
      (phone) => {
        const sealed = phone.seal(start);
        sealed[3]! ^= 1;
        phone.socket.send(sealed);
      },
      (phone) => {
        const sealed = phone.seal({ type: "mute", on: true });
        phone.socket.send(sealed);
        phone.socket.send(sealed);
      },
      (phone) => {
        phone.seal(start);
        phone.socket.send(phone.seal(start));
      },
      (phone) => phone.socket.send(JSON.stringify(start)),
    ];
    for (const attack of attacks) {
      const phone = connect(channel.port);
      await vi.waitFor(() => expect(phone.find("welcome")).toBeDefined());
      attack(phone);
      await vi.waitFor(() => expect(phone.closed).toBe(4401));
    }
    expect(kit.voice.opened).toHaveLength(0);
  });

  it("carries microphone and voice audio as raw frames, and commands as JSON", async () => {
    const phone = connect(channel.port);
    await vi.waitFor(() => expect(phone.find("welcome")).toBeDefined());
    phone.send({ type: "start" });
    await vi.waitFor(() => expect(kit.voice.opened).toHaveLength(1));
    kit.voice.events.ready();
    phone.send(Buffer.from([5, 6, 7, 8]));
    await vi.waitFor(() => expect(kit.voice.session.audio).toHaveBeenCalledWith(Buffer.from([5, 6, 7, 8])));
    kit.voice.events.audio(Buffer.from([9, 9]));
    await vi.waitFor(() => expect(phone.audio).toEqual([Buffer.from([9, 9])]));
    phone.socket.close();
    await vi.waitFor(() => expect(kit.station.view().screens).toEqual([]));
  });

  it("turns away a wrong key, an old version and anything that is not a hello", async () => {
    const wrong = connect(channel.port, { key: newKey() });
    const old = connect(channel.port, { version: 99 });
    const odd = connect(channel.port, { raw: '{"type":"start"}' });
    const junk = connect(channel.port, { raw: "not json" });
    await vi.waitFor(() => expect([wrong.closed, old.closed, odd.closed, junk.closed]).toEqual([4401, 4400, 4400, 4400]));
    expect(kit.station.view().screens).toEqual([]);
    expect(kit.voice.opened).toHaveLength(0);
  });

  it("stops listening to an address that keeps guessing", async () => {
    for (let index = 0; index < 10; index++) {
      const guess = connect(channel.port, { key: newKey() });
      await vi.waitFor(() => expect(guess.closed).toBe(4401));
    }
    const right = connect(channel.port);
    await vi.waitFor(() => expect(right.closed).toBe(4429));
  });

  it("still lets a paired phone in through a tunnel, where every visitor has the same address", async () => {
    const tunneled = await openChannel(kit.station, { name: "Studio", key, port: 0, host: "127.0.0.1", publicURL: "wss://mac.example.com/channel" });
    try {
      for (let index = 0; index < 11; index++) {
        const guess = connect(tunneled.port, { key: newKey() });
        await vi.waitFor(() => expect(guess.closed).toBe(4401));
      }
      const phone = connect(tunneled.port);
      await vi.waitFor(() => expect(phone.find("welcome")).toBeDefined());
      phone.socket.close();
    } finally {
      await tunneled.close();
    }
  });

  it("keeps room for paired phones, however many connect and say nothing", async () => {
    const silent = Array.from({ length: 9 }, () => new WebSocket("ws://127.0.0.1:" + channel.port + "/channel"));
    await Promise.all(silent.map((socket) => once(socket, "message")));
    const phone = connect(channel.port);
    await vi.waitFor(() => expect(phone.find("welcome")).toBeDefined());
    // Those that waited longest make room.
    await vi.waitFor(() => expect(silent[0]?.readyState).toBe(WebSocket.CLOSED));
    expect(silent[8]?.readyState).toBe(WebSocket.OPEN);
    for (const socket of silent) socket.terminate();
  });

  it("serves eight phones at once and tells the ninth", async () => {
    const phones = Array.from({ length: 8 }, () => connect(channel.port));
    await vi.waitFor(() => expect(phones.every((phone) => phone.find("welcome"))).toBe(true));
    const late = connect(channel.port);
    await vi.waitFor(() => expect(late.closed).toBe(4429));
    expect(kit.station.view().screens).toHaveLength(8);
    phones[0]?.socket.close();
    await vi.waitFor(() => expect(kit.station.view().screens).toHaveLength(7));
    const next = connect(channel.port);
    await vi.waitFor(() => expect(next.find("welcome")).toBeDefined());
  });

  it("stops listening to an address that keeps sending something else", async () => {
    for (let index = 0; index < 10; index++) {
      const junk = connect(channel.port, { raw: "not json" });
      await vi.waitFor(() => expect(junk.closed).toBe(4400));
    }
    const right = connect(channel.port);
    await vi.waitFor(() => expect(right.closed).toBe(4429));
  });

  it("ignores commands it does not know without dropping the phone", async () => {
    const phone = connect(channel.port);
    await vi.waitFor(() => expect(phone.find("welcome")).toBeDefined());
    phone.send({ type: "configure", edits: true, provider: "scripted" });
    phone.send({ type: "start", extra: 1 });
    phone.send({ type: "text", text: "hello" });
    await vi.waitFor(() => expect(kit.voice.opened).toHaveLength(1));
    expect(kit.harness.settings.edits).toBe(false);
    expect(phone.closed).toBeUndefined();
  });

  it("puts everything a phone needs in the pairing link", () => {
    const pairing = parsePairing(channel.link ?? "");
    expect(pairing).toMatchObject({ name: "Studio Mac", key });
    for (const address of pairing?.at ?? []) expect(socketURL(address)).toMatch(/^ws:\/\/.+\/channel$/);
  });
});

describe("pairing details", () => {
  it.each(["", "https://example.com", "ctxfile://pair", "ctxfile://pair?v=1&key=short&at=a:1", "ctxfile://pair?v=2&key=" + key + "&at=a:1", "ctxfile://pair?v=1&key=" + key + "&at=http://x", "ctxfile://pair?v=1&key=%E0%A4%A&at=a:1"])(
    "rejects “%s”",
    (link) => expect(parsePairing(link)).toBeUndefined(),
  );

  it("allows plain connections only to a bare host and port", () => {
    expect(socketURL("mac-mini.local:8791")).toBe("ws://mac-mini.local:8791/channel");
    expect(socketURL("wss://voice.example.com/channel")).toBe("wss://voice.example.com/channel");
    for (const address of ["ws://example.com", "host:1/evil", "wss://a b", "user@host:1"]) expect(socketURL(address)).toBeUndefined();
  });

  it("offers Wi-Fi first and leaves out loopback and unusable addresses", () => {
    expect(
      addresses(8791, { utun4: [at("100.64.0.2")], lo0: [at("127.0.0.1", true)], en0: [at("192.168.1.5"), at("169.254.1.1")] }),
    ).toEqual(["192.168.1.5:8791", "100.64.0.2:8791"]);
  });

  it("leaves out addresses that anyone on the internet could reach", () => {
    expect(addresses(8791, { en0: [at("203.0.113.5")], en1: [at("172.32.0.1"), at("172.20.10.2")], utun4: [at("100.128.0.1")] })).toEqual(["172.20.10.2:8791"]);
  });

  it.each([
    ["127.0.0.1", true], ["10.1.2.3", true], ["172.16.0.1", true], ["172.31.255.255", true], ["192.168.0.9", true], ["169.254.3.4", true], ["100.64.0.1", true], ["100.127.255.254", true],
    ["::1", true], ["fd7a:115c:a1e0::1", true], ["fe80::1%en0", true], ["::ffff:192.168.1.5", true],
    ["203.0.113.5", false], ["172.32.0.1", false], ["100.128.0.1", false], ["2606:4700::1111", false], ["::ffff:203.0.113.5", false], ["", false], ["studio.local", false],
  ])("knows whether %s is close by: %s", (address, close) => expect(isNearby(address)).toBe(close));

  it("takes no address that a phone can't open", () => {
    const long = "a".repeat(64);
    for (const address of ["studio:0", "studio:65536", "studio:90000", "wss://studio.example.com:90000/channel", "wss://studio.example.com:0", "a..b:1", ".a:1", "..:1", long + ":1", "wss://" + long + ".com", "wss://..", ("a".repeat(60) + ".").repeat(5) + "com:1"])
      expect(socketURL(address), address).toBeUndefined();
    for (const address of ["studio:1", "studio:65535", "a".repeat(63) + ":1", "wss://studio.example.com:65535/channel", "studio.tail1234.ts.net.:8791"]) expect(socketURL(address), address).toBeDefined();
    const link = (at: string) => "ctxfile://pair?v=1&name=Studio&key=" + key + "&at=" + encodeURIComponent(at);
    // One bad address costs nothing but itself.
    expect(parsePairing(link("studio:90000,192.168.1.5:8791"))?.at).toEqual(["192.168.1.5:8791"]);
    expect(parsePairing(link("studio:90000"))).toBeUndefined();
  });

  it("keeps the key private and stable until it is renewed", () => {
    const folder = mkdtempSync(join(tmpdir(), "ctxfile-channel-"));
    const file = join(folder, "nested", "voice.key");
    const first = channelKey(file);
    expect(channelKey(file)).toBe(first);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(channelKey(file, true)).not.toBe(first);
    expect(readFileSync(file, "utf8").trim()).toHaveLength(43);
    rmSync(folder, { recursive: true });
  });
});

describe("a station that phones find again", () => {
  let folder: string;
  let file: string;
  const kits: ReturnType<typeof stationKit>[] = [];
  const channels: Channel[] = [];
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "ctxfile-channel-"));
    file = join(folder, "voice.key");
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    for (const kit of kits.splice(0)) kit.station.close();
    for (const channel of channels.splice(0)) await channel.close();
    rmSync(folder, { recursive: true, force: true });
  });
  const open = async (options: Partial<Parameters<typeof openChannel>[1]> = {}) => {
    const kit = stationKit();
    kits.push(kit);
    const channel = await openChannel(kit.station, { key: channelKey(file), keyFile: file, name: "Studio", port: 0, look: 30, interfaces: () => ({ en0: [at("192.168.1.5")] }), ...options });
    channels.push(channel);
    return { ...kit, channel };
  };

  it("drops a lost phone everywhere once the code is replaced in one place", async () => {
    const changed = vi.fn<(link?: string) => void>();
    const [app, other] = [await open(), await open({ changed })];
    const old = channelKey(file);
    const lost = connect(other.channel.port, { key: old });
    await vi.waitFor(() => expect(lost.find("welcome")).toBeDefined());

    // What the app does when its user replaces the code.
    await app.channel.close();
    const fresh = channelKey(file, true);
    await vi.waitFor(() => expect(lost.closed).toBeDefined());
    await vi.waitFor(() => expect(other.station.view().screens).toEqual([]));
    const again = connect(other.channel.port, { key: old });
    await vi.waitFor(() => expect(again.closed).toBe(4401));
    expect(changed).toHaveBeenCalledExactlyOnceWith(other.channel.link);
    expect(parsePairing(other.channel.link ?? "")?.key).toBe(fresh);
    const right = connect(other.channel.port, { key: fresh });
    await vi.waitFor(() => expect(right.find("welcome")).toBeDefined());
  });

  it("takes no old code even before it had time to look", async () => {
    const { channel } = await open({ look: 60_000 });
    const old = channelKey(file);
    channelKey(file, true);
    const late = connect(channel.port, { key: old });
    await vi.waitFor(() => expect(late.closed).toBeDefined());
    expect(late.find("welcome")).toBeUndefined();
  });

  it("keeps its phones when the file is gone or can't be read", async () => {
    const { channel } = await open();
    const phone = connect(channel.port, { key: channelKey(file) });
    await vi.waitFor(() => expect(phone.find("welcome")).toBeDefined());
    writeFileSync(file, "half a ke");
    await new Promise((resolve) => setTimeout(resolve, 100));
    rmSync(file);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(phone.closed).toBeUndefined();
  });

  it("has a code only while phones can find it, and a new one on another network, with the same key", async () => {
    let interfaces: ReturnType<typeof networkInterfaces> = { lo0: [at("127.0.0.1", true)] };
    const changed = vi.fn<(link?: string) => void>();
    const { channel } = await open({ interfaces: () => interfaces, changed });
    expect(channel.link).toBeUndefined();
    interfaces = { ...interfaces, en0: [at("192.168.1.5")] };
    await vi.waitFor(() => expect(changed).toHaveBeenCalledOnce());
    const home = parsePairing(channel.link ?? "");
    expect(home).toMatchObject({ key: channelKey(file), at: ["192.168.1.5:" + channel.port] });
    interfaces = { ...interfaces, en0: [at("10.0.0.7")] };
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2));
    expect(parsePairing(changed.mock.lastCall?.[0] ?? "")).toEqual({ ...home, at: ["10.0.0.7:" + channel.port] });
    interfaces = { ...interfaces, en0: [at("203.0.113.5")] };
    await vi.waitFor(() => expect(changed).toHaveBeenLastCalledWith(undefined));
    // Nothing changed, so nothing is said.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(changed).toHaveBeenCalledTimes(3);
  });

  it("listens on private addresses only, unless it was told to be public", async () => {
    const listen = vi.spyOn(Server.prototype, "listen");
    const hosts = () => listen.mock.calls.map(([options]) => (options as unknown as { host?: string }).host);
    const interfaces = () => ({ lo0: [at("127.0.0.1", true)], en0: [at("203.0.113.5")] });
    const { channel } = await open({ interfaces });
    expect(hosts()).toEqual(["127.0.0.1"]);
    expect(channel.link).toBeUndefined();
    listen.mockClear();
    const shared = await open({ interfaces, publicURL: "studio.example.com:8791" });
    expect(hosts()).toEqual(["0.0.0.0"]);
    expect(parsePairing(shared.channel.link ?? "")?.at).toEqual(["studio.example.com:8791"]);
  });

  it("hangs up on anyone from outside these networks, unless it was told to be public", async () => {
    const [near, open_] = [await open(), await open({ publicURL: "studio.example.com:8791" })];
    const { emit } = Server.prototype;
    vi.spyOn(Server.prototype, "emit").mockImplementation(function (this: Server, event: string, ...values: unknown[]) {
      if (event === "connection") Object.defineProperty(values[0], "remoteAddress", { value: "203.0.113.9" });
      return Reflect.apply(emit, this, [event, ...values]) as boolean;
    } as typeof emit);
    const stranger = connect(near.channel.port, { key: channelKey(file) });
    stranger.socket.on("error", () => undefined);
    await vi.waitFor(() => expect(stranger.closed).toBeDefined());
    expect(stranger.wire).toEqual([]);
    const guest = connect(open_.channel.port, { key: channelKey(file) });
    await vi.waitFor(() => expect(guest.find("welcome")).toBeDefined());
  });

  it.each(["127.0.0.1", "0.0.0.0"])("says so when another app is using the port on %s", async (host) => {
    const other = createServer();
    other.listen(0, host);
    await once(other, "listening");
    const bound = other.address();
    if (!bound || typeof bound !== "object") throw new Error("No port");
    await expect(open({ port: bound.port })).rejects.toThrow();
    await new Promise((resolve) => other.close(resolve));
  });
});

describe("Mac link", () => {
  it("waits for its settings, then carries frames and audio over pipes", async () => {
    const kit = stationKit();
    const input = new PassThrough();
    const output = new PassThrough();
    const frames: LocalFrame[] = [];
    output.on("data", (data: Buffer) => {
      for (const line of data.toString().split("\n").filter(Boolean)) frames.push(JSON.parse(line) as LocalFrame);
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const configure = vi.fn<(value: Configuration) => void>();
    const renew = vi.fn();
    const link = serveLocal({ station: kit.station, input, output, configure, renew });
    const send = (value: unknown) => input.write((typeof value === "string" ? value : JSON.stringify(value)) + "\n");

    send({ type: "start" });
    send("garbage");
    send({ type: "configure", provider: "scripted", surprise: true });
    await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(2));
    expect(kit.voice.opened).toHaveLength(0);

    send({ type: "configure", provider: "scripted", key: "key" });
    send({ type: "renew" });
    send({ type: "start" });
    await vi.waitFor(() => expect(kit.voice.opened).toHaveLength(1));
    expect(configure).toHaveBeenCalledWith(expect.objectContaining({ edits: false, phone: false }));
    expect(renew).toHaveBeenCalledOnce();
    kit.voice.events.ready();
    send({ type: "audio", data: Buffer.from([1, 2]).toString("base64") });
    await vi.waitFor(() => expect(kit.voice.session.audio).toHaveBeenCalledWith(Buffer.from([1, 2])));
    kit.voice.events.audio(Buffer.from([3, 4]));
    await vi.waitFor(() => expect(frames).toContainEqual({ type: "audio", data: "AwQ=" }));
    input.end();
    await link.ended;
    kit.station.close();
    log.mockRestore();
  });
});

it("runs a whole spoken request from phone to Grok to an agent and back", async () => {
  const service = await realtimeServer();
  const kit = stationKit({ providers: { grok } });
  kit.station.configure({ provider: "grok", key: "test-key", endpoint: service.url });
  const channel = await openChannel(kit.station, { key, name: "Mac", port: 0, host: "127.0.0.1" });
  const phone = connect(channel.port);
  await vi.waitFor(() => expect(phone.find("welcome")).toBeDefined());
  phone.send({ type: "start" });
  await vi.waitFor(() => expect(phone.find("state")?.state.phase).toBe("listening"));

  phone.send(Buffer.alloc(4800, 1));
  await vi.waitFor(() => expect(service.received.some((item) => item.type === "input_audio_buffer.append")).toBe(true));
  service.send({ type: "input_audio_buffer.speech_started" });
  service.send({ type: "input_audio_buffer.speech_stopped" });
  service.send({ type: "conversation.item.input_audio_transcription.completed", transcript: "Hey Claude, name this app" });
  service.call("ask_agents", { agents: ["claude"], task: "Name this app", access: "answer" });
  await vi.waitFor(() => expect(kit.runs).toHaveLength(1));
  await vi.waitFor(() => expect(service.received.at(-1)?.type).toBe("response.create"));
  service.speak("Claude is on it.");
  await vi.waitFor(() => expect(phone.audio.length).toBeGreaterThan(0));
  await vi.waitFor(() => expect(phone.find("state")?.state.agents.find((agent) => agent.id === "claude")?.job).toBeDefined());

  kit.runs[0]?.finish({ text: "Call it Orbit" });
  await vi.waitFor(() => expect(JSON.stringify(service.received)).toContain("Call it Orbit"));
  service.speak("Claude suggests Orbit.");
  await vi.waitFor(() =>
    expect(phone.find("state")?.state).toMatchObject({
      jobs: [{ state: "done", excerpt: "Call it Orbit" }],
      lines: [{ text: "Hey Claude, name this app" }, { text: "Claude is on it." }, { text: "Claude suggests Orbit." }],
    }),
  );
  kit.station.close();
  await channel.close();
  await service.close();
});
