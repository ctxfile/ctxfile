import { useEffect, useMemo, useState } from "react";
import { api, ServerGoneError, userMessage } from "../lib/api";
import { formatDayLabel, formatDuration, formatRelative } from "../lib/format";
import { useCopy } from "../lib/hooks";
import { looksLikeMarkdown } from "../lib/markdown";
import type { SessionAccess, SessionDigest } from "../lib/types";
import { CodeBlock } from "../components/CodeBlock";
import { EmptyState } from "../components/EmptyState";
import { Icon, sourceIcon } from "../components/Icon";
import { Markdown } from "../components/Markdown";
import { SearchInput } from "../components/SearchInput";
import { SessionTools } from "../components/SessionTools";
import { Sheet } from "../components/Sheet";
import { ViewSkeleton } from "../components/Skeleton";

const SYNC_PROMPT =
  "Summarize this session, then call the ctxfile ingest_context tool:\n" +
  'ctxfile_ingest_schema "1", source.harness (your tool or custom:<name>),\n' +
  "session.summary, key_decisions, files_touched, open_items.\n" +
  "On a validation error, fix the listed fields and retry once.";

export interface SessionsProps {
  access: SessionAccess;
  onAccessChanged: () => void;
  onServerGone: () => void;
}

export function Sessions({ access, onAccessChanged, onServerGone }: SessionsProps) {
  const [sessions, setSessions] = useState<SessionDigest[] | null>(null);
  const [summary, setSummary] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [source, setSource] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  /** Counts up to read the chats again after the choice changed. */
  const [reads, setReads] = useState(0);
  /** The choice can also change in a terminal, which only the next state tells. */
  const toolsOn = access.on.join();

  useEffect(() => {
    let cancelled = false;
    // What is on the page may come from a tool that is off now.
    setSessions(null);
    setSummary(null);
    setLoading(true);
    api
      .context("full")
      .then((ctx) => {
        if (cancelled) return;
        setSessions(ctx.sessions ?? []);
        setSummary(ctx.sessionSummary);
        setError(null);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ServerGoneError) onServerGone();
        setError(userMessage(err, "Could not load the sessions. Try again."));
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [reads, toolsOn, onServerGone]);

  const sources = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of sessions ?? []) counts.set(s.source, (counts.get(s.source) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [sessions]);

  /** The filter counts only while its button is there. */
  const only = sources.length > 1 && sources.some(([name]) => name === source) ? source : null;

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (sessions ?? [])
      .filter((s) => only === null || s.source === only)
      .filter((s) => q === "" || s.digest.toLowerCase().includes(q) || s.source.toLowerCase().includes(q) || s.sessionId.includes(q))
      .sort((a, b) => Date.parse(b.lastActiveAt ?? b.startedAt ?? "") - Date.parse(a.lastActiveAt ?? a.startedAt ?? ""));
  }, [sessions, query, only]);

  const openChoice = (): void => {
    setNotice(null);
    setChoosing(true);
    onAccessChanged(); // so that it shows how it stands now, not when the page was loaded
  };

  const accessSaved = (changed: string | null): void => {
    setChoosing(false);
    setNotice(changed);
    setReads((count) => count + 1);
    onAccessChanged();
  };
  const reading = access.on.length > 0;

  // An open choice stays: it may be what made the chats load again.
  if (loading && !choosing) return <ViewSkeleton title="Sessions" />;

  return (
    <div className="view">
      <header className="view-header">
        <div>
          <h1>Sessions</h1>
          <p className="view-sub">What your AI tools worked on in this project, grouped by day.</p>
        </div>
        <div className="header-actions">
          {(sessions?.length ?? 0) > 0 && (
            <SearchInput value={query} onChange={setQuery} placeholder="Search digests…" ariaLabel="Search sessions" slashShortcut />
          )}
          {reading && (
            <button type="button" className="btn" onClick={openChoice}>
              <Icon name="settings" size={14} />
              Choose tools
            </button>
          )}
        </div>
      </header>

      {error !== null && (
        <div className="banner banner-err" role="alert">
          <Icon name="alert" size={15} />
          <span>{error}</span>
        </div>
      )}

      {notice !== null && (
        <div className="banner banner-warn" role="status">
          <Icon name="info" size={15} />
          <span>{notice}</span>
        </div>
      )}

      {!reading && (
        <section className="panel setup-panel" aria-label="Chats of your other tools">
          <h2 className="setup-title">Let ctxfile read the chats you had about this project</h2>
          <SessionTools access={access} first onSaved={accessSaved} onServerGone={onServerGone} />
        </section>
      )}

      {reading && sessions !== null && sessions.length === 0 && <SyncFallback />}

      {sessions !== null && sessions.length > 0 && (
        <>
          {sources.length > 1 && (
            <div className="filter-row" role="group" aria-label="Filter by source">
              <button type="button" className={`filter-chip${only === null ? " is-on" : ""}`} onClick={() => setSource(null)}>
                All <span className="num">{sessions.length}</span>
              </button>
              {sources.map(([name, count]) => (
                <button
                  key={name}
                  type="button"
                  className={`filter-chip${only === name ? " is-on" : ""}`}
                  onClick={() => setSource(only === name ? null : name)}
                >
                  <Icon name={sourceIcon(name)} size={12} />
                  {name} <span className="num">{count}</span>
                </button>
              ))}
            </div>
          )}

          {summary !== null && (
            <section className="panel summary-panel">
              <div className="panel-title">
                <span className="git-col-title">
                  <Icon name="sparkle" size={13} />
                  Session summary
                </span>
              </div>
              <Markdown source={summary} />
            </section>
          )}

          {visible.length === 0 ? (
            <EmptyState icon="search" title="No sessions match" body="Try another search or clear the source filter." />
          ) : (
            <SessionTimeline sessions={visible} />
          )}
        </>
      )}

      {choosing && (
        <Sheet title="Whose chats may ctxfile read?" size="md" onClose={() => setChoosing(false)}>
          <SessionTools access={access} onSaved={accessSaved} onServerGone={onServerGone} />
        </Sheet>
      )}
    </div>
  );
}

