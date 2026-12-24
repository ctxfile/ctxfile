"use client";

import { useState } from "react";
import { track } from "@/lib/analytics";
import { Icon } from "./Icons";

export function HandoffDemo() {
  const [resumed, setResumed] = useState(false);
  function toggle() {
    if (!resumed) track("Demo opened", { from: "handoff" });
    setResumed(!resumed);
  }

  return (
    <figure className="handoff-demo" id="handoff" data-resumed={resumed}>
      <figcaption><span>Checkout retries</span>Interactive example</figcaption>
      <div className="thread-track">
        <div className="agent-pane">
          <h3>Claude Code <code>src/checkout.ts</code></h3>
          <p>Retries now reuse the original idempotency key so a customer can’t be charged twice.</p>
          <div className="code-diff">
            <code>− key: randomUUID()</code>
            <code>+ key: order.idempotencyKey</code>
          </div>
          <code className="tool-call">save_session(&quot;Checkout retries&quot;)</code>
        </div>
        <div className="agent-pane destination">
          <h3>Codex <code>New chat</code></h3>
          <div aria-live="polite" aria-atomic="true">
            {resumed ? (
              <div className="answer">
                <code className="tool-call">continue_thread(&quot;Checkout retries&quot;)</code>
                <p>I’ll test a timeout after payment succeeds. Two requests with the same key should produce one charge.</p>
              </div>
            ) : <p>What’s left to test?</p>}
          </div>
        </div>
      </div>
      <button type="button" className="demo-action" onClick={toggle}>
        {resumed ? "Replay handoff" : "Resume in Codex"} <Icon name={resumed ? "exchange" : "arrow"} size={18} />
      </button>
    </figure>
  );
}
