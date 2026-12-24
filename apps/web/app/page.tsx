import { macRelease } from "@/lib/mac-release";
import Link from "next/link";
import { CopyCommand } from "@/components/CopyCommand";
import { HandoffDemo } from "@/components/HandoffDemo";
import { LeadReplay } from "@/components/LeadReplay";
import { HeroSetup } from "@/components/HeroSetup";
import { Icon } from "@/components/Icons";
import { SiteFooter } from "@/components/SiteFooter";
import { SiteNav } from "@/components/SiteNav";
import { DEMO_COMMAND } from "@/lib/handoff";
import { toJsonLd } from "@/lib/jsonld";
import "./home.css";

const FAQ = [
  {
    q: "Can I use my existing subscriptions?",
    a: "In the Mac preview, sign in through each provider’s own client. We verified a two-way handoff with ChatGPT through Codex and Gemini through Antigravity. Your plan determines access and limits. API billing is a separate choice.",
  },
  {
    q: "Will the task also appear in my provider’s chat history?",
    a: "A workspace turn runs through a provider client and may have no matching web chat. Check the ctxfile thread and expand Team replies to see who did what. Use Continue in for a linked ChatGPT or Claude Code desktop session. Completed text comes back automatically while your thread is open.",
  },
  {
    q: "Can the lead send my work to anyone?",
    a: "You choose the assistants the lead may consult. Review the names, context and request limit before starting. Tagging someone chooses the team for that turn. The app asks again before opening a coding session or posting a draft pull request.",
  },
  {
    q: "How is this different from AGENTS.md or CLAUDE.md?",
    a: "Keep your project rules in those files. A thread records what changed during a session, why you made a decision and what still needs work. Your next agent can also check the latest Git state and project files.",
  },
  {
    q: "Does ctxfile read my entire chat history?",
    a: "You choose which summaries to save to an MCP thread. The ctxfile init command teaches supported clients when to suggest or save checkpoints. Pro adds connectors that read supported tools’ local session histories.",
  },
  {
    q: "What leaves my computer?",
    a: "The local server makes no network requests by default. Your coding tool can send context to its model provider. In the Mac app, the selected lead and assistants receive the request and reviewed context. Installing packages uses npm. Sync, network connectors and product telemetry are optional.",
  },
  {
    q: "Will my teammates see my threads when they clone the repo?",
    a: "No. Threads live in a local database. You can explicitly export a project snapshot to .ctxfile/ and commit it. The default export excludes session digests and file contents.",
  },
  {
    q: "What if my second agent can’t find the thread?",
    a: "Open the same project directory in both tools. Restart their MCP connections and ask each to call get_context. Compare the project roots. Run npx -y ctxfile@latest threads in that folder to check the saved name.",
  },
];

const faqSchema = toJsonLd({
  "@context": "https://schema.org",
  "@type": "FAQPage",
  mainEntity: FAQ.map(({ q, a }) => ({
    "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a },
  })),
});

