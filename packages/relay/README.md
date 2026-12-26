# @ctxfile/relay

The ctxfile relay: an always-on MCP endpoint over an encrypted vault. You run it yourself, for your own devices or for a team. One image, every feature, free under Apache-2.0.

The relay is open source on purpose: it is the component that momentarily holds plaintext in Standard mode, so it is the component you must be able to audit. See [ctxfile.dev/security](https://ctxfile.dev/security).

## What it does

- **Stores ciphertext.** Devices encrypt every record client-side (XChaCha20-Poly1305, keys derived via Argon2id) and sync blobs up under opaque ids. The datastore never contains plaintext, and blob names leak nothing.
- **Serves eleven ctxfile tools over Streamable HTTP**: the nine core tools (`get_context`, `save_session`, `continue_thread`, `list_threads`, `ingest_context`, `ingest_memory`, `post_task`, `list_tasks`, `update_task`) plus `search` and `fetch` for ChatGPT's data path, so any MCP-capable client surface — phone, web, chat app, another machine — can save and resume threads, and export its memory of the user into the vault (instructions and identity stay pending until approved on the user's own device; handoff grants and federation never see memory). Standard-mode vaults only: serve-time decryption happens in memory, per request, under a key wrapped by the keyring; nothing decrypted is persisted or logged.
- **Strict vaults are a wall:** the relay holds ciphertext it can never decrypt. Sync works; `/mcp` refuses; that refusal is the feature.
- **Cross-agent tasks:** on Standard vaults, ChatGPT, Claude.ai, Grok, and Perplexity can post and pick up [tasks](https://ctxfile.dev/docs/tasks) through `/mcp`. Tasks an agent posts are proposals; the user approves on their own device, and the approval (signed with that device's Ed25519 approval key) syncs back. Strict vaults refuse task tools. Handoff grants do not get task tools yet. Task blobs are compare-and-set: a `PUT` with `If-Match: "<version>"` or `If-None-Match: *` that no longer matches the stored version gets `409`, so two devices never both win a claim.
- **Push:** the relay wakes an agent the moment a task is approved for it. Targets are registered from a device (`ctxfile tasks target add --kind webhook|claude-code-routine ...`). Events `task.assigned` and `task.effect_decided`; the payload carries a summary (task id, thread, title, assignee, poster), never the task text. Webhooks are signed per [Standard Webhooks](https://www.standardwebhooks.com) (`webhook-id`, `webhook-timestamp`, `webhook-signature: v1,<base64 HMAC-SHA256>`), retried after 1 min, 5 min, 30 min, 2 h, and 12 h, then marked failed. HTTPS only; private and link-local addresses are refused after DNS lookup; 5 s timeout; 64 KB response cap. Push fires only for a task whose approval signature verifies against an approval key the vault's devices enrolled (`ctxfile sync` enrolls it); a proposal never wakes anything.
- **Handoff grants:** thread-scoped, read-only (or read+ingest), expiring, revocable bearer tokens — "take over my project while I'm out", enforced server-side.
- **Federation:** org identities (Ed25519), signed org-to-org grants, invite-only trusted-peer redemption, pull-model thread exchange between two hubs. An import adds to the granted thread and updates only what came from the same vault before; your own records, and what you changed or deleted since, stay as they are. No central server in the data path.
- **Append-only audit:** every vault event, blob push, MCP call, grant issue/redeem/denial (denials of grants this hub never signed up to 30 a minute for each address), with actor and org attribution. `audit export` emits JSONL for your SIEM.

## Run

Give every `ctxfile-relay` command the data folder the relay runs with (`--data-dir`, or `CTXFILE_RELAY_DATA`); in another one it finds no vaults.

```bash
node dist/cli.js start --data-dir ~/ctxfile-relay      # or: ctxfile-relay start
```

All state (SQLite, org identity) lives in the data dir: one folder to volume-mount, one folder to back up. The master key that wraps Standard vaults' data keys and push-target secrets comes from `CTXFILE_RELAY_MASTER_KEY` (32 bytes, base64 or hex; generate with `ctxfile-relay keyring new` or `openssl rand -base64 32`) when set; keep it in your platform's secret store so it is never on the volume or in its snapshots. Without it, the relay creates `relay-master.key` in the data dir (fine for a home server; back it up, and know a copy of the folder opens everything). `CTXFILE_RELAY_REQUIRE_SECRET_KEY=1` refuses to start without the secret (the hosted relay sets it). Rotation: set the new key, put the old one in `CTXFILE_RELAY_MASTER_KEY_PREVIOUS` (comma-separated), run `ctxfile-relay keyring rewrap`, then drop it; moving off a key file is `keyring rewrap` then `keyring retire-file`. `keyring status` shows which key every stored wrap depends on (ids and counts only). Defaults: `127.0.0.1:5959`, registration closed: a new vault needs an invite. `ctxfile-relay vaults invite` prints a code that creates one vault within 24 hours; whoever creates it sets `CTXFILE_VAULT_INVITE` to the code before `ctxfile vault create`. Environment: `CTXFILE_RELAY_DATA`, `CTXFILE_RELAY_HOST`, `CTXFILE_RELAY_PORT`, `CTXFILE_RELAY_ORG`, `CTXFILE_RELAY_REGISTRATION` (`open` lets anyone who reaches the relay create a vault and keep it, also after you close it again; only for a network where you trust everyone), `CTXFILE_RELAY_PUBLIC_URL` (the address others reach the relay at, which handoff grants name; on Fly it defaults to `https://<app name>.fly.dev`, otherwise to the host and port it listens on, unless that is every network). Self-hosted only, both off by default: `CTXFILE_RELAY_PUSH_ALLOW_HTTP=1` lets push reach `http://` targets and `CTXFILE_RELAY_PUSH_ALLOW_PRIVATE=1` lets it reach private and loopback addresses (for a hub and its webhook receiver on one LAN). Never set them on a public relay.

Docker (build from the repo root; the same image serves one person or a team):

```bash
docker build -f packages/relay/Dockerfile -t ctxfile-relay .
docker run -p 5959:5959 -v ctxfile-relay-data:/data \
  -e CTXFILE_RELAY_PUBLIC_URL=https://relay.example.com ctxfile-relay
```

`CTXFILE_RELAY_PUBLIC_URL` is the https address that your proxy serves the relay at. The container itself only knows that it listens on every network, so without it handoff grants come without an address and federation grants are refused.

Fly.io, from the repo root, after the steps at the top of `packages/relay/fly.toml` (your app name, its volume and secrets):

```bash
fly deploy . --config packages/relay/fly.toml --dockerfile packages/relay/Dockerfile -a "$APP"
```

## HTTP API

| Route | Auth | Purpose |
|---|---|---|
| `GET /healthz` | none | Liveness + org id |
| `POST /v1/vaults` | bearer (an invite; none when registration is open) | Create a vault: salt, KDF params, passphrase/recovery key wraps; returns vault id + device token. With an invite, a `request_id` (32 to 128 random letters or digits) lets the same client ask again when the answer never arrived: a new vault then takes the place of the unused one |
| `GET /v1/vaults/me` | bearer | Vault name, mode and salt; for a full device token (read + write) also the key wraps a new device needs to unlock |
| `POST /v1/vaults/enroll-key` | bearer (read + write) | Standard mode only: the data key, immediately wrapped by the keyring; another key than the enrolled one gets `409`, unless the relay can no longer open that one |
| `DELETE /v1/vaults/me` | bearer (read + write) and header `x-ctxfile-confirm-delete: <vault id>` | Deletes the vault and everything stored for it (blobs, key wraps, tokens, grants, approver keys, push targets), overwritten in place; `ctxfile vault delete` calls it. Operators: `ctxfile-relay vaults delete --vault <id> --confirm <id>` |
| `GET /v1/blobs`, `GET/PUT /v1/blobs/:id` | bearer (read/write) | Ciphertext sync; LWW versions enforced server-side too; compare-and-set on `PUT` with `If-Match` / `If-None-Match: *` (`409` on mismatch); 4 MB cap (other routes 512 KB), per-token rate limits |
| `POST /v1/grants`, `GET /v1/grants`, `POST /v1/grants/:id/revoke` | bearer (read to list, read + write to issue or revoke) | Handoff grants (Standard vaults); `mcp_url` is `null` when the relay does not know its public address |
| `POST /v1/federation/grants` | bearer (read + write) | Org-signed federation grant for an audience org |
| `POST /v1/federation/redeem` | signatures, not bearer | Trusted-peer redemption; every denial of a grant this hub signed is audited, any others up to 30 a minute for each address (then 429, no row) |
| `POST /v1/vaults/approver-keys`, `GET /v1/vaults/approver-keys` | bearer (write to enroll) | A device's Ed25519 approval public key; approvals only count (and only push) when they verify against an enrolled key |
| `POST /v1/push/targets`, `GET /v1/push/targets`, `DELETE /v1/push/targets/:id`, `POST /v1/push/targets/:id/test` | bearer (write; standard vaults) | Push targets: a webhook (the `whsec_` secret is returned once) or a Claude Code Routine (its token is stored wrapped by the keyring and never returned) |
| `GET /v1/push/outbox` | bearer | Recent push deliveries: event, task id, status, attempts (no content) |
| `GET /v1/audit` | bearer (read) | The vault's audit rows |
| `/mcp` | bearer (vault or grant token) | Streamable HTTP MCP; one session per client, session bound to its token, at most 20 for each token and 100 for each vault (the one idle the longest makes room) |

Tokens are stored as SHA-256 hashes and carry scopes (`read:context`, `write:sessions`, `read:tasks`, `write:tasks`). CLI: `vaults`, `vaults invite`, `tokens list|create|revoke`, `grants issue`, `org show|trust`, `federation issue|redeem`, `audit tail|export`, `stats`.

`stats` is for the operator: it prints aggregate cross-vendor resume counts from the audit log (how often a thread saved by one client is resumed by another), counts only. The `continue_thread` and `save_session` audit rows behind it now also record the client id; like before, they name the thread but carry no content. Task audit rows carry task ids and states only, never titles or text.

## Security model, in one paragraph

Clients encrypt before upload; the relay stores ciphertext under opaque ids; Standard-mode serving unwraps a per-vault data key through the `KeyProvider` seam (a master key from a platform secret, or a key file; a cloud or customer KMS for BYOK plugs into the same two-method interface but is not built yet), decrypts in memory (cached per vault for at most a minute, invalidated by any write, never written to disk), and discards; Strict mode never enrolls a key at all; no plaintext is ever written to logs (log lines carry ids and counts only); grants are least-privilege by default (single thread, read-only, 7-day expiry); federation is invite-only by exchanged org identity and every redemption, and every denial of a grant this hub signed, is an audit row. Production deployments terminate TLS in front (Fly edge, Caddy, nginx); hub-to-hub mTLS is on the deploy checklist.
