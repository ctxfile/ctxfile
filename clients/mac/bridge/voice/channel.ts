import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { networkInterfaces } from "node:os";
import { dirname } from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import { z } from "zod";
import { screenProof, SecureLink } from "../../shared/seal.js";
import { agentIDs, pairingLink, PROTOCOL, workKinds, type ScreenFrame, type StationFrame } from "../../shared/voice.js";
import { addresses, isLoopback, openDoors, type Interfaces } from "./network.js";
import type { Station } from "./station.js";

export const commandFrame = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("start"), provider: z.string().max(40).optional() }),
  z.strictObject({ type: z.literal("stop") }),
  z.strictObject({ type: z.literal("mute"), on: z.boolean() }),
  z.strictObject({ type: z.literal("interrupt") }),
  z.strictObject({ type: z.literal("text"), text: z.string().max(6000), provider: z.string().max(40).optional() }),
  z.strictObject({ type: z.literal("cancel"), job: z.string().max(40) }),
  z.strictObject({ type: z.literal("finish"), job: z.string().max(40) }),
  z.strictObject({ type: z.literal("prefer"), kind: z.enum(workKinds), agent: z.enum([...agentIDs, "ask"]).optional() }),
  z.strictObject({ type: z.literal("name"), name: z.string().max(60) }),
  z.strictObject({ type: z.literal("setup"), on: z.boolean(), hears: z.boolean().optional() }),
  z.strictObject({ type: z.literal("answer"), request: z.string().max(40), allow: z.boolean() }),
  z.strictObject({ type: z.literal("called") }),
  z.strictObject({ type: z.literal("map") }),
]) satisfies z.ZodType<ScreenFrame>;

const hello = z.strictObject({
  type: z.literal("hello"),
  version: z.number().int(),
  kind: z.literal("phone"),
  name: z.string().trim().min(1).max(60),
  nonce: z.string().min(16).max(128),
  proof: z.string().regex(/^[0-9a-f]{64}$/),
}) satisfies z.ZodType<ScreenFrame>;

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return;
  }
}
export const newKey = () => randomBytes(32).toString("base64url");

function savedKey(file: string): string | undefined {
  try {
    const saved = readFileSync(file, "utf8").trim();
    return /^[\w-]{43}$/.test(saved) ? saved : undefined;
  } catch {
    // No key yet.
    return;
  }
}

/** The key survives restarts so a phone stays paired. Replacing it unpairs every phone, also from other stations that share the file. */
export function channelKey(file: string, renew = false): string {
  const saved = renew ? undefined : savedKey(file);
  if (saved) return saved;
  const key = newKey();
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  // In one step, because another station may be reading it.
  const next = file + "." + process.pid + ".new";
  writeFileSync(next, key + "\n", { mode: 0o600 });
  renameSync(next, file);
  return key;
}

export interface Channel {
  port: number;
  /** For the pairing code. There is none while phones have no way to reach this computer. */
  readonly link?: string;
  close: () => Promise<void>;
}

export interface ChannelOptions {
  key: string;
  /** Where the key is kept. Another station may replace it there. */
  keyFile?: string;
  name: string;
  port: number;
  /** Listens on this address alone. */
  host?: string;
  /** An extra address the user chose. With one, phones can connect from everywhere. */
  publicURL?: string;
  /** The link is another one now, because of a new key or another network. */
  changed?: (link?: string) => void;
  interfaces?: () => Interfaces;
  beat?: number;
  /** How often it looks for a new key and another network, in milliseconds. */
  look?: number;
}

const LIMIT = { screens: 8, waiting: 8, failures: 10, window: 60_000, handshake: 5_000, payload: 256 * 1024 };

