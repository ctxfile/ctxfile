import { Reading } from "@/components/Reading";
import { PageIntro } from "@/components/PageIntro";
import type { Metadata } from "next";
import Link from "next/link";
import { SiteFooter } from "@/components/SiteFooter";
import { SiteNav } from "@/components/SiteNav";

export const metadata: Metadata = {
  title: "Security overview: ctxfile",
  description:
    "Review local storage, provider access, sharing controls, Standard and Strict vaults, and self-hosting.",
};

export default function Security() {
  return (
    <>
      <SiteNav />

      <main className="wrap">
        <PageIntro label="Security overview" title="Where your context goes" topic="shield">
          Follow a project thread from your computer to a model provider. See what each agent can read, when it can act and what changes when you enable Sync.
        </PageIntro>
        <Reading>
          <h2>On your computer</h2>
          <p>The open-source server reads a configured project root. By default it serves local MCP requests over stdio without network calls. Sessions, tasks, memory and caches are separate from the source files. Protect your user account and disk. Enabling encrypted Mac history does not encrypt every local MCP record.</p>
          <p>The snapshot pipeline excludes common credential paths and redacts recognized secret patterns. Inspect the result. Private business details and unfamiliar tokens can still appear. Keep untrusted repositories and projects with different access policies separate.</p>
          <h2>When you send a request</h2>
          <p>An MCP client may send tool results to its provider. In <Link href="/docs/lead">Mac Lead mode</Link>, check the context preview and allowed assistants. Their clients can receive the selected context and one another’s contributions. The app stores optional API keys in Keychain. Provider login, retention and usage policies still apply.</p>
          <p>Opening an app or website does not transfer the workspace thread. Web uploads go straight to the selected site. If you save a reply to an MCP thread, other authorized clients with access to that project can read the saved copy.</p>
          <h2>Before an agent acts</h2>
          <p>Treat file content, imported memories, shared threads and model replies as untrusted input. Check suggestions against the original request. Review a coding handoff before a client edits files. Inspect the target repository and branch before creating a draft pull request on GitHub.</p>
          <h2>Across devices</h2>
          <ul>
            <li><strong>Strict vaults</strong> keep decryption on your devices. The relay stores encrypted content and cannot serve remote MCP reads. Protect the passphrase and recovery code.</li>
            <li><strong>Standard vaults</strong> store encrypted records and allow the relay to decrypt them for authorized requests. A hosted assistant receives readable tool results. Use HTTPS and restrict tokens to the required operations.</li>
            <li><strong>Self-hosting</strong> puts the relay on infrastructure you administer. Protect the master key, backups, access logs and TLS configuration. For a limited handoff, prefer a read-only grant to a single thread and revoke it when the work ends.</li>
          </ul>
          <p>Read about <Link href="/docs/privacy">data storage and network settings</Link>, <Link href="/docs/sync">vault modes</Link> and <Link href="/docs/threads">handoff grants</Link>. Review the <a href="https://github.com/ctxfile/ctxfile">server and relay source</a>.</p>
          <h2>Report a security issue</h2>
          <p>Email <a href="mailto:security@ctxfile.dev">security@ctxfile.dev</a> with the affected version and steps to reproduce. Remove tokens, recovery codes and personal data from examples.</p>
        </Reading>
      </main>

      <SiteFooter />
    </>
  );
}
