import { Guide } from "@/components/Reading";
import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Sync project threads across devices",
  description: "Set up an encrypted vault, choose Standard or Strict, and check whether a remote MCP client can access your saved context.",
};

export default function SyncDocs() {
  return (
    <Guide
      group="Features"
      title="Sync across devices"
      topic="switch"
      summary={
        <>
          Sync moves saved project records between devices through an encrypted vault. Switching leads in a Mac workspace works without Sync. Private web chats and local Mac history stay separate.
        </>
      }
    >
      <div className="callout">
        <p>
          Sync works on a relay you run yourself, and everything below describes that. The relay at{" "}
          <code>sync.ctxfile.dev</code> is not open to new accounts.
        </p>
      </div>
      <h2>Share a checkpoint across devices</h2>
      <ol>
        <li>Save a named MCP thread on the first machine. In the Mac app, follow the thread and enable saving replies if you want those excerpts included.</li>
        <li>Create a vault on your chosen relay. Keep the passphrase and recovery code safe. Run <code>ctxfile sync</code> from the project.</li>
        <li>Join the vault from a second device, sync and check <code>ctxfile threads</code>. Ask the connected agent to resume the saved thread. Sync again to bring its update back.</li>
      </ol>
      <div className="callout"><p>For a <Link href="/docs/webchat">hosted web assistant</Link>, check that its account and workspace support the authentication method your HTTPS relay offers. Standard vaults can serve remote MCP requests. Strict vaults require local decryption. A provider login alone does not grant access.</p></div>
      <p>
        <Link href="/docs/memory">Imported memory</Link> travels the same way. Global memory (about you) rides
        every vault this machine syncs; project memory rides its project&apos;s vault. A chat surface can export
        its memory into the vault with <code>ingest_memory</code>; you approve pending instructions on your own
        device and the approval syncs back. Handoff grants and federation never see memory.
      </p>
      <p>
        <Link href="/docs/tasks">Tasks</Link> require a compatible 0.7.0+ client and relay. Grok can leave a task for ChatGPT on a thread; you
        approve it on your own machine, and ChatGPT finds it in its inbox. Details below, under{" "}
        <a href="#tasks">Tasks through the vault</a>.
      </p>
      <h2>Choose a vault mode</h2>
      <p>
        The crux is where the MCP client runs. If it runs on hardware you control (Claude Code on your laptop,
        a self-hosted agent), it can decrypt locally. If it runs on someone else&apos;s servers (chatgpt.com,
        claude.ai), tool results must reach their edge as plaintext to feed the model. Pure zero-knowledge
        serving of hosted chat apps is impossible, and we will not pretend otherwise. So: two modes, chosen per
        vault.
      </p>
      <div className="table-scroll" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th>Mode</th>
              <th>How it works</th>
              <th>The trade</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Standard (default)</td>
              <td>
                Everything is encrypted on your device before upload (XChaCha20-Poly1305; keys derived from
                your passphrase via Argon2id). Storage holds ciphertext only. For a request from an authorized
                client, a worker decrypts in memory, answers over TLS, and discards; plaintext is never
                persisted or logged. The vault&apos;s data key is stored only wrapped (AES-256-GCM) under the
                relay&apos;s master key, and on the hosted relay that master key is a platform secret: it is
                never on the data volume or in its snapshots, so a copy of the disk holds nothing it can open.
              </td>
              <td>
                Encrypted at rest and in transit, zero plaintext persistence. <strong>Not zero-knowledge</strong>;
                the honest label, used everywhere.
              </td>
            </tr>
            <tr>
              <td>Strict</td>
              <td>
                True end-to-end: the relay stores ciphertext it can never decrypt. Only devices holding the
                passphrase-derived key can read.
              </td>
              <td>
                Works between your own ctxfile installs. Cannot serve chatgpt.com or claude.ai, because those
                clients cannot decrypt. You trade roaming for zero-knowledge.
              </td>
            </tr>
            <tr>
              <td>Self-hosted relay</td>
              <td>
                The relay ships as a Docker image (it is the same build as the Team hub). Run it on your own
                VPS or tailnet.
              </td>
              <td>
                Roaming still works, and the momentary plaintext happens on hardware you control. The relay is
                open source, so all of the above is verifiable rather than promised.
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p>
        One rule of thumb: <strong>Strict follows your hardware; Standard follows you everywhere.</strong> Key
        recovery is passphrase plus a printed recovery code; a Strict vault cannot be reset by us.{" "}
        <code>ctxfile vault delete</code> (on a terminal, after you type the vault&apos;s name) removes the vault
        from the relay for every device: its ciphertext, key wraps, tokens, grants, and push targets, overwritten
        in the database rather than just unlinked. Backups the hosting platform took earlier still hold the
        ciphertext until they expire (days, not months), and without the vault&apos;s keys it stays unreadable.
      </p>

      <h2>Auth and tokens</h2>
      <p>
        Today, and on the local HTTP door, the relay authenticates each client with a bearer token scoped to{" "}
        <code>read:context write:sessions</code> (plus <code>read:tasks write:tasks</code> for the task tools)
        for one vault, revocable and visible in the append-only audit view. Some hosted clients require OAuth and cannot use a bearer token alone. Choose the narrowest scope that works.
        see <Link href="/docs/mcp">MCP surface</Link>.
      </p>

      <h2>The local HTTP door</h2>
      <pre>{`ctxfile serve --port 4949            # Streamable HTTP on 127.0.0.1
# .ctxfile.json
{
  "serve": {
    "port": 4949,
    "host": "127.0.0.1",
    "tokens": [
      { "name": "tablet", "tokenEnv": "CTXFILE_TABLET_TOKEN", "scopes": ["read:context"] }
    ]
  }
}`}</pre>
      <p>
        Same engine, same nine tools, over HTTP. Loopback-only by default; binding beyond loopback requires
        bearer tokens (values live in env vars, never in the config file), and each MCP session is bound to
        the token that opened it. This is the same door the relay is built from. A host or tokens in{" "}
        <code>.ctxfile.json</code> need <code>ctxfile allow</code> once.
      </p>

      <h2>Run the whole loop yourself, today</h2>
      <pre>{`# 1. Start a relay (self-hosted hub; all state in one folder, which every
#    ctxfile-relay command needs to be given)
ctxfile-relay start --data-dir ~/ctxfile-relay

# 2. Create your encrypted vault and push this project. Only somebody with an
#    invite can put a vault on your relay; each invite makes one, within a day
export CTXFILE_VAULT_INVITE="$(ctxfile-relay vaults invite --data-dir ~/ctxfile-relay)"
export CTXFILE_VAULT_PASSPHRASE="a long passphrase"
ctxfile vault create --relay http://127.0.0.1:5959 --name me --mode standard
ctxfile sync

# 3. Point any MCP client on this computer at the vault (this is what a chat
#    app does, through the https address from step 4)
#    URL:    http://127.0.0.1:5959/mcp
#    Header: Authorization: Bearer <token from ~/.ctxfile/vault.json>

# 4. A second machine joins with the token + passphrase, then syncs. The relay
#    from step 1 answers only on its own computer, and the token opens the whole
#    vault, so never send it over plain http: first put an https reverse proxy
#    (Caddy, nginx) or a private tunnel in front of port 5959, and use its address
ctxfile vault join --relay https://relay.example.com --token <vault-token>
ctxfile sync

# 5. Lost the passphrase? Reset it with the printed recovery code (needs a
#    device token: run where you have vault.json, or set CTXFILE_VAULT_TOKEN)
export CTXFILE_VAULT_RECOVERY_CODE="ABCDE-FGHJK-..."   # the code shown at create
export CTXFILE_VAULT_PASSPHRASE="a new long passphrase"
ctxfile vault recover   # unwraps with the code, re-wraps, prints a fresh code

# 6. Done with it? Delete the vault on the relay for every device (asks you
#    to type its name; local data on this machine stays)
ctxfile vault delete

# Self-hosting for real: keep the relay's master key out of the data folder
export CTXFILE_RELAY_MASTER_KEY="$(ctxfile-relay keyring new)"   # store it in your secret manager
ctxfile-relay keyring status --data-dir ~/ctxfile-relay   # which key each stored wrap depends on`}</pre>
      <p>
        Standard mode serves the ctxfile tools from the vault (the nine core tools plus <code>search</code> and{" "}
        <code>fetch</code>); Strict mode makes step 3 refuse by design while step 4 keeps working. Handoff grants (<code>ctxfile-relay grants issue</code>), org-to-org federation
        (<code>ctxfile-relay federation issue/redeem</code>), and the append-only audit trail
        (<code>ctxfile-relay audit tail|export</code>) are documented in the relay package README.
      </p>

      <h2 id="tasks">Tasks through the vault</h2>
      <p>
        Tasks sync as their own encrypted record kind, like sessions and memory. Their state cannot converge by
        last-write-wins, because two devices must never both win a claim, so every task push is a
        compare-and-set: the device sends <code>If-Match: &quot;&lt;version&gt;&quot;</code> naming the relay
        version it last agreed with, or <code>If-None-Match: *</code> for a new task, and the relay answers{" "}
        <code>409</code> when its copy has moved on. The first device to push a claim wins. The losing device
        takes the relay&apos;s version, and <code>ctxfile sync</code> reports how many task changes lost a race.
      </p>
      <ul>
        <li>
          <strong>Chat apps.</strong> On Standard vaults the relay&apos;s <code>/mcp</code> serves{" "}
          <code>post_task</code>, <code>list_tasks</code>, and <code>update_task</code>, so ChatGPT, Claude.ai,
          Grok, and Perplexity can post and pick up tasks. Strict vaults refuse them, since the relay holds no
          key. Thread-scoped handoff grants do not get task tools.
        </li>
        <li>
          <strong>Approver keys.</strong> Approvals are signed on your device with its approval key.{" "}
          <code>ctxfile sync</code> enrolls that key&apos;s public half with the vault. The private half never
          leaves the device.
        </li>
        <li>
          <strong>Push.</strong> The relay is always on, so it can wake an agent the moment a task is approved
          for it: a Claude Code Routine or a signed webhook (n8n, Zapier, Make, Hermes, OpenClaw). It only does
          so for a task whose approval verifies against an enrolled key, and the payload carries a summary,
          never the task text. See <Link href="/docs/tasks#push">Push</Link>.
        </li>
        <li>
          <strong>Older devices.</strong> Devices on ctxfile 0.7 or later remember blobs of a kind they do not
          understand and stop downloading them on every sync. Older devices ignore task blobs, but download
          them again on every sync until they upgrade.
        </li>
      </ul>

      <h2>What the relay operator can count</h2>
      <p>
        The relay&apos;s append-only audit log records each MCP call with the client that made it. For{" "}
        <code>continue_thread</code>, that includes which client resumed the thread, so the operator of the
        hosted relay can count how often work saved in one vendor&apos;s app is picked up in another&apos;s.{" "}
        <code>ctxfile-relay stats</code> prints those counts in aggregate across vaults, and its output is counts
        only. The audit rows themselves name the thread, as they always have, but never carry content; task rows
        carry only task ids and states. On a relay you run yourself, you are the operator.
      </p>

      <h2>What never changes</h2>
      <ul>
        <li>ctxfile makes zero network calls by default; Sync is opt-in and loudly labeled.</li>
        <li>Sync pushes respect the same redaction profiles as everything else.</li>
        <li>Everything served carries provenance labels; ingested content stays quarantined as untrusted data.</li>
        <li>Your machine remains the source of truth; the vault is a replica, not a home.</li>
      </ul>
    </Guide>
  );
}
