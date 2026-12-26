import { mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { KeyringSettings } from "./keyring.js";

/**
 * Relay configuration: environment first, flags override. Everything stateful
 * lives under one data directory so the whole hub is a single volume in
 * Docker and a single folder to back up when self-hosted.
 */

export interface RelayConfig {
  dataDir: string;
  host: string;
  port: number;
  /** How this hub introduces itself in federation grant documents. */
  orgId: string;
  /** "closed" (default): a new vault needs an invite from the operator.
      "open": anyone who reaches the relay may create one, and keeps it. */
  registration: "open" | "closed";
  /** Push to http:// targets (self-hosted LANs and tests only; default off). */
  pushAllowHttp: boolean;
  /** Push to private/loopback addresses (self-hosted LANs and tests only; default off). */
  pushAllowPrivate: boolean;
  /** Where the master key comes from (see keyring.ts). Never logged. */
  keyring: KeyringSettings;
}

export interface RelayConfigOverrides {
  dataDir?: string;
  host?: string;
  port?: number;
  orgId?: string;
  registration?: "open" | "closed";
  pushAllowHttp?: boolean;
  pushAllowPrivate?: boolean;
  keyring?: Partial<KeyringSettings>;
}

export const DEFAULT_RELAY_PORT = 5959;

/** The address others reach this relay at; grants name it. A relay on Fly knows its own when nothing is set. */
export function relayPublicUrl({ host, port }: Pick<RelayConfig, "host" | "port">, env: NodeJS.ProcessEnv = process.env): string {
  const url = env.CTXFILE_RELAY_PUBLIC_URL || (env.FLY_APP_NAME ? `https://${env.FLY_APP_NAME}.fly.dev` : `http://${host.includes(":") ? `[${host}]` : host}:${port}`);
  return url.replace(/\/+$/, "");
}

/** Who can open an address. A relay in a container or behind a proxy listens on
    every network ("0.0.0.0", "::"), which is no address anyone can open. */
export function reachOf(publicUrl: string): "others" | "this computer" | "unknown" {
  const hostname = URL.canParse(publicUrl) ? new URL(publicUrl).hostname : "";
  if (["", "0.0.0.0", "[::]"].includes(hostname)) return "unknown";
  return hostname === "localhost" || hostname === "[::1]" || hostname.startsWith("127.") ? "this computer" : "others";
}

export function loadRelayConfig(overrides: RelayConfigOverrides = {}, env: NodeJS.ProcessEnv = process.env): RelayConfig {
  const dataDir = path.resolve(
    overrides.dataDir ?? env.CTXFILE_RELAY_DATA ?? path.join(os.homedir(), ".ctxfile-relay")
  );
  mkdirSync(dataDir, { recursive: true });
  const portRaw = overrides.port ?? (env.CTXFILE_RELAY_PORT ? Number(env.CTXFILE_RELAY_PORT) : DEFAULT_RELAY_PORT);
  if (!Number.isInteger(portRaw) || portRaw < 0 || portRaw > 65_535) {
    throw new Error("relay port must be an integer between 0 and 65535");
  }
  const registration = overrides.registration ?? (env.CTXFILE_RELAY_REGISTRATION === "open" ? "open" : "closed");
  return {
    dataDir,
    host: overrides.host ?? env.CTXFILE_RELAY_HOST ?? "127.0.0.1",
    port: portRaw,
    orgId: overrides.orgId ?? env.CTXFILE_RELAY_ORG ?? "org-local",
    registration,
    pushAllowHttp: overrides.pushAllowHttp ?? env.CTXFILE_RELAY_PUSH_ALLOW_HTTP === "1",
    pushAllowPrivate: overrides.pushAllowPrivate ?? env.CTXFILE_RELAY_PUSH_ALLOW_PRIVATE === "1",
    keyring: {
      secret: overrides.keyring?.secret ?? (env.CTXFILE_RELAY_MASTER_KEY?.trim() || null),
      previous:
        overrides.keyring?.previous ??
        (env.CTXFILE_RELAY_MASTER_KEY_PREVIOUS ?? "")
          .split(",")
          .map((v) => v.trim())
          .filter((v) => v.length > 0),
      requireSecret: overrides.keyring?.requireSecret ?? env.CTXFILE_RELAY_REQUIRE_SECRET_KEY === "1",
    },
  };
}
