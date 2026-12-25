import { useState } from "react";
import { api, userMessage, ServerGoneError } from "../lib/api";
import type { SessionAccess } from "../lib/types";
import { Icon, sourceIcon } from "./Icon";

const NAMES: Record<string, string> = {
  "claude-code": "Claude Code",
  cursor: "Cursor",
  codex: "Codex",
  opencode: "OpenCode",
  gemini: "Gemini CLI",
  aider: "Aider",
  openclaw: "OpenClaw",
  hermes: "Hermes",
};

export interface SessionToolsProps {
  access: SessionAccess;
  /** The choice is made for the first time: every tool is ticked, and none at all is no choice. */
  first?: boolean;
  onSaved: () => void;
  onServerGone: () => void;
}

/** Which tools' chats ctxfile may read about this project. */
export function SessionTools({ access, first = false, onSaved, onServerGone }: SessionToolsProps) {
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set(first ? access.tools : access.on));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggle = (tool: string): void =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (!next.delete(tool)) next.add(tool);
      return next;
    });

  const save = (): void => {
    setSaving(true);
    setError(null);
    api
      .setSessionTools(access.tools.filter((tool) => picked.has(tool)))
      .then(onSaved)
      .catch((err: unknown) => {
        if (err instanceof ServerGoneError) onServerGone();
        setError(userMessage(err, "Could not save your choice. Try again."));
      })
      .finally(() => setSaving(false));
  };

  return (
    <>
      <div className="tool-picks">
        {access.tools.map((tool) => (
          <label key={tool} className={`tool-pick${picked.has(tool) ? " is-on" : ""}`}>
            <input type="checkbox" checked={picked.has(tool)} onChange={() => toggle(tool)} />
            <Icon name={sourceIcon(tool)} size={14} />
            <span>{NAMES[tool] ?? tool}</span>
          </label>
        ))}
      </div>
      <p className="setup-note">Only chats about this project are read, secrets are removed, and the originals are never changed.</p>
      {error !== null && (
        <div className="banner banner-err" role="alert">
          <Icon name="alert" size={15} />
          <span>{error}</span>
        </div>
      )}
      <div className="setup-actions">
        <button type="button" className="btn btn-primary" onClick={save} disabled={saving || (first && picked.size === 0)}>
          <Icon name="check" size={14} />
          {first ? "Read these chats" : "Save"}
        </button>
      </div>
    </>
  );
}