export default function Home() {
  const release = macRelease();
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: faqSchema }} />
      <div className="atmosphere" aria-hidden="true" />
      <SiteNav />
      <main className="home">
        <div className="wrap introduction">
          <div className="intro-copy">
            <h1>Switch agents.<br />Keep the thread.</h1>
            <p>Give ChatGPT the lead, ask Gemini to check the work, then switch roles. ctxfile carries your decisions into the next turn.</p>
            <div className="intro-actions">
              {release && <a className="btn-primary" href={release.url}>Download for Mac</a>}
              <a className={release ? "btn-ghost" : "btn-primary"} href="#install">Connect your tools <Icon name="arrow" /></a>
              {!release && <Link className="btn-ghost" href="/mac">Explore Mac preview</Link>}
            </div>
            <p className="license">{release ? <Link href="/mac">Apple silicon · macOS 14+ · Source and checksum</Link> :
              "Native Mac app in preview. Free MCP server for macOS, Windows and Linux."}</p>
          </div>
          <div>
            <LeadReplay />
            <Link className="replay-source" href="/blog/switching-leads-chatgpt-gemini">Read the test behind this replay <Icon name="arrow" size={16} /></Link>
          </div>
        </div>

        <section className="hairline">
          <div className="wrap split">
            <div>
              <h2>One project across your coding tools</h2>
              <p>Already working in an editor? Connect the free ctxfile server. Ask Claude Code to save a decision. Open the same folder in Codex or Cursor and pick up the next step.</p>
              <Link className="btn-ghost" href="/docs/threads">How threads work</Link>
            </div>
            <HandoffDemo />
          </div>
        </section>

        <HeroSetup />

        <div className="wrap">
          <div className="demo-command">
            <div>
              <h2>Try the terminal demo on 0.7.2+</h2>
              <p>Check your version first. Two simulated clients call the real MCP tools. No API keys or project files needed.</p>
            </div>
            <CopyCommand command={DEMO_COMMAND} label="Copy demo command"
              event={{ name: "Demo command copied", props: { from: "home" } }} />
          </div>
        </div>

        <section id="features" className="hairline">
          <div className="wrap split">
            <div>
              <h2>What travels with you?</h2>
              <p>Each thread keeps a record of who reported what. Open the sample dashboard to inspect a project snapshot.</p>
              <a className="btn-ghost" href="/demo/">Explore the dashboard <Icon name="arrow" /></a>
            </div>
            <dl className="feature-index">
              <dt><Link href="/docs/lead">Lead and team replies on Mac</Link></dt>
              <dd>Choose a lead or tag specific agents. Review each contribution alongside the final answer. Pin decisions you want future leads to see.</dd>
              <dt><Link href="/docs/threads">Decisions and open work</Link></dt>
              <dd>Save a short summary or a full handoff with files, pitfalls and a suggested starting prompt.</dd>
              <dt><Link href="/docs/mcp">Current project state</Link></dt>
              <dd>Check the plan, key files and Git changes against what the previous agent reported.</dd>
              <dt id="memory"><Link href="/docs/memory">Your preferences</Link></dt>
              <dd>Import memory from other assistants. Review instructions and identity details before agents use them.</dd>
              <dt><Link href="/docs/tasks">Tasks for another agent</Link></dt>
              <dd>Review and approve proposed work from the dashboard or CLI. Publishing, sending and spending require separate approval.</dd>
            </dl>
          </div>
        </section>

        <section className="hairline" id="pricing">
          <div className="wrap split">
            <div>
              <h2>Local handoffs are free.</h2>
              <p>Use the core and dashboard without a ctxfile account. The Mac preview also works without Pro. Model providers set their own usage limits and prices.</p>
              <Link className="btn-ghost" href="/pricing">Compare plans <Icon name="arrow" /></Link>
            </div>
            <dl className="feature-index">
              <dt><Link href="/docs/pro">Pro · $12/month</Link></dt>
              <dd>Read supported session histories automatically, consult several models and reuse prompts from earlier work.</dd>
              <dt id="sync"><Link href="/docs/sync">Hosted Sync · waitlist</Link></dt>
              <dd>Carry threads between devices. Standard mode supports hosted chat apps. Strict mode keeps decryption on your devices.</dd>
            </dl>
          </div>
        </section>

        <section className="hairline">
          <div className="wrap split">
            <div>
              <h2>Common questions</h2>
              <p>Have a setup problem? Tell us which tools and operating system you use. Leave out private code and credentials.</p>
              <a className="btn-ghost" href="https://github.com/ctxfile/ctxfile/issues/new?template=harness_report.yml">Report an issue</a>
            </div>
            <div className="faq-list">
              {FAQ.map(({ q, a }) => (
                <details className="faq-item" key={q}>
                  <summary><h3>{q}</h3><span className="faq-chevron"><Icon name="plus" size={14} /></span></summary>
                  <p className="faq-a">{a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
