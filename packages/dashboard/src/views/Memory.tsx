import { useEffect, useMemo, useState } from "react";
import { api, ServerGoneError, userMessage } from "../lib/api";
import { formatDateTime, formatRelative, initials } from "../lib/format";
import { looksLikeMarkdown } from "../lib/markdown";
import type { MemoryEntry } from "../lib/types";
import { EmptyState } from "../components/EmptyState";
import { Icon } from "../components/Icon";
import { Markdown } from "../components/Markdown";
import { SearchInput } from "../components/SearchInput";
import { Sheet } from "../components/Sheet";
import { useToast } from "../components/Toast";
import { ImportedMemory } from "./ImportedMemory";

/** Entries of one agent put on the page at a time. */
const PORTION = 100;

interface PartProps {
  onServerGone: () => void;
}

export interface MemoryProps extends PartProps {
  /** The imported entry to open at, when the user comes from it on the map. */
  focus?: number;
}

/** Memory: what was imported on top, what agents stored themselves below. */
export function Memory({ focus, onServerGone }: MemoryProps) {
  return (
    <div className="view">
      <header className="view-header">
        <div>
          <h1>Memory</h1>
          <p className="view-sub">What your assistants know about you, and what your agents remember between sessions.</p>
        </div>
      </header>
      <ImportedMemory focus={focus} onServerGone={onServerGone} />
      <AgentMemory onServerGone={onServerGone} />
    </div>
  );
}

function AgentMemory({ onServerGone }: PartProps) {
  const [entries, setEntries] = useState<MemoryEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [confirming, setConfirming] = useState<MemoryEntry | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const { toast } = useToast();

  useEffect(() => {
    let cancelled = false;
    api
      .memory()
      .then((data) => {
        if (!cancelled) setEntries(data.entries);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ServerGoneError) onServerGone();
        setError(userMessage(err, "Could not load agent memory. Try again."));
      });
    return () => {
      cancelled = true;
    };
  }, [onServerGone]);

  const grouped = useMemo(() => {
    const q = query.trim().toLowerCase();
    const visible = (entries ?? []).filter(
      (e) => q === "" || e.content.toLowerCase().includes(q) || e.agentId.toLowerCase().includes(q) || e.provenance.toLowerCase().includes(q)
    );
    const groups = new Map<string, MemoryEntry[]>();
    for (const entry of visible) {
      const list = groups.get(entry.agentId) ?? [];
      list.push(entry);
      groups.set(entry.agentId, list);
    }
    for (const list of groups.values()) list.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    return [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
  }, [entries, query]);

  const forget = (entry: MemoryEntry): void => {
    setConfirming(null);
    api
      .forget(entry.id)
      .then(({ forgotten }) => {
        if (forgotten) {
          setEntries((prev) => (prev ?? []).filter((e) => e.id !== entry.id));
          toast("Memory forgotten", "ok");
        }
      })
      .catch((err: unknown) => {
        if (err instanceof ServerGoneError) onServerGone();
        setError(userMessage(err, "Could not forget that entry. Try again."));
      });
  };

  const toggleGroup = (agentId: string): void => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(agentId)) next.delete(agentId);
      else next.add(agentId);
      return next;
    });
  };

  const heading = (
    <div>
      <h2 className="section-heading">Agent memory</h2>
      <p className="view-sub">{entries === null ? "What your agents remember between sessions, encrypted at rest." : countLine(entries, grouped, query)}</p>
    </div>
  );

  if (entries === null && error === null) {
    return (
      <section className="agent-memory">
        {heading}
        <div className="skeleton import-memory-skeleton" aria-label="Loading agent memory" />
      </section>
    );
  }

  return (
    <section className="agent-memory">
      <div className="imported-memory-head">
        {heading}
        <div className="header-actions">
          <SearchInput value={query} onChange={setQuery} placeholder="Filter memory…" ariaLabel="Filter memory entries" slashShortcut />
        </div>
      </div>

      <div className="trust-strip">
        <Icon name="shield" size={13} />
        <span>AES-256-GCM at rest · key in your keychain, or in a file only you can read where there is none · every entry carries provenance</span>
      </div>

      {error !== null && (
        <div className="banner banner-err" role="alert">
          <Icon name="alert" size={15} />
          <span>{error}</span>
        </div>
      )}

      {entries !== null && entries.length === 0 && (
        <EmptyState
          icon="memory"
          title="Memory is empty"
          body="Agents haven't stored anything yet. Entries appear here as your tools call the remember tool."
        />
      )}

      {entries !== null && entries.length > 0 && grouped.length === 0 && (
        <EmptyState icon="search" title="No matches" body="No memory entries match this filter." />
      )}

      <MemoryGroups groups={grouped} collapsed={collapsed} onToggle={toggleGroup} onForget={(entry) => setConfirming(entry)} query={query} />

      {confirming !== null && (
        <Sheet title="Forget this memory?" tone="danger" onClose={() => setConfirming(null)}>
          <p className="sheet-body">This permanently removes the entry from the encrypted store. Agents will no longer recall it.</p>
          <blockquote className="sheet-quote">{confirming.content}</blockquote>
          <div className="sheet-actions">
            <button type="button" className="btn" onClick={() => setConfirming(null)}>
              Cancel
            </button>
            <button type="button" className="btn btn-danger" onClick={() => forget(confirming)}>
              <Icon name="trash" size={14} />
              Forget
            </button>
          </div>
        </Sheet>
      )}
    </section>
  );
}

