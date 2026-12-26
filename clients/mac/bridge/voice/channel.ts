import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { dirname } from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import { z } from "zod";
import { screenProof, SecureLink } from "../../shared/seal.js";
import { agentIDs, pairingLink, PROTOCOL, workKinds, type ScreenFrame, type StationFrame } from "../../shared/voice.js";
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

/** The key survives restarts so a phone stays paired. Replacing it unpairs every phone. */
export function channelKey(file: string, renew = false): string {
  if (!renew) {
    try {
      const saved = readFileSync(file, "utf8").trim();
      if (/^[\w-]{43}$/.test(saved)) return saved;
    } catch {
      // No key yet.
    }
  }
  const key = newKey();
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, key + "\n", { mode: 0o600 });
  return key;
}

/** Private network and Tailscale addresses, Wi-Fi first. A phone tries them all. */
export function addresses(port: number, interfaces = networkInterfaces()): string[] {
  const found = Object.entries(interfaces).flatMap(([name, list]) =>
    (list ?? [])
      .filter((item) => item.family === "IPv4" && !item.internal && !item.address.startsWith("169.254."))
      .map((item) => ({ name, address: item.address })),
  );
  const rank = ({ name }: { name: string }) => (/^(en|eth|wl)/.test(name) ? 0 : 1);
  return found
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, 8)
    .map(({ address }) => address + ":" + port);
}

export interface Channel {
  port: number;
  link: string;
  close: () => Promise<void>;
}

const LIMIT = { screens: 8, waiting: 8, failures: 10, window: 60_000, handshake: 5_000, payload: 256 * 1024 };

/** Lets phones join a station. Both sides prove they hold the pairing key, and everything after that is encrypted with it. */
export async function openChannel(
  station: Station,
  options: { key: string; name: string; port: number; host?: string; publicURL?: string; beat?: number },
): Promise<Channel> {
  const server = new WebSocketServer({
    port: options.port,
    host: options.host ?? "0.0.0.0",
    path: "/channel",
    maxPayload: LIMIT.payload,
  });
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  server.on("error", () => console.error("Phone channel error"));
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
      const frame = hello.safeParse(parse(text));
      if (!frame.success) failed(address);
      if (!frame.success || frame.data.version !== PROTOCOL) return socket.close(4400, "version");
      const { name, nonce: screenNonce } = frame.data;
      const greeting = { key: options.key, stationNonce, screenNonce };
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

  const bound = server.address();
  const port = bound && typeof bound === "object" ? bound.port : options.port;
  const at = [...(options.publicURL ? [options.publicURL] : []), ...addresses(port)];
  return {
    port,
    link: pairingLink({ name: options.name, key: options.key, at }),
    close: () =>
      new Promise((resolve) => {
        for (const client of server.clients) client.terminate();
        server.close(() => resolve());
      }),
  };
}
