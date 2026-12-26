import { randomUUID } from "node:crypto";
import { reachOf } from "./config.js";
import { signGrantDoc, type FederationGrantDoc, type OrgIdentity } from "./org.js";
import type { RelayDb, VaultRow } from "./store.js";
import { storedThreadTitle } from "./vault-view.js";

/**
 * Issuing handoff and federation grants, the same way for the HTTP API and the
 * operator's commands. What nobody could use is refused before a token exists.
 */

/** A refusal in words for the person who asked. */
export class GrantRefused extends Error {}

export interface GrantRequest {
  thread: unknown;
  /** "read+ingest" lets the holder save; anything else is read-only. */
  permission?: unknown;
  /** 1 to 90; a week when not given. */
  days?: unknown;
}

interface GrantTerms {
  thread: string;
  permission: "read" | "read+ingest";
  days: number;
  expiresAt: number;
}

export interface HandoffGrant extends GrantTerms {
  token: string;
}

const DAY_MS = 86_400_000;
const PUBLIC_URL_ADVICE = "set CTXFILE_RELAY_PUBLIC_URL to the https address that others reach this relay at";

function termsOf(vault: VaultRow, request: GrantRequest): GrantTerms {
  if (vault.mode !== "standard") {
    throw new GrantRefused("sharing a thread needs a Standard vault: the relay cannot read a Strict one, so nobody could use the grant");
  }
  const thread = typeof request.thread === "string" ? storedThreadTitle(request.thread) : "";
  if (!thread) throw new GrantRefused("a grant requires thread (the thread title to share)");
  const days = daysOf(request.days ?? 7);
  return { thread, permission: request.permission === "read+ingest" ? "read+ingest" : "read", days, expiresAt: Date.now() + days * DAY_MS };
}

/** Refuses what is no number: stored as an expiry, it would mean "never". */
function daysOf(value: unknown): number {
  const days = typeof value === "string" ? Number(value) : value;
  if (typeof days !== "number" || Number.isNaN(days)) throw new GrantRefused("days must be a number from 1 to 90");
  return Math.min(Math.max(days, 1), 90);
}

/** `issuer` is who asked, for the audit log. */
export function issueHandoffGrant(db: RelayDb, vault: VaultRow, issuer: string, request: GrantRequest): HandoffGrant {
  const terms = termsOf(vault, request);
  const { thread, permission, days, expiresAt } = terms;
  const token = db.createToken(vault.id, `grant:${thread}`, [], { kind: "grant", grantThread: thread, grantPermission: permission, expiresAt });
  db.audit({ vaultId: vault.id, actor: issuer, action: "grant.issue", detail: { thread, permission, days } });
  return { token, ...terms };
}

export interface FederationRequest extends GrantRequest {
  audienceOrg: unknown;
  /** Where the partner's hub finds this one. */
  issuerUrl: string;
}

export function issueFederationGrant(
  { db, org }: { db: RelayDb; org: OrgIdentity },
  vault: VaultRow,
  issuer: string,
  request: FederationRequest
): { grantB64: string; doc: FederationGrantDoc } {
  const terms = termsOf(vault, request);
  if (typeof request.audienceOrg !== "string" || !request.audienceOrg) throw new GrantRefused("a federation grant requires thread and audience_org");
  if (reachOf(request.issuerUrl) === "unknown") {
    throw new GrantRefused(`a federation grant names this relay's address, which it does not know: ${PUBLIC_URL_ADVICE}`);
  }
  const doc: FederationGrantDoc = {
    gid: randomUUID(),
    issuer_org: org.orgId,
    issuer_url: request.issuerUrl.replace(/\/+$/, ""),
    audience_org: request.audienceOrg,
    vault_id: vault.id,
    thread_title: terms.thread,
    permission: terms.permission,
    exp: terms.expiresAt,
  };
  const sig = signGrantDoc(org, doc);
  db.saveFederationGrant({
    id: doc.gid,
    vault_id: vault.id,
    thread_title: doc.thread_title,
    audience_org: doc.audience_org,
    permission: doc.permission,
    expires_at: doc.exp,
    doc_json: JSON.stringify(doc),
    sig_b64: sig,
  });
  db.audit({ vaultId: vault.id, actor: issuer, action: "federation.issue", detail: { gid: doc.gid, audience: doc.audience_org, thread: doc.thread_title }, orgId: org.orgId });
  return { grantB64: Buffer.from(JSON.stringify({ doc, sig })).toString("base64url"), doc };
}

/** The /mcp address to hand out with a grant; null when the relay only knows that it listens everywhere. */
export function mcpUrlFor(publicUrl: string): string | null {
  return reachOf(publicUrl) === "unknown" ? null : `${publicUrl}/mcp`;
}

/** What to tell whoever passes a grant on. */
export function recipientAdvice(publicUrl: string): string {
  const url = mcpUrlFor(publicUrl);
  if (!url) return `Recipient adds this relay's address, with /mcp at the end, with this bearer token. To have it named here, ${PUBLIC_URL_ADVICE}.`;
  const advice = `Recipient adds ${url} with this bearer token.`;
  return reachOf(publicUrl) === "this computer" ? `${advice} That address works on this computer only; for others, ${PUBLIC_URL_ADVICE}.` : advice;
}
