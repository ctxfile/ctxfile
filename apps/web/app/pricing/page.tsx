import { CheckoutLink } from "@/components/CheckoutLink";
import type { Metadata } from "next";
import { SiteFooter } from "@/components/SiteFooter";
import { SiteNav } from "@/components/SiteNav";
import { SpotlightGrid } from "@/components/SpotlightGrid";

export const metadata: Metadata = {
  title: "Pricing: ctxfile",
  description: "Free open-source core. Pro at $12/month via Polar. Hosted Sync and Team are on a waitlist; the Sync relay is free to self-host.",
};

// Live Polar checkout link. It lists whatever products are active in Polar, so
// Sync and Pro+Sync must stay archived there while hosted Sync is a waitlist.
// Polar (merchant of record) hosts checkout, receipts, and subscription
// management. No auth on our side.
const POLAR_CHECKOUT_URL = "https://buy.polar.sh/polar_cl_vEMwjSGXNDEtTjVU0T1qaTwK9cathT7x6cuHF3GMrzx";

// Hosted Sync is not for sale until a purchase creates the buyer's vault.
const SYNC_WAITLIST_MAILTO = "mailto:hello@ctxfile.dev?subject=ctxfile%20Sync%20waitlist";

// The PRD §6.1 inquiry "form", zero-infrastructure edition: a mail template
// carrying the three qualification questions straight to the founder.
const ENTERPRISE_MAILTO =
  "mailto:hello@ctxfile.dev?subject=ctxfile%20Enterprise%3A%20federation%20inquiry&body=Name%3A%0D%0ACompany%3A%0D%0AWhat%20should%20your%20agents%20share%20(the%20use%20case)%3A%0D%0A";

export default function Pricing() {
  return (
    <>
      <div className="atmosphere" aria-hidden="true" />
      <SiteNav />

      <main className="wrap">
        <div className="pricing-head">
          <p className="eyebrow enter" style={{ animationDelay: "0ms" }}>
            Pricing
          </p>
          <h1 className="enter" style={{ animationDelay: "70ms" }}>
            Local handoffs are free.
          </h1>
          <p className="enter" style={{ animationDelay: "140ms" }}>
            The open-source MCP server and <a href="/mac">Mac preview</a> work without a ctxfile subscription. Your model plans, API usage and optional ctxfile services are billed separately.
          </p>
        </div>

        <SpotlightGrid className="tier-grid">
          <div className="tier spot">
            <h2>Free</h2>
            <p className="price">
              $0 <small>Apache-2.0</small>
            </p>
            <ul>
              <li>Save and resume project threads over MCP</li>
              <li>Review files, Git state and open work in the local dashboard</li>
              <li>Import memory and export redacted snapshots</li>
              <li>Connect Notion or Ollama when needed</li>
              <li>Mac preview with agent switching, delegation and tagged reviews</li>
              <li>Cross-agent tasks in core 0.7.0+</li>
            </ul>
            <a className="tier-cta" href="/#install">
              Connect your tools
            </a>
          </div>

          <div className="tier spot" data-tier="pro">
            <h2 style={{ color: "var(--pro)" }}>Pro</h2>
            <p className="price">
              $12 <small>/ month</small>
            </p>
            <ul>
              <li>Everything in Free</li>
              <li>Session connectors: Claude Code, Cursor, Codex, OpenCode, Gemini CLI, Aider, OpenClaw, Hermes</li>
              <li>Encrypted cross-session memory (AES-256-GCM, keychain)</li>
              <li>Compare provider answers through the Pro consult tool</li>
              <li>Playbooks: reusable prompts distilled from your sessions</li>
              <li>Voice notes with repo-aware vocabulary</li>
              <li>Scoped access tokens for the ctxfile serve HTTP server</li>
              <li>Works offline: signed license, 14-day grace</li>
            </ul>
            <CheckoutLink plan="Pro" href={POLAR_CHECKOUT_URL} />
          </div>

          <div className="tier spot" data-tier="sync" id="sync">
            <h2 style={{ color: "var(--sync)" }}>Sync</h2>
            <p className="price">
              Soon <small>waitlist</small>
            </p>
            <ul>
              <li>Encrypted vault for records you choose to sync</li>
              <li>Share selected records between your devices</li>
              <li>Standard vaults can serve authenticated remote MCP requests</li>
              <li>Web access depends on the client, plan and connector setup</li>
              <li>Strict vaults keep decryption on your devices</li>
              <li>Revocable per-client tokens, every grant auditable</li>
              <li>Available today if you self-host the relay, free</li>
            </ul>
            <a className="tier-cta" href={SYNC_WAITLIST_MAILTO}>
              Join the Sync waitlist
            </a>
          </div>

          <div className="tier spot">
            <h2>Team</h2>
            <p className="price">
              Soon <small>waitlist</small>
            </p>
            <ul>
              <li>Shared writable context across the team</li>
              <li>Per-agent write permissions</li>
              <li>Full audit trail on every write</li>
              <li>Sync project records across machines</li>
              <li>Self-host on your own infrastructure</li>
            </ul>
            <a className="tier-cta" href="mailto:hello@ctxfile.dev?subject=ctxfile%20Team">
              Talk to us
            </a>
          </div>
        </SpotlightGrid>

        <div className="tier-enterprise" id="enterprise">
          <div className="tier-ent-copy">
            <p className="tier-ent-eyebrow">Enterprise</p>
            <h2>Cross-org agent federation.</h2>
            <p>
              Discuss a self-hosted deployment for sharing specific project threads across organizations.
              Ask about access policies, revocable grants and audit requirements for your rollout.
            </p>
          </div>
          <div className="tier-ent-cta">
            <a className="tier-cta" href={ENTERPRISE_MAILTO}>
              Talk to us about federation
            </a>
            <a className="tier-ent-link" href="/security">
              Read the security overview
            </a>
          </div>
        </div>

        <p className="pricing-fineprint">
          Checkout, receipts, and subscription management are handled by Polar as merchant of record. Your license
          is a signed key verified on your machine; Pro contacts our license server only to renew it and to download
          Pro. Cancel any time from
          Polar&apos;s customer portal. Local storage is the default. Your agent may send context to its model provider. Sync
          uploads only what you choose, encrypted on your device first; Standard mode is encrypted at rest and in
          transit with zero plaintext persistence (not zero-knowledge, and we say so), Strict mode is true
          end-to-end. The relay is open source, and you can self-host it.
        </p>
      </main>

      <SiteFooter />
    </>
  );
}