/** Lets phones join a station. Both sides prove they hold the pairing key, and everything after that is encrypted with it. */
export async function openChannel(station: Station, options: ChannelOptions): Promise<Channel> {
  const { name, publicURL, keyFile, interfaces = networkInterfaces } = options;
  const server = new WebSocketServer({ noServer: true, path: "/channel", maxPayload: LIMIT.payload });
  const doors = await openDoors({
    port: options.port,
    host: options.host,
    everywhere: !!publicURL,
    interfaces,
    upgrade: (request: IncomingMessage, socket: Duplex, head: Buffer) =>
      server.handleUpgrade(request, socket, head, (client) => server.emit("connection", client, request)),
  });
  let { key } = options;
  /** Someone replaced the key, perhaps because a phone was lost. Whoever came in with the old one has to leave. */
  const renewed = () => {
    const saved = keyFile && savedKey(keyFile);
    if (!saved || saved === key) return false;
    key = saved;
    for (const client of server.clients) client.terminate();
    return true;
  };
  const failures = new Map<string, { count: number; until: number }>();
  /** Connections that haven't shown the key yet, by address and oldest first. */
  const waiting = new Map<string, Set<() => void>>();
  const paired = new Set<WebSocket>();
  let count = 0;

  const blocked = (address: string) => {
    const entry = failures.get(address);
    if (entry && entry.until < Date.now()) failures.delete(address);
    return (failures.get(address)?.count ?? 0) >= LIMIT.failures;
  };
  const failed = (address: string) => {
    // Through a tunnel everyone comes from this computer. One stranger would keep out every phone.
    if (publicURL && isLoopback(address)) return;
    if (failures.size > 1000) failures.clear();
    failures.set(address, { count: (failures.get(address)?.count ?? 0) + 1, until: Date.now() + LIMIT.window });
  };

  server.on("connection", (socket: WebSocket, request) => {
    const address = request.socket.remoteAddress ?? "unknown";
    socket.on("error", () => socket.terminate());
    if (blocked(address)) return socket.close(4429, "busy");

    const stationNonce = randomBytes(24).toString("base64url");
    let phone: { id: string; link: SecureLink; beat: () => void } | undefined;
    let alive = true;
    const line = waiting.get(address) ?? new Set();
    waiting.set(address, line);
    const settled = () => {
      clearTimeout(patience);
      line.delete(expire);
      if (!line.size && waiting.get(address) === line) waiting.delete(address);
    };
    const expire = () => {
      settled();
      failed(address);
      socket.close(4408, "handshake");
    };
    const patience = setTimeout(expire, LIMIT.handshake);
    line.add(expire);
    // Whoever has waited longest makes room, so nobody can keep a phone out by saying nothing.
    if (line.size > LIMIT.waiting) line.values().next().value?.();
    const beat = setInterval(() => {
      if (!alive) return socket.terminate();
      alive = false;
      socket.ping();
      // A phone can't see pings. Hearing nothing for a while tells it the computer has gone.
      phone?.beat();
    }, options.beat ?? 10_000);
    socket.on("pong", () => (alive = true));
    socket.on("close", () => {
      settled();
      clearInterval(beat);
      paired.delete(socket);
      if (phone) station.detach(phone.id);
    });

    const greet = (text: string) => {
      settled();
      if (renewed()) return;
      const frame = hello.safeParse(parse(text));
      if (!frame.success) failed(address);
      if (!frame.success || frame.data.version !== PROTOCOL) return socket.close(4400, "version");
      const { name, nonce: screenNonce } = frame.data;
      const greeting = { key, stationNonce, screenNonce };
      if (!timingSafeEqual(Buffer.from(frame.data.proof, "hex"), Buffer.from(screenProof(greeting, name), "hex"))) {
        failed(address);
        return socket.close(4401, "pairing");
      }
      if (paired.size >= LIMIT.screens) return socket.close(4429, "busy");
      paired.add(socket);
      const link = new SecureLink(greeting, "station");
      const id = "phone-" + ++count;
      const send = (value: StationFrame) => {
        if (socket.readyState === socket.OPEN) socket.send(link.seal(JSON.stringify(value)));
      };
      const audio = (chunk: Buffer) => {
        // A phone that cannot keep up should lose audio, not grow this process.
        if (socket.readyState === socket.OPEN && socket.bufferedAmount < 4_000_000) socket.send(link.seal(chunk));
      };
      phone = { id, link, beat: () => send({ type: "state", state: station.view() }) };
      send({ type: "welcome", id, now: Date.now(), state: station.attach({ id, kind: "phone", name, send, audio }) });
    };

    socket.on("message", (data, binary) => {
      alive = true;
      const bytes = Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data);
      if (!phone) return greet(binary ? "" : bytes.toString("utf8"));
      let content: string | Uint8Array;
      try {
        content = phone.link.open(bytes);
      } catch {
        // Something on the network changed, repeated or invented a message.
        return socket.close(4401, "pairing");
      }
      if (typeof content !== "string") {
        return station.hear(phone.id, Buffer.from(content.buffer, content.byteOffset, content.byteLength));
      }
      const frame = commandFrame.safeParse(parse(content));
      if (frame.success) station.handle(phone.id, frame.data);
    });
    socket.send(JSON.stringify({ type: "challenge", version: PROTOCOL, nonce: stationNonce } satisfies StationFrame));
  });

  const link = () => {
    const at = [...(publicURL ? [publicURL] : []), ...addresses(doors.port, interfaces())];
    return at.length ? pairingLink({ name, key, at }) : undefined;
  };
  let shown = link();
  let closed = false;
  const look = async () => {
    renewed();
    await doors.refresh();
    const now = link();
    if (closed || now === shown) return;
    shown = now;
    options.changed?.(now);
  };
  const watch = setInterval(() => void look().catch(() => console.error("Phone channel error")), options.look ?? 2_000);
  watch.unref();
  return {
    port: doors.port,
    get link() {
      return link();
    },
    close: () => {
      closed = true;
      clearInterval(watch);
      for (const client of server.clients) client.terminate();
      return doors.close();
    },
  };
}
