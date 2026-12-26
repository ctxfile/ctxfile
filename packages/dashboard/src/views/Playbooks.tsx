import { useEffect, useMemo, useState } from "react";
import { api, ServerGoneError, userMessage } from "../lib/api";
import { formatDateTime, formatRelative } from "../lib/format";
import { useCopy } from "../lib/hooks";
import type { PlaybookEntry } from "../lib/types";
import { EmptyState } from "../components/EmptyState";
import { Icon } from "../components/Icon";
import { Markdown } from "../components/Markdown";
import { SearchInput } from "../components/SearchInput";
import { Sheet } from "../components/Sheet";
import { ViewSkeleton } from "../components/Skeleton";
import { useToast } from "../components/Toast";

/** MAX_TITLES in the core's `memory/stores.ts`: more than this would drown a tool's menu. */
const OFFERED = 50;

export interface PlaybooksProps {
  onServerGone: () => void;
}

function placeholders(prompt: string): string[] {
  const found = new Set<string>();
  for (const m of prompt.matchAll(/<([A-Za-z][A-Za-z0-9 _:/.-]{0,40})>/g)) {
    if (m[1] !== undefined) found.add(m[1]);
  }
  return [...found];
}

function PlaybookList({
  entries,
  onCopy,
  onRemove,
  copiedId,
  expandedId,
  onToggle,
}: {
  entries: PlaybookEntry[];
  onCopy: (entry: PlaybookEntry) => void;
  onRemove: (entry: PlaybookEntry) => void;
  copiedId: string | null;
  expandedId: string | null;
  onToggle: (id: string) => void;
}) {
  return (
    <ul className="card-grid">
      {entries.map((entry) => {
        const slots = placeholders(entry.prompt);
        const long = entry.prompt.length > 420;
        const expanded = expandedId === entry.id;
        return (
          <li key={entry.id} className={`panel playbook${expanded ? " is-expanded" : ""}`}>
            <div className="card-head">
              <span className="playbook-icon" aria-hidden="true">
                <Icon name="playbooks" size={14} />
              </span>
              <h3 className="card-title">{entry.title}</h3>
              <div className="card-actions">
                <button type="button" className="btn btn-small" onClick={() => onCopy(entry)}>
                  <Icon name={copiedId === entry.id ? "check" : "copy"} size={12} />
                  {copiedId === entry.id ? "Copied" : "Copy"}
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={`Remove playbook ${entry.title}`}
                  data-tip="Remove"
                  onClick={() => onRemove(entry)}
                >
                  <Icon name="trash" size={13} />
                </button>
              </div>
            </div>
            {slots.length > 0 && (
              <div className="playbook-slots" aria-label="Placeholders to fill">
                {slots.map((slot) => (
                  <span key={slot} className="md-placeholder">
                    {slot}
                  </span>
                ))}
              </div>
            )}
            <div className={`playbook-prompt${long && !expanded ? " is-clamped" : ""}`}>
              <Markdown source={entry.prompt} compact />
            </div>
            {long && (
              <button type="button" className="link-btn playbook-more" onClick={() => onToggle(entry.id)}>
                {expanded ? "Show less" : "Show full prompt"}
                <Icon name={expanded ? "chevron-down" : "chevron-right"} size={12} />
              </button>
            )}
            <div className="card-meta">
              <span className="card-provenance" title={entry.provenance}>
                <Icon name="sparkle" size={11} />
                {entry.provenance}
              </span>
              <span title={formatDateTime(entry.createdAt)}>{formatRelative(entry.createdAt)}</span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** How many there are and who can use them. The server hands them to local (stdio) connections only. */
function offered(count: number): string {
  const which = count === 1 ? "it as a prompt" : count > OFFERED ? `the newest ${OFFERED} as prompts` : "them as prompts";
  return `${count.toLocaleString()} distilled prompt${count === 1 ? "" : "s"}. AI tools connected on this computer can offer ${which}.`;
}

export function Playbooks({ onServerGone }: PlaybooksProps) {
  const [entries, setEntries] = useState<PlaybookEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [confirming, setConfirming] = useState<PlaybookEntry | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [copiedId, copy] = useCopy();
  const { toast } = useToast();

  useEffect(() => {
    let cancelled = false;
    api
      .playbooks()
      .then((data) => {
        if (!cancelled) setEntries(data.entries);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ServerGoneError) onServerGone();
        setError(userMessage(err, "Could not load the playbooks. Try again."));
      });
    return () => {
      cancelled = true;
    };
  }, [onServerGone]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (entries ?? [])
      .filter((e) => q === "" || e.title.toLowerCase().includes(q) || e.prompt.toLowerCase().includes(q))
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  }, [entries, query]);

  const copyPrompt = (entry: PlaybookEntry): void => {
    copy(entry.id, entry.prompt);
  };

  const remove = (entry: PlaybookEntry): void => {
    setConfirming(null);
    api
      .rmPlaybook(entry.id)
      .then(({ removed }) => {
        if (removed) {
          setEntries((prev) => (prev ?? []).filter((e) => e.id !== entry.id));
          toast("Playbook removed", "ok");
        }
      })
      .catch((err: unknown) => {
        if (err instanceof ServerGoneError) onServerGone();
        setError(userMessage(err, "Could not remove that playbook. Try again."));
      });
  };

  if (entries === null && error === null) return <ViewSkeleton title="Playbooks" />;

  return (
    <div className="view">
      <header className="view-header">
        <div>
          <h1>Playbooks</h1>
          <p className="view-sub">{offered(entries?.length ?? 0)}</p>
        </div>
        <div className="header-actions">
          <SearchInput value={query} onChange={setQuery} placeholder="Filter playbooks…" ariaLabel="Filter playbooks" slashShortcut />
        </div>
      </header>

      <div className="trust-strip">
        <Icon name="sparkle" size={13} />
        <span>
          Distilled by your configured models · AES-256-GCM at rest · ask an agent on this computer: <em>“distill a playbook from thread …”</em>
        </span>
      </div>

      {error !== null && (
        <div className="banner banner-err" role="alert">
          <Icon name="alert" size={15} />
          <span>{error}</span>
        </div>
      )}

      {entries !== null && entries.length === 0 && (
        <EmptyState
          icon="playbooks"
          title="No playbooks yet"
          body="Ask an agent that is connected on this computer to run distill_playbook on a thread. It studies what you did and writes the reusable prompt."
        />
      )}

      {entries !== null && entries.length > 0 && visible.length === 0 && (
        <EmptyState icon="search" title="No matches" body="No playbooks match this filter." />
      )}

      <PlaybookList
        entries={visible}
        onCopy={copyPrompt}
        onRemove={(entry) => setConfirming(entry)}
        copiedId={copiedId}
        expandedId={expandedId}
        onToggle={(id) => setExpandedId((prev) => (prev === id ? null : id))}
      />

      {confirming !== null && (
        <Sheet title="Remove this playbook?" tone="danger" onClose={() => setConfirming(null)}>
          <p className="sheet-body">This permanently deletes the distilled prompt from the encrypted library.</p>
          <blockquote className="sheet-quote">{confirming.title}</blockquote>
          <div className="sheet-actions">
            <button type="button" className="btn" onClick={() => setConfirming(null)}>
              Cancel
            </button>
            <button type="button" className="btn btn-danger" onClick={() => remove(confirming)}>
              <Icon name="trash" size={14} />
              Remove
            </button>
          </div>
        </Sheet>
      )}
    </div>
  );
}
