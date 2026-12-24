"use client";

import { useEffect, useState } from "react";
import { track } from "@/lib/analytics";

interface CopyOptions {
  command: string;
  label?: string;
  prompt?: boolean;
  event?: { name: "Setup command copied" | "Prompt copied" | "Demo command copied"; props: Record<string, string> };
}

export function CopyCommand({ command, label = "Copy install command", prompt, event }: CopyOptions) {
  const [status, setStatus] = useState<"ready" | "pending" | "copied" | "blocked">("ready");

  useEffect(() => {
    if (status !== "copied") return;
    const id = window.setTimeout(() => setStatus("ready"), 2000);
    return () => window.clearTimeout(id);
  }, [status]);

  async function copy() {
    setStatus("pending");
    try {
      await navigator.clipboard.writeText(command);
      setStatus("copied");
      if (event) track(event.name, event.props);
    } catch {
      setStatus("blocked");
    }
  }

  return (
    <div>
      <div className="install">
        {!prompt && <span className="install-prompt" aria-hidden="true">$</span>}
        <code className="install-cmd install-cmd-wrap">{command}</code>
        <button type="button" className="install-copy" onClick={copy} disabled={status === "pending"}
          data-copied={status === "copied"} aria-label={label}>
          <span aria-live="polite">{status === "copied" ? "Copied" : status === "pending" ? "Copying" : "Copy"}</span>
        </button>
      </div>
      {status === "blocked" && <p role="status">Select the text and copy it manually, or try again.</p>}
    </div>
  );
}
