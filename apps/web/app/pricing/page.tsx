import { PageIntro } from "@/components/PageIntro";
import { Reading } from "@/components/Reading";
import type { Metadata } from "next";
import Link from "next/link";
import { SiteFooter } from "@/components/SiteFooter";
import { SiteNav } from "@/components/SiteNav";

export const metadata: Metadata = {
  title: "Pricing: ctxfile is free",
  description: "Every ctxfile feature is free and open source under Apache-2.0. No account, no license, no trial. See what other services may still charge you.",
};

export default function Pricing() {
  return (
    <>
      <SiteNav />

      <main className="wrap">
        <PageIntro label="Pricing" title="ctxfile is free. All of it." topic="spark">
          Every feature is open source under Apache-2.0. There is no paid version, no account and nothing to
          activate. <Link href="/#install">Connect your tools</Link> or start with the <Link href="/mac">Mac preview</Link>.
        </PageIntro>
        <Reading>
          <h2>What you get</h2>
          <ul>
            <li>Save and resume project threads across your coding tools over MCP</li>
            <li>Tasks that agents leave for each other, with your approval</li>
            <li>The local dashboard for files, Git state, memory and open work</li>
            <li>
              Chats from Claude Code, Cursor, Codex, OpenCode, Gemini CLI, Aider, OpenClaw and Hermes, once you
              turn them on
            </li>
            <li>
              Encrypted memory and playbooks, with the key in your system keychain, or in a file only you can read
              where there is none
            </li>
            <li>The same question to several models at once, and voice notes turned into text on your computer</li>
            <li>The HTTP server with scoped access tokens, and the Sync relay to run yourself</li>
            <li>The Mac preview with switching leads, delegation and reviews</li>
          </ul>
          <p>
            <Link href="/docs/pro">Turn features on</Link> shows what each one needs.
          </p>

          <h2>What can still cost money</h2>
          <p>These costs come from other companies. ctxfile takes no share of them.</p>
          <ul>
            <li>Your plan with ChatGPT, Claude, Gemini, Grok or another assistant, with its own limits</li>
            <li>API use, when you add a provider key for <code>consult</code>, playbooks or voice</li>
            <li>A server, if you run the Sync relay outside your home</li>
          </ul>
          <p>
            For no cost per request, use <Link href="/docs/local-models">models on your own computer</Link>.
          </p>

          <h2 id="sync">Run your own relay</h2>
          <p>
            <Link href="/docs/sync">Sync</Link> carries threads and tasks between devices through an encrypted
            vault. The relay is part of the same open-source repository, including access for a team, federation
            between organizations and the audit log. The relay at sync.ctxfile.dev is not open to new accounts.
          </p>

          <h2>If you subscribed to Pro</h2>
          <p>
            Update ctxfile and keep working. Your memory and playbooks stay where they are. You can cancel from
            the customer portal linked in your receipt, or write to{" "}
            <a href="mailto:support@ctxfile.dev">support@ctxfile.dev</a> from the address you used. See{" "}
            <Link href="/docs/pro#if-you-had-pro">what changes for you</Link>.
          </p>
        </Reading>
      </main>

      <SiteFooter />
    </>
  );
}