function countLine(entries: MemoryEntry[], groups: [string, MemoryEntry[]][], query: string): string {
  const all = `${entries.length.toLocaleString()} entr${entries.length === 1 ? "y" : "ies"}`;
  if (query.trim() !== "") {
    const found = groups.reduce((sum, [, list]) => sum + list.length, 0);
    return `${found.toLocaleString()} of ${all} match${found === 1 ? "es" : ""}`;
  }
  return `${all} across ${groups.length} agent${groups.length === 1 ? "" : "s"}`;
}

function Highlight({ text, query }: { text: string; query: string }) {
  const q = query.trim();
  if (q === "") return <>{text}</>;
  const idx = text.toLowerCase().indexOf(q.toLowerCase());
  if (idx === -1) return <>{text}</>;
  return (
    <>
      {text.slice(0, idx)}
      <mark>{text.slice(idx, idx + q.length)}</mark>
      {text.slice(idx + q.length)}
    </>
  );
}

interface GroupActions {
  onToggle: (agentId: string) => void;
  onForget: (entry: MemoryEntry) => void;
  query: string;
}

function MemoryGroups({ groups, collapsed, ...actions }: GroupActions & { groups: [string, MemoryEntry[]][]; collapsed: Set<string> }) {
  return (
    <div className="memory-groups">
      {groups.map(([agentId, list]) => (
        <MemoryGroup key={agentId} agentId={agentId} list={list} open={!collapsed.has(agentId)} {...actions} />
      ))}
    </div>
  );
}

function MemoryGroup({ agentId, list, open, onToggle, onForget, query }: GroupActions & { agentId: string; list: MemoryEntry[]; open: boolean }) {
  const [shown, setShown] = useState(PORTION);
  const more = Math.min(PORTION, list.length - shown);
  return (
    <section className="panel memory-group">
      <button type="button" className="memory-group-head" onClick={() => onToggle(agentId)} aria-expanded={open}>
        <span className="avatar" aria-hidden="true">
          {initials(agentId)}
        </span>
        <span className="memory-group-title mono">{agentId}</span>
        <span className="memory-group-count num">{list.length}</span>
        <Icon name="chevron-down" size={14} className={`memory-group-chevron${open ? " is-open" : ""}`} />
      </button>
      {open && (
        <ul className="memory-list">
          {list.slice(0, shown).map((entry) => (
            <MemoryRow key={entry.id} entry={entry} query={query} onForget={onForget} />
          ))}
        </ul>
      )}
      {open && more > 0 && (
        <button
          type="button"
          className="btn btn-ghost memory-more"
          onClick={() => setShown((count) => count + PORTION)}
          aria-label={`Show ${more} more from ${agentId}`}
        >
          Show {more} more
        </button>
      )}
    </section>
  );
}

function MemoryRow({ entry, query, onForget }: { entry: MemoryEntry } & Pick<GroupActions, "query" | "onForget">) {
  return (
    <li className="memory-row">
      <div className="memory-content">
        {looksLikeMarkdown(entry.content) ? (
          <Markdown source={entry.content} compact />
        ) : (
          <p>
            <Highlight text={entry.content} query={query} />
          </p>
        )}
      </div>
      <div className="memory-meta">
        <span title={formatDateTime(entry.createdAt)}>
          <Icon name="clock" size={11} />
          {formatRelative(entry.createdAt)}
        </span>
        <span className="memory-provenance" title="Where this memory came from">
          <Icon name="hash" size={11} />
          {entry.provenance}
        </span>
        <button
          type="button"
          className="btn btn-small btn-quiet memory-forget"
          onClick={() => onForget(entry)}
          aria-label={`Forget memory entry from ${entry.agentId}`}
        >
          <Icon name="trash" size={12} />
          Forget
        </button>
      </div>
    </li>
  );
}