function SyncFallback() {
  const [copiedId, copy] = useCopy();
  return (
    <div className="panel">
      <EmptyState
        icon="sessions"
        title="No sessions captured yet"
        body={
          <>
            None of the tools you turned on has a chat about this project yet. For any other tool, paste this prompt into it.
          </>
        }
        action={
          <button type="button" className="btn" onClick={() => copy("sync", SYNC_PROMPT)}>
            <Icon name={copiedId === "sync" ? "check" : "copy"} size={14} />
            {copiedId === "sync" ? "Copied" : "Copy sync prompt"}
          </button>
        }
      />
      <CodeBlock code={SYNC_PROMPT} language="text" title="sync prompt" lineNumbers={false} />
    </div>
  );
}

function SessionTimeline({ sessions }: { sessions: SessionDigest[] }) {
  const groups: { label: string; items: SessionDigest[] }[] = [];
  for (const session of sessions) {
    const when = session.lastActiveAt ?? session.startedAt;
    const label = when !== null ? formatDayLabel(when) : "Unknown date";
    const last = groups[groups.length - 1];
    if (last !== undefined && last.label === label) last.items.push(session);
    else groups.push({ label, items: [session] });
  }
  return (
    <div className="timeline-groups">
      {groups.map((group) => (
        <section key={group.label} className="timeline-group">
          <div className="timeline-day">
            <span>{group.label}</span>
            <span className="timeline-day-count num">{group.items.length}</span>
          </div>
          <div className="session-list">
            {group.items.map((session) => {
              const started = session.startedAt !== null ? Date.parse(session.startedAt) : null;
              const ended = session.lastActiveAt !== null ? Date.parse(session.lastActiveAt) : null;
              const duration = started !== null && ended !== null && ended > started ? ended - started : null;
              return (
                <article key={session.sessionId} className="panel session-card">
                  <div className="session-head">
                    <span className={`source-badge source-${session.source}`}>
                      <Icon name={sourceIcon(session.source)} size={14} />
                      {session.source}
                    </span>
                    <span className="chip mono">{session.sessionId.slice(0, 8)}</span>
                    <span className="chip num">{session.turnCount} turns</span>
                    {duration !== null && <span className="chip num">{formatDuration(duration)}</span>}
                    <span className="session-time">
                      {session.lastActiveAt !== null ? `active ${formatRelative(session.lastActiveAt)}` : "activity time unknown"}
                    </span>
                  </div>
                  <div className="session-digest">
                    {looksLikeMarkdown(session.digest) ? <Markdown source={session.digest} compact /> : <p>{session.digest}</p>}
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
