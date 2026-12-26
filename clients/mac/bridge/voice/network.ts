import { createServer, type Server } from "node:http";
import { BlockList, connect, isIP, isIPv6, type Socket } from "node:net";
import type { networkInterfaces } from "node:os";

export type Interfaces = ReturnType<typeof networkInterfaces>;

/** This computer, the network it is in, and Tailscale. Nobody on the internet has an address like these. */
const nearby = new BlockList();
for (const [network, bits] of [["127.0.0.0", 8], ["10.0.0.0", 8], ["172.16.0.0", 12], ["192.168.0.0", 16], ["169.254.0.0", 16], ["100.64.0.0", 10]] as const)
  nearby.addSubnet(network, bits, "ipv4");
for (const [network, bits] of [["::1", 128], ["fc00::", 7], ["fe80::", 10]] as const) nearby.addSubnet(network, bits, "ipv6");

export function isNearby(address = ""): boolean {
  const [plain = ""] = address.split("%");
  return isIP(plain) !== 0 && nearby.check(plain, isIPv6(plain) ? "ipv6" : "ipv4");
}

export const isLoopback = (address: string) => address.startsWith("127.") || address === "::1";

function own(interfaces: Interfaces) {
  return Object.entries(interfaces).flatMap(([name, list]) =>
    (list ?? []).filter(({ family, address }) => family === "IPv4" && isNearby(address)).map(({ address, internal }) => ({ name, address, internal })),
  );
}

/** Private network and Tailscale addresses, Wi-Fi first. A phone tries them all. */
export function addresses(port: number, interfaces: Interfaces): string[] {
  const rank = ({ name }: { name: string }) => (/^(en|eth|wl)/.test(name) ? 0 : 1);
  return own(interfaces)
    .filter(({ address, internal }) => !internal && !address.startsWith("169.254."))
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, 8)
    .map(({ address }) => address + ":" + port);
}

/** Whether something answers on this port already. The system would let both have it, and phones would reach either. */
const taken = (port: number) =>
  new Promise<boolean>((resolve) => {
    const probe = connect({ port, host: "127.0.0.1", timeout: 1_000 });
    const answer = (found: boolean) => {
      probe.destroy();
      resolve(found);
    };
    probe.on("connect", () => answer(true));
    probe.on("error", () => answer(false));
    probe.on("timeout", () => answer(false));
  });

const isGone = (error: unknown) => error instanceof Error && "code" in error && error.code === "EADDRNOTAVAIL";

export interface Doors {
  port: number;
  /** Follows this computer to the network it is in now. */
  refresh: () => Promise<void>;
  close: () => Promise<void>;
}

/**
 * Listens on this computer's private addresses, or on "host" alone. "everywhere" adds the public ones, and
 * lets anyone in who can reach them.
 */
export async function openDoors(options: {
  port: number;
  host?: string;
  everywhere: boolean;
  interfaces: () => Interfaces;
  upgrade: Parameters<Server["on"]>[1];
}): Promise<Doors> {
  const { host, everywhere, interfaces, upgrade } = options;
  const doors = new Map<string, Server>();
  let { port } = options;
  let closed = false;

  const wanted = () => {
    if (host) return [host];
    return everywhere ? ["0.0.0.0"] : [...new Set(["127.0.0.1", ...own(interfaces()).map(({ address }) => address)])];
  };
  const shut = (door: Server) => {
    door.closeAllConnections();
    return new Promise<void>((resolve) => void door.close(() => resolve()));
  };
  const open = async (address: string) => {
    const door = createServer((_request, response) => response.writeHead(426).end());
    door.on("connection", (socket: Socket) => {
      if (!everywhere && !(isNearby(socket.remoteAddress) && isNearby(socket.localAddress))) socket.destroy();
    });
    door.on("upgrade", upgrade);
    await new Promise<void>((resolve, reject) => {
      door.once("error", reject);
      door.listen({ port, host: address }, resolve);
    });
    door.on("error", () => console.error("Phone channel error"));
    const bound = door.address();
    if (bound && typeof bound === "object") port = bound.port;
    // It may have been closed meanwhile.
    if (closed) return shut(door);
    doors.set(address, door);
  };
  const openAll = async (failed: (error: unknown) => void) => {
    for (const address of wanted().filter((item) => !doors.has(item)))
      await open(address).catch((error: unknown) => {
        // The system lists an address a moment before and after it can be used.
        if (!isGone(error)) failed(error);
      });
  };
  const close = async () => {
    closed = true;
    await Promise.all([...doors.values()].map(shut));
  };

  if (port && (await taken(port))) throw new Error("The port is taken");
  const problems: unknown[] = [];
  await openAll((error) => problems.push(error));
  if (problems.length || !doors.size) {
    await close();
    throw problems[0] ?? new Error("There is no address to listen on");
  }
  let refreshing: Promise<void> | undefined;
  const refresh = async () => {
    const now = new Set(wanted());
    for (const [address, door] of doors) {
      if (now.has(address)) continue;
      doors.delete(address);
      void shut(door);
    }
    await openAll(() => console.error("Phone channel error"));
  };
  return {
    get port() {
      return port;
    },
    refresh: () => (refreshing ??= refresh().finally(() => (refreshing = undefined))),
    close,
  };
}
