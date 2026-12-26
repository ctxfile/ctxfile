import { Guide } from "@/components/Reading";
import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Turn on sessions, memory, consult, playbooks and voice",
  description:
    "Everything that used to be ctxfile Pro is free and built in. See what each feature needs before it works.",
};

export default function TurnFeaturesOn() {
  return (
    <Guide
      group="Features"
      title="Turn features on"
      topic="spark"
      summary={
        <>
          Everything that used to be Pro is part of ctxfile now, free and open source. Nothing reads your chats,
          sends your project or runs a program from a project&apos;s settings before you say so.
        </>
      }
    >
      <h2>See what is ready</h2>
      <p>
        Open <code>ctxfile ui</code> and look at Settings. Under Features, each one says whether it is ready,
        off, needs setup or needs your OK, and what to do next.
      </p>

      <h2>Session history</h2>
      <p>
        ctxfile can read the chats you had about a project in Claude Code, Cursor, Codex, OpenCode, Gemini CLI,
        Aider, OpenClaw and Hermes, so the next agent knows where the last one stopped. It is off until you turn
        it on:
      </p>
      <pre>
        <code>{`ctxfile sessions                       # which tools it may read here
ctxfile sessions on                    # all of them, for this project
ctxfile sessions on codex cursor       # these two, next to those that are on
ctxfile sessions off --everywhere      # stop, for every project without its own choice`}</code>
      </pre>
      <p>
        The Sessions page in the dashboard does the same. Only chats about this project are used, secrets are
        removed, and the originals are never changed. <Link href="/docs/connectors#sessions">Connectors</Link>{" "}
        lists what is read for each tool. You can also ask an agent to{" "}
        <Link href="/docs/ingest">save its own summary</Link>.
      </p>

      <h2>Encrypted memory</h2>
      <p>
        Your agents can use <code>remember</code>, <code>recall</code> and <code>forget</code> right away.
        Entries are encrypted with AES-256-GCM under <code>~/.ctxfile/</code>, and the key is in your system
        keychain, or in a file only you can read where there is none. Your computer may ask once whether ctxfile
        may use the keychain. The Memory page lists the newest 500
        entries of each agent and deletes an entry when you ask. Agents give their own name, and those that give
        none share the name <code>default</code>.
      </p>

      <h2 id="allow">Say yes to a project&apos;s settings</h2>
      <p>
        A project&apos;s <code>.ctxfile.json</code> can name model providers, a program for voice notes, Notion
        pages, note folders outside the project, another data folder, the usage ping, and who may connect to{" "}
        <code>ctxfile serve</code>. A project you cloned could name anything, so ctxfile shows you exactly what it
        asks for and waits:
      </p>
      <pre>
        <code>ctxfile allow</code>
      </pre>
      <p>
        Your answer is kept on your computer, never in the project, and ctxfile asks again when those settings
        change. Models on this computer that need no key work without it.
      </p>

      <h2>Consult</h2>
      <p>
        <code>consult</code> asks several models the same question about your project and shows the answers side
        by side. List them in <code>.ctxfile.json</code>. Keys are read from the environment variables you name
        and never stored. With OpenRouter, one key reaches many models:
      </p>
      <pre>
        <code>{`"consult": {
  "providers": [
    { "type": "openrouter", "model": "anthropic/claude-sonnet-5" },
    { "type": "openrouter", "model": "openai/gpt-5.2" },
    { "type": "ollama", "model": "qwen3:8b" }
  ]
}`}</code>
      </pre>
      <p>
        Set <code>OPENROUTER_API_KEY</code> in your shell, then run <code>ctxfile allow</code>. The providers
        bill you for what you use. The <code>ollama</code> entry stays on your computer.
      </p>

      <h2>Playbooks</h2>
      <p>
        <code>distill_playbook</code> turns saved sessions into a prompt you can use again. It asks the models
        listed for consult. See <Link href="/docs/playbooks">Playbooks</Link>.
      </p>

      <h2>Voice notes</h2>
      <p>
        <code>transcribe_voice</code> turns a recording into text on your computer and knows the names in your
        code. Install whisper.cpp, download one of its models, then set <code>voice.modelPath</code> and run{" "}
        <code>ctxfile allow</code>. ctxfile never runs a program that comes with the project.
      </p>

      <h2>If you had Pro</h2>
      <ul>
        <li>Update ctxfile. You need no code and no license, and there is nothing to install next to it.</li>
        <li>Your memory and playbooks open as before, with the same key.</li>
        <li>
          Session history was on by default in Pro. Now you choose, so run <code>ctxfile sessions on</code> once.
          Projects with model providers or a voice program need <code>ctxfile allow</code>.
        </li>
        <li>
          <code>ctxfile cleanup</code> lists the old license files, and <code>--yes</code> removes them.
        </li>
        <li>
          Cancel a running subscription from the customer portal linked in your receipt, or write to{" "}
          <a href="mailto:support@ctxfile.dev">support@ctxfile.dev</a>.
        </li>
      </ul>
    </Guide>
  );
}
