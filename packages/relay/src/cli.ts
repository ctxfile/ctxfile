import { readFileSync, writeFileSync } from "node:fs";
import { loadRelayConfig, type RelayConfigOverrides } from "./config.js";
import { redeemFederatedGrant } from "./federation.js";
import { createRelayContext, startRelay } from "./http.js";
import { newMasterKey } from "./keyring.js";
import { keyringStatus, retireKeyFile, rewrapAll } from "./keyring-admin.js";
import { relayGateStats } from "./stats.js";
import { DEVICE_SCOPES } from "./store.js";
import { VERSION } from "./version.js";

const USAGE = `ctxfile-relay v${VERSION} — the ctxfile relay / self-hosted hub

Usage: ctxfile-relay start [options]          Run the relay (default command)
       ctxfile-relay vaults                   List vaults on this hub
       ctxfile-relay vaults invite [--hours 24]
                                              Print a code that lets its holder create one vault
                                              (they set CTXFILE_VAULT_INVITE)
       ctxfile-relay vaults delete --vault <id> --confirm <id>
                                              Delete a vault and everything stored for it
       ctxfile-relay keyring new              Print a fresh master key (for CTXFILE_RELAY_MASTER_KEY)
       ctxfile-relay keyring status           Which key each stored wrap depends on (ids and counts)
       ctxfile-relay keyring rewrap           Move every wrap onto the current master key
       ctxfile-relay keyring retire-file      Delete relay-master.key once nothing depends on it
       ctxfile-relay tokens list [--vault <id>]
       ctxfile-relay tokens create --vault <id> --name <n> [--scopes s1,s2]
       ctxfile-relay tokens revoke --id <token-id>
       ctxfile-relay grants issue --vault <id> --thread <t> [--days 7] [--permission read|read+ingest]
       ctxfile-relay org show
       ctxfile-relay org trust --org <org-id> --key-file <pem>
       ctxfile-relay federation issue --vault <id> --thread <t> --audience <org-id> [--days 7]
       ctxfile-relay federation redeem --grant-file <f>|--grant <b64> --into <vault-id>
       ctxfile-relay audit tail [--vault <id>] [--limit 50]
       ctxfile-relay audit export [--out audit.jsonl]
       ctxfile-relay stats [--days 30]       Cross-vendor handoff counts (all vaults, counts only)

Options (start):
  --port <n>          Port (default 5959; env CTXFILE_RELAY_PORT)
  --host <h>          Bind address (default 127.0.0.1; env CTXFILE_RELAY_HOST)
  --data-dir <d>      State directory (default ~/.ctxfile-relay; env CTXFILE_RELAY_DATA)
  --org <id>          Org identity id (default org-local; env CTXFILE_RELAY_ORG)
  --registration <m>  closed|open (default closed: a new vault needs an invite;
                      open: anyone who reaches the relay can create one and keep
                      it; env CTXFILE_RELAY_REGISTRATION)

All state (SQLite, org identity) lives in the data dir: one folder to
volume-mount in Docker, one folder to back up. The master key that wraps
Standard vaults' data keys comes from CTXFILE_RELAY_MASTER_KEY when set (keep
it in your platform's secret store, off the volume); otherwise from
relay-master.key in the data dir. CTXFILE_RELAY_REQUIRE_SECRET_KEY=1 refuses
to start without the secret. Rotate: set the new key, move the old one to
CTXFILE_RELAY_MASTER_KEY_PREVIOUS, run 'keyring rewrap'.
`;

interface Flags {
  [key: string]: string | undefined;
}

function parseFlags(argv: string[]): Flags {
  const flags: Flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      process.stdout.write(USAGE);
      process.exit(0);
    }
    if (arg?.startsWith("--")) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) throw new Error(`${arg} requires a value`);
      flags[arg.slice(2)] = value;
      i += 1;
    }
  }
  return flags;
}

