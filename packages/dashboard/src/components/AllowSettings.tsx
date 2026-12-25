import { useState } from "react";
import { api, userMessage, ServerGoneError } from "../lib/api";
import type { SettingsRequest } from "../lib/types";
import { Icon } from "./Icon";

export interface AllowSettingsProps {
  request: SettingsRequest;
  onAllowed: () => void;
  onServerGone: () => void;
}

/** What this project's settings want to reach, and the user's yes to exactly that. */
export function AllowSettings({ request, onAllowed, onServerGone }: AllowSettingsProps) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const allow = (): void => {
    setSaving(true);
    setError(null);
    api
      .allowSettings(request.hash)
      .then(onAllowed)
      .catch((err: unknown) => {
        if (err instanceof ServerGoneError) onServerGone();
        setError(userMessage(err, "Could not save your choice. Try again."));
      })
      .finally(() => setSaving(false));
  };

  return (
    <section className="panel setup-panel" aria-label="Your OK">
      <h2 className="setup-title">This project wants to</h2>
      <ul className="setup-asks">
        {request.asks.map((ask) => (
          <li key={ask}>{ask}</li>
        ))}
      </ul>
      <p className="setup-note">
        These come from the project&apos;s <code className="inline-code">.ctxfile.json</code>. Nothing is sent or run before you allow it, and
        ctxfile asks again when they change.
      </p>
      {error !== null && (
        <div className="banner banner-err" role="alert">
          <Icon name="alert" size={15} />
          <span>{error}</span>
        </div>
      )}
      <div className="setup-actions">
        <button type="button" className="btn btn-primary" onClick={allow} disabled={saving}>
          <Icon name="check" size={14} />
          Allow for this project
        </button>
      </div>
    </section>
  );
}
