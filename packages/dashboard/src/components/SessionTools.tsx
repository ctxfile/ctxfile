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
  /** Saved. The notice says so when the choice was changed elsewhere in the meantime. */
  onSaved: (notice: string | null) => void;
  onServerGone: () => void;
}

const nameOf = (tool: string): string => NAMES[tool] ?? tool;

/** What to tell the user when other tools are on now than the page showed. */
function changedElsewhere(on: string[], shown: string[]): string | null {
  if (on.length === shown.length && on.every((tool) => shown.includes(tool))) return null;
  const names = on.length === 0 ? "no tool" : new Intl.ListFormat("en").format(on.map(nameOf));
  return `Saved. It was changed elsewhere too: ctxfile now reads the chats of ${names}.`;
}

/** Which tools' chats ctxfile may read about this project. */
export function SessionTools({ access, first = false, onSaved, onServerGone }: SessionToolsProps) {
  /** Only what the user ticked or unticked: the rest follows the state, and saving leaves it alone. */
  const [changes, setChanges] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isOn = (tool: string): boolean => first || access.on.includes(tool);
  const picked = access.tools.filter((tool) => changes.get(tool) ?? isOn(tool));

  const toggle = (tool: string): void => {
    const next = new Map(changes);
    if (!next.delete(tool)) next.set(tool, !isOn(tool));
    setChanges(next);
  };

  const save = (): void => {
    setSaving(true);
    setError(null);
    // The first time every tool is the user's choice, ticked or not.
    const chosen = access.tools.filter((tool) => first || changes.has(tool));
    api
      .setSessionTools({ on: chosen.filter((tool) => picked.includes(tool)), off: chosen.filter((tool) => !picked.includes(tool)) })
      .then(({ on }) => onSaved(changedElsewhere(on, picked)))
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
          <label key={tool} className={`tool-pick${picked.includes(tool) ? " is-on" : ""}`}>
            <input type="checkbox" checked={picked.includes(tool)} onChange={() => toggle(tool)} />
            <Icon name={sourceIcon(tool)} size={14} />
            <span>{nameOf(tool)}</span>
          </label>
        ))}
      </div>
      <p className="setup-note">Only chats about this project are used, secrets are removed, and the originals are never changed.</p>
      {error !== null && (
        <div className="banner banner-err" role="alert">
          <Icon name="alert" size={15} />
          <span>{error}</span>
        </div>
      )}
      <div className="setup-actions">
        <button type="button" className="btn btn-primary" onClick={save} disabled={saving || (first && picked.length === 0)}>
          <Icon name="check" size={14} />
          {first ? "Read these chats" : "Save"}
        </button>
      </div>
    </>
  );
}
