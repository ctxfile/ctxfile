import type { Metadata } from "next";
import Link from "next/link";
import { CopyCommand } from "@/components/CopyCommand";
import { SiteFooter } from "@/components/SiteFooter";
import { SiteNav } from "@/components/SiteNav";

// Polar's checkout sends buyers here (the checkout link's Success URL). It is
// not in the sitemap: only someone who just subscribed has a use for it.
export const metadata: Metadata = {
  title: "Set up ctxfile Pro",
  description: "Install ctxfile, activate Pro with the code from your email, and check that it worked.",
  robots: { index: false },
};

export default function Welcome() {
  return (
    <>
      <div className="atmosphere" aria-hidden="true" />
      <SiteNav />

      <main className="wrap">
        <div className="pricing-head">
          <p className="eyebrow">ctxfile Pro</p>
          <h1>Thanks for subscribing</h1>
          <p>Your activation code is on its way by email from licenses@send.ctxfile.dev. Set Pro up once on each machine.</p>
        </div>
        <div className="docs-shell" style={{ gridTemplateColumns: "minmax(0, 1fr)" }}>
          <article className="prose">
            <h2>1. Install ctxfile</h2>
            <p>You need Node.js 20 or newer.</p>
            <CopyCommand command="npm install -g ctxfile@latest" />
            <h2>2. Activate Pro</h2>
            <CopyCommand command="ctxfile activate" label="Copy activate command" />
            <p>
              Paste the code from your email when it asks. The code stays hidden while ctxfile saves it, then
              downloads and installs Pro.
            </p>
            <h2>3. Check that it worked</h2>
            <CopyCommand command="ctxfile pro status" label="Copy status command" />
            <p>It should say that Pro is installed and active. Restart your AI tools to start using it.</p>
            <h2>Keep your code private</h2>
            <p>
              Anyone who has the code can use Pro on your subscription. It gives no access to your payment details,
              your files or your context.
            </p>
            <h2>No email yet?</h2>
            <p>
              Check your spam folder, then write to <a href="mailto:support@ctxfile.dev">support@ctxfile.dev</a> from
              the address you used at checkout. See <Link href="/docs/pro">the Pro guide</Link> for what is included.
            </p>
          </article>
        </div>
      </main>

      <SiteFooter />
    </>
  );
}
