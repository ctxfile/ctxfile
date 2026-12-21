import Link from "next/link";
import { CopyCommand } from "@/components/CopyCommand";
import { HandoffDemo } from "@/components/HandoffDemo";
import { HeroSetup } from "@/components/HeroSetup";
import { Icon } from "@/components/Icons";
import { SiteFooter } from "@/components/SiteFooter";
import { SiteNav } from "@/components/SiteNav";
import { DEMO_COMMAND } from "@/lib/handoff";
import { toJsonLd } from "@/lib/jsonld";
import "./home.css";

const FAQ = [
  {
    q: "How is this different from AGENTS.md or CLAUDE.md?",
    a: "Keep your project rules in those files. A thread records what changed during a session, why you made a decision and what still needs work. Your next agent can also check the latest Git state and project files.",
  },
  {
    q: "Does ctxfile read my entire chat history?",
    a: "By default, you ask your agent to save a summary. You can opt in to automatic checkpoints with ctxfile init. Pro adds connectors that read supported tools’ local session histories.",
  },
  {
    q: "What leaves my computer?",
    a: "The local server makes no network requests by default. Your coding tool can send retrieved context to its model provider. Installing packages uses npm. Sync, network connectors and product telemetry are optional.",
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
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: faqSchema }} />
      <div className="atmosphere" aria-hidden="true" />
      <SiteNav />
      <main className="home">
        <div className="wrap introduction">
          <div className="intro-copy">
            <h1>Switch agents.<br />Keep the thread.</h1>
            <p>Start in Claude Code. Pick up in Codex or Cursor. ctxfile saves what you decided, why it matters and what to do next, right on your machine.</p>
            <div className="intro-actions">
              <a className="btn-primary" href="#install">Connect your tools <Icon name="arrow" /></a>
              <a className="btn-ghost" href="https://github.com/ctxfile/ctxfile"><Icon name="github" /> GitHub</a>
            </div>
            <p className="license">Free local MCP server · Apache 2.0 · No account</p>
          </div>
          <HandoffDemo />
        </div>

        <div className="wrap">
          <div className="demo-command">
            <div>
              <h2>Run the handoff in your terminal</h2>
              <p>Two simulated clients call the real MCP tools. No API keys or project files needed.</p>
            </div>
            <CopyCommand command={DEMO_COMMAND} label="Copy demo command"
              event={{ name: "Demo command copied", props: { from: "home" } }} />
          </div>
        </div>

        <HeroSetup />

        <section id="features" className="hairline">
          <div className="wrap split">
            <div>
              <h2>What travels with you?</h2>
              <p>Each thread keeps a record of who reported what. Open the sample dashboard to inspect a project snapshot.</p>
              <a className="btn-ghost" href="/demo/">Explore the dashboard <Icon name="arrow" /></a>
            </div>
            <dl className="feature-index">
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
              <p>Connect your tools, save threads and use the dashboard without a subscription.</p>
              <Link className="btn-ghost" href="/pricing">Compare plans <Icon name="arrow" /></Link>
            </div>
            <dl className="feature-index">
              <dt><Link href="/docs/pro">Pro · $12/month</Link></dt>
              <dd>Read supported session histories automatically, consult several models and reuse prompts from earlier work.</dd>
              <dt id="sync"><Link href="/docs/sync">Hosted Sync · $6/month</Link></dt>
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
