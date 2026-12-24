import { Guide } from "@/components/Reading";
import type { Metadata } from "next";
import { ClientMark } from "@/components/ClientMarks";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Provider sign-in and model settings",
  description:
    "Use ChatGPT, Gemini, Claude, Grok and Muse through their local clients or choose separate API connections in ctxfile for Mac.",
};

const providers = [
  ["ChatGPT", "Codex CLI", "codex login", "codex login status", "https://developers.openai.com/codex/auth/"],
  [
    "Gemini",
    "Antigravity CLI",
    "agy login",
    "agy login --status",
    "https://antigravity.google/docs/cli/reference/",
  ],
  [
    "Claude",
    "Claude Code",
    "claude auth login --claudeai",
    "claude auth status --json",
    "https://code.claude.com/docs/en/cli-reference",
  ],
  [
    "Grok",
    "Grok Build",
    "grok login --oauth",
    "Check plan in client",
    "https://docs.grok.com/build/cli/reference",
  ],
  ["Muse", "Muse Code", "muse login", "Check plan in client", "https://dev.meta.ai/docs/muse-code"],
] as const;

export default function Providers() {
  return (
    <Guide
      group="Mac preview"
      title="Sign in to your agents"
      topic="check"
      summary={
        <>
          Direct and Lead use installed clients by default. Sign in with a provider account that includes access
          to that client. An existing web chat session alone won’t connect it.
        </>
      }
    >
      <p>
        In the <Link href="/mac">Mac preview</Link>, open <strong>Connections</strong>. Use{" "}
        <strong>Get client</strong> if needed, then <strong>Sign in</strong> and finish in the provider’s own
        flow. When Terminal finishes, ctxfile checks the account automatically. If the status still looks
        out of date, choose <strong>Refresh</strong>. You can also sign in with the commands below.
      </p>
      <div className="table-scroll provider-table">
        <table>
          <thead>
            <tr>
              <th>Agent</th>
              <th>Client docs</th>
              <th>Sign in</th>
              <th>Check</th>
            </tr>
          </thead>
          <tbody>
            {providers.map(([agent, client, login, check, url]) => (
              <tr key={agent}>
                <th scope="row">
                  <span className="provider-name">
                    <ClientMark name={agent} />
                    {agent}
                  </span>
                </th>
                <td>
                  <a href={url}>{client}</a>
                </td>
                <td>
                  <span className="command-label" aria-hidden="true">
                    Sign in
                  </span>
                  <code>{login}</code>
                </td>
                <td>
                  <span className="command-label" aria-hidden="true">
                    Check
                  </span>
                  {check.startsWith("Check") ? check : <code>{check}</code>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>
        We verified <Link href="/blog/switching-leads-chatgpt-gemini">a two-way handoff</Link> with ChatGPT
        and Gemini. The other three integrations have separate adapter tests. Availability depends on the
        installed version, plan and workspace policy.
      </p>
      <h2 id="open">Open a provider on your Mac or the web</h2>
      <p>
        Choose <strong>Open</strong> in Connections or use the menu beside a provider under Web chats. Pick
        the installed Mac app, <strong>Open website</strong> for your browser, or{" "}
        <strong>Web chat in ctxfile</strong> for an isolated session. The menu lists the apps it detects,
        including Antigravity for Gemini and Grok Bot for Grok. You can open Claude even if Claude Code still
        needs a login.
      </p>
      <p>
        Check the workspace thread and expand <strong>Team replies</strong> for task results. Using a
        subscription doesn’t guarantee a matching entry in the provider’s chat history. The shortcuts never
        attach your workspace prompts or files.
      </p>
      <p>
        To continue a specific task and bring messages back, use{" "}
        <Link href="/docs/mac#desktop">Continue in</Link> from the workspace. It creates a linked local
        desktop session. The Open menu only launches the destination.
      </p>
      <h2>Choose a model</h2>
      <p>
        Open the gear for a client. Enter a model ID available to that account or choose{" "}
        <strong>Reset</strong> and save. Most clients use their default. Antigravity checks{" "}
        <code>agy models</code> and prefers an available Gemini medium variant. The Gemini CLI entry in{" "}
        <Link href="/docs/clients?tab=gemini#manual">MCP client setup</Link> configures a different tool.
      </p>
      <h2>Understand the status</h2>
      <ul>
        <li>
          <strong>Signed in</strong> means the client reported a compatible login. The provider still
          determines usage limits and model access.
        </li>
        <li>
          <strong>Sign in</strong> can also mean the CLI reported a different authentication method. For
          Codex, use ChatGPT sign-in. For Claude Code, use a first-party Claude account.
        </li>
        <li>
          <strong>Check plan</strong> means the app cannot verify billing. Confirm your Grok or{" "}
          <a href="https://dev.meta.ai/help/subscriptions/what-is-a-muse-code-subscription">
            Muse Code access
          </a>{" "}
          before sending.
        </li>
        <li>
          <strong>Install</strong> means the app couldn’t find the executable. Check the client’s installation
          location and refresh Connections. The app checks common Homebrew, user and NVM locations.
        </li>
      </ul>
      <h2 id="api">Use an API or local model</h2>
      <p>
        Expand <strong>Optional APIs and Ollama</strong>. Add an API key and model ID for a provider. The app
        stores the connection in Keychain. Select <strong>API</strong> to compare independent answers. For a
        local compatible server, add a custom endpoint such as <code>http://localhost:11434/v1</code> with an
        installed model.
      </p>
      <p>
        Enable <strong>Direct &amp; Lead</strong> for a named provider to use its API for this app session.
        API usage can cost extra. A failed CLI request does not automatically switch to an API. Check the
        recipients and billing notice before starting.
      </p>
      <p>
        Need a remote connection for a browser? See <Link href="/docs/webchat">web chat setup</Link>.
      </p>
    </Guide>
  );
}
