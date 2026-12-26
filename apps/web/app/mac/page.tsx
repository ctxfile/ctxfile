import { TopicArt } from "@/components/PageIntro";
import { MAC_SOURCE, macRelease } from "@/lib/mac-release";
import type { Metadata } from "next";
import Link from "next/link";
import { ClientMark, providers } from "@/components/ClientMarks";
import { LeadReplay } from "@/components/LeadReplay";
import { SiteNav } from "@/components/SiteNav";
import { SiteFooter } from "@/components/SiteFooter";
import "../home.css";

export const metadata: Metadata = {
  title: "ctxfile for Mac | One conversation across AI agents",
  description:
    "Switch between ChatGPT and Gemini, tag assistants for a second opinion and keep the same project context. Explore the Mac preview.",
};

export default function MacPreview() {
  const release = macRelease();
  return (
    <>
      <SiteNav />
      <main className="home mac-workspace">
        <div className="wrap introduction">
          <div className="intro-copy">
            <div className="intro-label">{release ? "Mac app" : "Mac preview"}</div>
            <h1>ctxfile for Mac</h1>
            <p>
              Pick a lead, bring in a second agent and switch roles mid-task. Your thread stays in one native Mac workspace, using the clients you sign in to.
            </p>
            <ul className="client-row" aria-label="Provider connections">
              {providers.map((name) => (
                <li key={name}>
                  <ClientMark name={name} />
                  {name}
                </li>
              ))}
            </ul>
            <div className="intro-actions">
              {release && (
                <a className="btn-primary" href={release.url}>
                  Download for Mac
                </a>
              )}
              <Link className={release ? "btn-ghost" : "btn-primary"} href="/docs/mac">
                Mac setup guide
              </Link>
              {!release && (
                <Link className="btn-ghost" href="/docs/providers">
                  Check my clients
                </Link>
              )}
            </div>
            <p className="license">
              {release ? release.tag : "Preview 0.3.0 · Public download pending"} · Apple silicon · macOS 14+.
              Free and open source.
            </p>
          </div>
          <div className="mac-window">
            <LeadReplay />
            <Link className="replay-source" href="/blog/switching-leads-chatgpt-gemini">
              How we tested the switch
            </Link>
          </div>
        </div>
        <section className="hairline mac-detail" id="install-mac">
          <div className="wrap split">
            <div>
              <TopicArt topic="panel" />
              <h2>{release ? "Install on your Mac" : "How installation will work"}</h2>
              <p>
                {release
                  ? "Use the disk image or build from the tagged source."
                  : "The code is public, so you can build the app today with Xcode 26 or newer and Node.js 24. A signed, notarized disk image isn’t available yet."}
              </p>
              {!release && (
                <div className="intro-actions">
                  <a className="btn-ghost" href={MAC_SOURCE}>
                    Build it from source
                  </a>
                </div>
              )}
              {release && (
                <>
                  <div className="intro-actions">
                    <a className="btn-ghost" href={release.source}>
                      Source code
                    </a>
                    <a className="btn-ghost" href={release.notes}>
                      Release notes
                    </a>
                  </div>
                  <p className="mac-checksum">
                    SHA-256 <code>{release.sha256}</code>
                  </p>
                </>
              )}
            </div>
            <dl className="feature-index">
              <dt>Open the disk image</dt>
              <dd>Drag ctxfile into Applications. The app includes the local server and Node runtime.</dd>
              <dt>Connect the clients you use</dt>
              <dd>
                Open ctxfile, go to Connections and install or sign in to each provider’s own client. See{" "}
                <Link href="/docs/providers">supported clients</Link>.
              </dd>
              <dt>Start a thread</dt>
              <dd>
                Choose a lead, allow an assistant and review your first request. You can enable encrypted
                local history to keep the thread after you quit.
              </dd>
            </dl>
          </div>
        </section>
        <section className="hairline mac-detail">
          <div className="wrap split">
            <div>
              <h2>How much help do you want?</h2>
              <p>
                Start with the clients you already use. Each provider controls your model access, limits and
                costs. Review who will see your context before a team request.
              </p>
              <Link href="/docs/lead" className="btn-ghost">
                Try the two-turn exercise
              </Link>
            </div>
            <dl className="feature-index">
              <dt>
                <Link href="/docs/mac#desktop">Continue in a desktop chat</Link>
              </dt>
              <dd>
                Review a task, open a linked local ChatGPT or Claude Code session, and bring completed text
                replies back to the same workspace thread. Claude support is experimental.
              </dd>
              <dt>Ask one agent</dt>
              <dd>
                Choose Direct and send a question. Change the agent for the next turn. Your project brief,
                pins and recent messages follow.
              </dd>
              <dt>Let the lead delegate</dt>
              <dd>
                Pick the assistants it may consult. The lead can answer alone, request a second opinion, or
                suggest a local action for you to review.
              </dd>
              <dt>Invite specific reviewers</dt>
              <dd>
                Type <strong>@Gemini @Claude</strong> with ChatGPT leading. The reviewers see each other’s
                first replies before the lead resolves disagreements. Expand Team replies to check their work.
              </dd>
              <dt>Compare API answers</dt>
              <dd>
                Choose API for independent responses to the same request. Keep optional keys in Keychain or
                configure a compatible local endpoint.
              </dd>
            </dl>
          </div>
        </section>
        <section className="hairline mac-detail">
          <div className="wrap split">
            <div>
              <h2>Bring the thread back to your editor</h2>
              <p>
                Follow a project thread in Shared context. Choose whether to save question and answer excerpts
                where your other MCP clients can resume them.
              </p>
            </div>
            <div>
              <p>
                Prefer working in your editor? Use the free MCP server with your existing tools on macOS,
                Linux or Windows. You can connect a second client to the same project without installing the
                Mac app.
              </p>
              <div className="intro-actions">
                <Link href="/docs/clients#manual" className="btn-primary">
                  Set up MCP
                </Link>
                <Link href="/docs/privacy" className="btn-ghost">
                  Review data sharing
                </Link>
              </div>
            </div>
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
