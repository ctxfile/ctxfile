"use client";

import Link from "next/link";
import { useState } from "react";
import CLIENTS from "@/lib/clients.json";
import { CONNECT_COMMAND, RESUME_PROMPT, SAVE_PROMPT } from "@/lib/handoff";
import { CopyCommand } from "./CopyCommand";
import { Icon } from "./Icons";

type Client = (typeof CLIENTS)[number];

export function HeroSetup() {
  const [from, setFrom] = useState<Client>(CLIENTS[0]);
  const [to, setTo] = useState<Client>(CLIENTS[1]);
  const pair = from.id + " " + to.id;

  function picker(first: boolean) {
    const selected = first ? from : to;
    const other = first ? to : from;
    function select(id: string) {
      const choice = CLIENTS.find((client) => client.id === id);
      if (!choice) return;
      if (choice === other) (first ? setTo : setFrom)(selected);
      (first ? setFrom : setTo)(choice);
    }
    return (
      <label>
        {first ? "Start in" : "Continue in"}
        <select value={selected.id} onChange={(e) => select(e.target.value)}>
          {CLIENTS.map((client) => (
            <option key={client.id} value={client.id}>
              {client.name}
            </option>
          ))}
        </select>
      </label>
    );
  }

  return (
    <section id="install" className="hairline">
      <div className="wrap start-grid">
        <div>
          <h2>Connect two coding tools</h2>
          <p>Pick two tools you already use on this computer. Open the same project folder in both.</p>
          <div className="client-pair">
            {picker(true)}
            <Icon name="exchange" size={20} />
            {picker(false)}
          </div>
          <p className="compat">For ctxfile 0.6.0, register each client manually.</p>
          <div className="manual-links">
            {[from, to].map((client) => (
              <Link key={client.id} href={"/docs/clients?tab=" + client.id + "#manual"}>
                Set up {client.name}
              </Link>
            ))}
          </div>
          <p className="compat">
            Node.js 20+ on macOS and Linux, 22+ on Windows.{" "}
            <Link href="/docs/clients">Other clients and manual setup</Link>
          </p>
        </div>
        <ol key={pair} className="start-steps">
          <li>
            <h3>Guided setup requires ctxfile 0.7.0+</h3>
            <p>
              Check <code>npx -y ctxfile@latest --version</code> first. If eligible, run this once in your
              project to update both clients’ settings. Add <code>--dry-run</code> to preview first.
            </p>
            <CopyCommand
              label="Copy setup command"
              command={CONNECT_COMMAND + " " + pair}
              event={{ name: "Setup command copied", props: { pair } }}
            />
          </li>
          <li>
            <h3>Save from {from.name}</h3>
            <p>Restart both tools. After working on a change, ask {from.name} to save it.</p>
            <CopyCommand
              label={"Copy save prompt for " + from.name}
              command={SAVE_PROMPT}
              prompt
              event={{ name: "Prompt copied", props: { step: "save" } }}
            />
          </li>
          <li>
            <h3>Resume in {to.name}</h3>
            <p>Open a fresh chat. Check that the decision and next step match.</p>
            <CopyCommand
              label={"Copy resume prompt for " + to.name}
              command={RESUME_PROMPT}
              prompt
              event={{ name: "Prompt copied", props: { step: "resume" } }}
            />
          </li>
        </ol>
      </div>
    </section>
  );
}
