import { Guide } from "@/components/Reading";
import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "What does ctxfile Pro add? Sessions, memory, consult, playbooks",
  description:
    "Add session connectors, encrypted memory, multi-model consult, playbooks and voice to the free local workspace.",
};

export default function Pro() {
  return (
    <Guide
      group="Pro & Sync"
      title="Get started with Pro"
      topic="spark"
      summary={
        <>
          Pro is a separate extension for session connectors, encrypted memory, consult, playbooks and voice. The local MCP server, project threads and Mac workspace do not require Pro. Provider access and API charges are separate.
        </>
      }
    >
      <h2>What Pro adds</h2>
      <h3>Session connectors</h3>
      <p>
        Digests of your recent sessions from eight tools (Claude Code, Cursor, Codex CLI, OpenCode, Gemini CLI,
        Aider, OpenClaw, and Hermes Agent) flow into the snapshot automatically, so a fresh agent picks up
        where the previous one left off, even when that was a different tool entirely. Best-effort, read-only,
        reads a copy; see <Link href="/docs/connectors">Connectors</Link> for exactly what each one reads.
      </p>
      <p>
        You can also ask a compatible agent to save a summary with <code>ingest_context</code>. This{" "}
        <Link href="/docs/ingest">manual workflow</Link> is available in the free server.
      </p>
      <h3>Encrypted memory</h3>
      <p>
        Cross-session memory your agents can write to and recall from, exposed as the <code>remember</code>,{" "}
        <code>recall</code>, and <code>forget</code> MCP tools. Content is AES-256-GCM encrypted at rest under{" "}
        <code>~/.ctxfile/</code>, the key lives in your OS keychain, and every entry carries provenance: what
        wrote it, when, from what source. The dashboard&apos;s Memory view lists and deletes entries.
      </p>
      <h3>Playbooks</h3>
      <p>
        Reusable prompts <em>distilled by an AI from your own sessions</em>: ask any agent to{" "}
        <code>distill_playbook</code> from a thread and the method you already proved becomes a prompt you
        can run anywhere, stored encrypted with provenance and served as native MCP prompts. See{" "}
        <Link href="/docs/playbooks">Playbooks</Link>.
      </p>
      <h3>Multi-provider consult</h3>
      <p>
        The <code>consult</code> tool asks the same question to several models at once (Anthropic, OpenRouter,
        any OpenAI-compatible endpoint, or local Ollama) over your live project context, and streams their
        answers side by side. Providers come from your <code>consult.providers</code> config; API keys are read
        from env vars you name, never stored.
      </p>
      <p>
        The fastest way to a real multi-model panel is <strong>OpenRouter</strong>: one key, hundreds of models.
        List several <code>openrouter</code> entries with different model slugs and consult diffs them all:
      </p>
      <pre>
        <code>{`"consult": {
  "providers": [
    { "type": "openrouter", "model": "anthropic/claude-sonnet-5" },
    { "type": "openrouter", "model": "openai/gpt-5.2" },
    { "type": "openrouter", "model": "google/gemini-2.5-pro" }
  ]
}`}</code>
      </pre>
      <p>
        Export <code>OPENROUTER_API_KEY</code> in your shell and that is the whole setup. A local{" "}
        <code>ollama</code> entry alongside keeps a fully on-machine voice in the panel.
      </p>
      <h3>Voice notes</h3>
      <p>
        The <code>transcribe_voice</code> tool runs whisper.cpp entirely on your machine, with a vocabulary
        built from your repo. Say the function name, get the function name, not a phonetic guess.
      </p>
      <p>
        The exact tool registrations, feature gating, and schemas are on{" "}
        <Link href="/docs/mcp">MCP surface</Link>.
      </p>

      <h2 id="install">Install Pro</h2>
      <p>
        After checkout you get an email with your activation code. On each machine (Node.js 20 or newer):
      </p>
      <pre>
        <code>{`npm install -g ctxfile@latest
ctxfile activate`}</code>
      </pre>
      <p>
        Paste the code when <code>activate</code> asks for it. It stays hidden and out of your shell history.
        The command then stores the code, downloads Pro, checks that ctxfile signed it, and installs it with
        npm into <code>~/.ctxfile/pro</code>. Restart your AI tools and the Pro tools appear.{" "}
        <code>ctxfile pro install</code> fetches the latest version later, and <code>ctxfile pro status</code>{" "}
        shows what you have.
      </p>

      <h2>Licensing</h2>
      <p>
        Your license is an Ed25519-signed key, verified locally against a public key embedded in Pro. While your
        subscription is active, Pro renews it by sending your activation code to our license server when it
        starts. That and downloading Pro are the only times it contacts us, and{" "}
        <strong>your code, files, and context are never sent</strong>. Offline, Pro keeps working on the last
        license, with a 14-day grace period after it expires.
      </p>

      <h2>Purchase and billing</h2>
      <p>
        Checkout, receipts, and cancellation are handled by Polar as merchant of record. Cancel any time from
        Polar&apos;s customer portal; your data stays on your machine because it never left. See{" "}
        <Link href="/pricing">Pricing</Link>.
      </p>
    </Guide>
  );
}