function overridesFrom(flags: Flags): RelayConfigOverrides {
  return {
    dataDir: flags["data-dir"],
    host: flags.host,
    port: flags.port !== undefined ? Number(flags.port) : undefined,
    orgId: flags.org,
    registration: flags.registration === "closed" ? "closed" : flags.registration === "open" ? "open" : undefined,
  };
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const command = argv[0] && !argv[0].startsWith("--") ? argv[0] : "start";
  const sub = argv[1] && !argv[1].startsWith("--") ? argv[1] : undefined;
  const flags = parseFlags(argv);
  if (command === "keyring" && sub === "new") {
    process.stdout.write(`${newMasterKey()}\n`);
    console.error("ctxfile-relay: a fresh 32-byte master key, printed once; set it as CTXFILE_RELAY_MASTER_KEY in your secret store");
    return;
  }
  const config = loadRelayConfig(overridesFrom(flags));
  const ctx = createRelayContext(config);

  if (command === "start") {
    const running = await startRelay(ctx);
    console.error(`ctxfile-relay v${VERSION} (org "${ctx.org.orgId}") on ${running.publicUrl}`);
    console.error(`  MCP endpoint: ${running.publicUrl}/mcp (bearer: vault or grant token)`);
    console.error(`  data dir: ${config.dataDir} · registration: ${config.registration} · keyring: ${ctx.keyring.name}`);
    if (config.registration === "closed" && ctx.db.listVaults().length === 0) {
      console.error("  no vault yet: 'ctxfile-relay vaults invite' (with the same data dir) prints a code for creating one");
    }
    console.error("  Standard vaults serve the MCP tools (context, threads, memory, tasks); strict vaults sync ciphertext only.");
    const shutdown = (): void => {
      void running.close().then(() => process.exit(0));
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
    return;
  }

  try {
    if (command === "vaults" && sub === "delete") {
      if (!flags.vault) throw new Error("vaults delete requires --vault <id>");
      if (flags.confirm !== flags.vault) throw new Error("vaults delete also requires --confirm <the same vault id>; deletion cannot be undone");
      const deleted = ctx.db.deleteVault(flags.vault, "cli");
      console.error(
        deleted
          ? `ctxfile-relay: vault ${flags.vault} deleted (blobs, key wraps, tokens, grants, push targets). Platform backups or volume snapshots taken earlier still hold its ciphertext until they expire.`
          : `ctxfile-relay: no vault ${flags.vault}`
      );
      return;
    }
    if (command === "keyring" && sub === "status") {
      process.stdout.write(`${JSON.stringify(keyringStatus(ctx.db, ctx.keyring), null, 2)}\n`);
      return;
    }
    if (command === "keyring" && sub === "rewrap") {
      const result = rewrapAll(ctx.db, ctx.keyring);
      console.error(
        `ctxfile-relay: re-wrapped ${result.rewrapped} key(s) under ${ctx.keyring.primary.id} (${ctx.keyring.primary.source})` +
          (result.unreadable > 0 ? `; ${result.unreadable} could not be opened with any loaded key` : "")
      );
      return;
    }
    if (command === "keyring" && sub === "retire-file") {
      const result = retireKeyFile(ctx.db, ctx.keyring, config.dataDir);
      if (!result.ok) throw new Error(result.error);
      console.error("ctxfile-relay: relay-master.key overwritten and deleted; the master key now lives only in your secret store");
      return;
    }
    if (command === "vaults" && sub === "invite") {
      const hours = Number(flags.hours ?? 24);
      if (!(hours >= 1 && hours <= 168)) throw new Error("--hours must be a number from 1 to 168");
      const invite = ctx.db.createVaultInvite(Date.now() + hours * 3_600_000);
      ctx.db.audit({ actor: "cli", action: "vault.invite", detail: { hours } });
      process.stdout.write(`${invite}\n`);
      console.error(
        `ctxfile-relay: this code creates one vault, within ${hours} hours. On the device: set CTXFILE_VAULT_INVITE to it, then run ctxfile vault create --relay <url> --name <name>`
      );
      return;
    }
    if (command === "vaults") {
      for (const vault of ctx.db.listVaults()) {
        process.stdout.write(`${vault.id}  "${vault.name}"  ${vault.mode}  created ${new Date(vault.created_at).toISOString()}\n`);
      }
      return;
    }
    if (command === "tokens" && sub === "list") {
      for (const t of ctx.db.listTokens(flags.vault)) {
        process.stdout.write(
          `${t.id}  vault=${t.vault_id}  "${t.name}"  ${t.kind}${t.grant_thread ? ` thread="${t.grant_thread}" ${t.grant_permission}` : ""}  ${
            t.revoked_at ? "REVOKED" : t.expires_at && Date.now() > t.expires_at ? "EXPIRED" : "active"
          }\n`
        );
      }
      return;
    }
    if (command === "tokens" && sub === "create") {
      if (!flags.vault || !flags.name) throw new Error("tokens create requires --vault and --name");
      const scopes = (flags.scopes ?? DEVICE_SCOPES.join(",")).split(",").map((s) => s.trim());
      const token = ctx.db.createToken(flags.vault, flags.name, scopes);
      ctx.db.audit({ vaultId: flags.vault, actor: "cli", action: "token.create", detail: { name: flags.name, scopes } });
      process.stdout.write(`${token}\n`);
      console.error("ctxfile-relay: token printed once above; store it in a password manager");
      return;
    }
    if (command === "tokens" && sub === "revoke") {
      if (!flags.id) throw new Error("tokens revoke requires --id");
      const revoked = ctx.db.revokeToken(flags.id);
      if (revoked) ctx.db.audit({ actor: "cli", action: "token.revoke", detail: { id: flags.id } });
      console.error(revoked ? "ctxfile-relay: token revoked" : "ctxfile-relay: no active token with that id");
      return;
    }
    if (command === "grants" && sub === "issue") {
      if (!flags.vault || !flags.thread) throw new Error("grants issue requires --vault and --thread");
      const permission = flags.permission === "read+ingest" ? "read+ingest" : "read";
      const days = Math.min(Math.max(Number(flags.days ?? 7), 1), 90);
      const token = ctx.db.createToken(flags.vault, `grant:${flags.thread}`, [], {
        kind: "grant",
        grantThread: flags.thread,
        grantPermission: permission,
        expiresAt: Date.now() + days * 86_400_000,
      });
      ctx.db.audit({ vaultId: flags.vault, actor: "cli", action: "grant.issue", detail: { thread: flags.thread, permission, days } });
      process.stdout.write(`${token}\n`);
      console.error(
        `ctxfile-relay: handoff grant for thread "${flags.thread}" (${permission}, ${days}d). Recipient adds ${ctx.publicUrl}/mcp with this bearer token.`
      );
      return;
    }
    if (command === "org" && sub === "show") {
      process.stdout.write(`org_id: ${ctx.org.orgId}\n${ctx.org.publicKeyPem}`);
      console.error("ctxfile-relay: hand the org_id and public key to partner hubs ('org trust' on their side)");
      return;
    }
    if (command === "org" && sub === "trust") {
      if (!flags.org || !flags["key-file"]) throw new Error("org trust requires --org and --key-file <pem>");
      ctx.db.trustOrg(flags.org, readFileSync(flags["key-file"], "utf8"));
      ctx.db.audit({ actor: "cli", action: "org.trust", detail: { org: flags.org } });
      console.error(`ctxfile-relay: org "${flags.org}" is now trusted for federation redemptions`);
      return;
    }
    if (command === "federation" && sub === "issue") {
      if (!flags.vault || !flags.thread || !flags.audience) {
        throw new Error("federation issue requires --vault, --thread, and --audience");
      }
      // Issue through the same code path HTTP uses, without the server: sign
      // and persist directly.
      const { randomUUID } = await import("node:crypto");
      const { signGrantDoc } = await import("./org.js");
      const doc = {
        gid: randomUUID(),
        issuer_org: ctx.org.orgId,
        issuer_url: flags.url ?? ctx.publicUrl,
        audience_org: flags.audience,
        vault_id: flags.vault,
        thread_title: flags.thread,
        permission: (flags.permission === "read+ingest" ? "read+ingest" : "read") as "read" | "read+ingest",
        exp: Date.now() + Math.min(Math.max(Number(flags.days ?? 7), 1), 90) * 86_400_000,
      };
      const sig = signGrantDoc(ctx.org, doc);
      ctx.db.saveFederationGrant({
        id: doc.gid,
        vault_id: doc.vault_id,
        thread_title: doc.thread_title,
        audience_org: doc.audience_org,
        permission: doc.permission,
        expires_at: doc.exp,
        doc_json: JSON.stringify(doc),
        sig_b64: sig,
      });
      ctx.db.audit({ vaultId: doc.vault_id, actor: "cli", action: "federation.issue", detail: { gid: doc.gid, audience: doc.audience_org }, orgId: ctx.org.orgId });
      process.stdout.write(`${Buffer.from(JSON.stringify({ doc, sig })).toString("base64url")}\n`);
      console.error(`ctxfile-relay: federation grant for "${doc.thread_title}" -> org "${doc.audience_org}" (expires ${new Date(doc.exp).toISOString()})`);
      return;
    }
    if (command === "federation" && sub === "redeem") {
      const grantB64 = flags.grant ?? (flags["grant-file"] ? readFileSync(flags["grant-file"], "utf8").trim() : undefined);
      if (!grantB64 || !flags.into) throw new Error("federation redeem requires --grant (or --grant-file) and --into <vault-id>");
      const result = await redeemFederatedGrant({ db: ctx.db, keyring: ctx.keyring, org: ctx.org, grantB64, targetVaultId: flags.into });
      console.error(
        `ctxfile-relay: imported thread "${result.thread}" (${result.imported} new or changed records) into vault ${flags.into}` +
          (result.skipped > 0 ? `; left out ${result.skipped} that are not part of this thread or cannot be read` : "")
      );
      return;
    }
    if (command === "stats") {
      const days = Math.min(Math.max(Number(flags.days ?? 30), 1), 365);
      process.stdout.write(`${JSON.stringify(relayGateStats(ctx.db, days), null, 2)}\n`);
      return;
    }
    if (command === "audit" && sub === "tail") {
      const rows = ctx.db.auditRows(flags.vault, Number(flags.limit ?? 50));
      for (const row of rows.reverse()) {
        process.stdout.write(`${new Date(row.ts).toISOString()}  ${row.vault_id ?? "-"}  ${row.actor}  ${row.action}  ${row.detail}\n`);
      }
      return;
    }
    if (command === "audit" && sub === "export") {
      const rows = ctx.db.auditRows(undefined, 1_000_000);
      const lines = rows
        .reverse()
        .map((row) => JSON.stringify({ ...row, ts_iso: new Date(row.ts).toISOString() }))
        .join("\n");
      const out = flags.out ?? "audit.jsonl";
      writeFileSync(out, `${lines}\n`, "utf8");
      console.error(`ctxfile-relay: exported ${rows.length} audit rows to ${out} (append-only source; ship to your SIEM)`);
      return;
    }
    throw new Error(`unknown command "${command}${sub ? ` ${sub}` : ""}" (see --help)`);
  } finally {
    ctx.db.close();
  }
}

/** Settles when the command is done, or the relay listens. */
export const finished = main().catch((error: unknown) => {
  console.error(`ctxfile-relay: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
