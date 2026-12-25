import type { Metadata } from "next";
import Link from "next/link";
import { CopyCommand } from "@/components/CopyCommand";
import { PageIntro } from "@/components/PageIntro";
import { Reading } from "@/components/Reading";
import { SiteFooter } from "@/components/SiteFooter";
import { SiteNav } from "@/components/SiteNav";

// The former checkout sent buyers here, and old emails still link to it. It is
// not in the sitemap: nobody else has a use for it.
export const metadata: Metadata = {
  title: "Set up ctxfile",
  description: "ctxfile is free now, with every former Pro feature built in. Install it and check what an earlier Pro installation left behind.",
  robots: { index: false },
};

export default function Welcome() {
  return (
    <>
      <SiteNav />

      <main className="wrap">
        <PageIntro label="Set up" title="You have everything" topic="check">
          ctxfile is free, and all former Pro features are built in. You don&apos;t need the code from your email.
        </PageIntro>
        <Reading>
          <h2>1. Install ctxfile</h2>
          <p>You need Node.js 20 or newer, or 22 on Windows.</p>
          <CopyCommand command="npm install -g ctxfile@latest" />
          <p>Restart your AI tools afterwards.</p>
          <h2>2. Turn on what you want</h2>
          <p>
            Memory works right away. Session history, consult, playbooks and voice notes each need one step. See{" "}
            <Link href="/docs/pro">Turn features on</Link>.
          </p>
          <h2>3. Look at what Pro left behind</h2>
          <CopyCommand command="ctxfile cleanup" label="Copy cleanup command" />
          <p>
            It lists the old license files and removes them only with <code>--yes</code>. Your memory, playbooks
            and vault are never touched.
          </p>
          <h2>Your subscription</h2>
          <p>
            Cancel from the customer portal linked in your receipt, or write to{" "}
            <a href="mailto:support@ctxfile.dev">support@ctxfile.dev</a> from the address you used.
          </p>
        </Reading>
      </main>

      <SiteFooter />
    </>
  );
}
