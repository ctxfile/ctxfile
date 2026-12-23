"use client";

import { useState } from "react";
import { ClientMark } from "./ClientMarks";
import { Icon } from "./Icons";
import { track } from "@/lib/analytics";
import "./replay.css";

const batches = [8, 8, 8, 8, 8, 1];

export function LeadReplay() {
  const [switched, setSwitched] = useState(false);
  return (
    <figure className="lead-replay" aria-label="Juniper-482 handoff replay" data-switched={switched}>
      <figcaption>
        <span>
          <Icon name="file" size={17} /> Juniper-482
        </span>
        <span>Mac session replay</span>
      </figcaption>
      <div className="replay-roles">
        <div>
          <ClientMark name="ChatGPT" />
          <strong>ChatGPT</strong>
          <small>{switched ? "Cross-check" : "Lead"}</small>
        </div>
        <svg viewBox="0 0 100 24" aria-hidden="true">
          <path d="M1 12H94M87 5l7 7-7 7" fill="none" stroke="currentColor" strokeWidth="1.8" />
          <circle cx="47" cy="12" r="4" fill="currentColor" />
        </svg>
        <div>
          <ClientMark name="Gemini" />
          <strong>Gemini</strong>
          <small>{switched ? "Lead" : "Cross-check"}</small>
        </div>
      </div>
      <div className="replay-step" aria-live="polite" aria-atomic="true">
        <p key={String(switched)}>
          {switched
            ? "Add seven testers. Keep the same batch limit."
            : "Split 41 testers into batches of up to eight."}
        </p>
        <div className="replay-batches" aria-hidden="true">
          {batches.map((count, i) => (
            <div key={i}>
              {Array.from({ length: 8 }, (_, j) => (
                <i key={j} data-extra={j >= count} style={{ transitionDelay: j * 42 + "ms" }} />
              ))}
            </div>
          ))}
        </div>
        <div className="replay-count">
          <strong>{switched ? "48 testers" : "41 testers"}</strong>
          <span>{switched ? "Six full batches" : "Five full batches + one tester"}</span>
        </div>
        <div className="replay-check">
          <span>Checkpoint</span>
          <strong>Cedar Pulse</strong>
        </div>
      </div>
      <button
        type="button"
        onClick={() => {
          if (!switched) track("Demo opened", { from: "lead-switch" });
          setSwitched(!switched);
        }}
      >
        <Icon name="exchange" size={19} />
        {switched ? "Replay from ChatGPT" : "Switch to Gemini and add 7"}
      </button>
    </figure>
  );
}
