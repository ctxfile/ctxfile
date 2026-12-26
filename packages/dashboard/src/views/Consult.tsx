import { useEffect, useRef, useState, type CSSProperties } from "react";
import { ServerGoneError, userMessage } from "../lib/api";
import { formatDuration } from "../lib/format";
import { useCopy } from "../lib/hooks";
import { parseJsonData, streamSse } from "../lib/sse";
import type { Capability, SettingsRequest } from "../lib/types";
import { AllowSettings } from "../components/AllowSettings";
import { EmptyState } from "../components/EmptyState";
import { Icon, sourceIcon } from "../components/Icon";
import { Markdown } from "../components/Markdown";

interface ProviderColumn {
  provider: string;
  /** null until the model settled. */
  answer: string | null;
  /** Why there is no answer, as the rest of a sentence that starts with "This model". */
  error: string | null;
  startedAt: number;
  finishedAt: number | null;
}

export interface ConsultProps {
  capability: Capability;
  settings: SettingsRequest | null;
  providers: { type: string; model: string | null }[];
  onSettingsAllowed: () => void;
  onServerGone: () => void;
}

const SUGGESTIONS = [
  "What is the riskiest part of the current diff, and why?",
  "Summarise what is not committed yet in three bullets.",
  "Which key file would you refactor first, and how?",
];

const text = (value: unknown): string | null => (typeof value === "string" ? value : null);

/** The comparison without the answers it repeats: those are on the page already. */
const comparison = (diff: string): string => (diff.split("\n\nAnswers side-by-side:")[0] ?? diff).trim();

export function Consult({ capability, settings, providers, onSettingsAllowed, onServerGone }: ConsultProps) {
  const [question, setQuestion] = useState("");
  const [columns, setColumns] = useState<Record<string, ProviderColumn>>({});
  const [agreement, setAgreement] = useState<string | null>(null);
  const [streaming, setStreaming] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [lastQuestion, setLastQuestion] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [copiedId, copy] = useCopy();

  useEffect(() => () => abortRef.current?.abort(), []);

  if (capability.status !== "ready") {
    return (
      <div className="view">
        <header className="view-header">
          <div>
            <h1>Consult</h1>
            <p className="view-sub">One question, several models, each with this project's key files and git state.</p>
          </div>
        </header>
        {capability.status === "needs_ok" && settings !== null ? (
          <AllowSettings request={settings} onAllowed={onSettingsAllowed} onServerGone={onServerGone} />
        ) : (
          <div className="panel">
            <EmptyState icon="consult" title="No model to ask yet" body={capability.detail} />
          </div>
        )}
      </div>
    );
  }

  /** Whoever hasn't answered by now won't. */
  const settle = (reason: string): void => {
    setStreaming(false);
    setColumns((prev) =>
      Object.fromEntries(
        Object.entries(prev).map(([name, col]) => [name, col.finishedAt === null ? { ...col, error: reason, finishedAt: Date.now() } : col])
      )
    );
  };

  const stop = (): void => {
    abortRef.current?.abort();
    settle("stopped");
  };

  const receive = (event: string, data: Record<string, unknown>): void => {
    const provider = text(data["provider"]);
    if (event === "provider:start" && provider !== null) {
      setColumns((prev) => ({ ...prev, [provider]: { provider, answer: null, error: null, startedAt: Date.now(), finishedAt: null } }));
    } else if (event === "provider:answer" && provider !== null) {
      setColumns((prev) => ({
        ...prev,
        [provider]: {
          provider,
          answer: text(data["answer"]),
          error: text(data["error"]),
          startedAt: prev[provider]?.startedAt ?? Date.now(),
          finishedAt: Date.now(),
        },
      }));
    } else if (event === "diff") {
      setAgreement(comparison(text(data["diff"]) ?? ""));
    } else if (event === "error") {
      setNotice(text(data["message"]) ?? "The models could not be asked. Try again.");
    }
  };

  const submit = (): void => {
    const q = question.trim();
    if (q === "" || streaming) return;
    setColumns({});
    setAgreement(null);
    setNotice(null);
    setStreaming(true);
    setLastQuestion(q);
    const controller = new AbortController();
    abortRef.current = controller;
    streamSse("/api/internal/consult", {
      method: "POST",
      body: { question: q },
      signal: controller.signal,
      onEvent: (frame) => {
        const data: unknown = parseJsonData(frame);
        if (!controller.signal.aborted && typeof data === "object" && data !== null) receive(frame.event, data as Record<string, unknown>);
      },
    })
      .then(() => {
        if (!controller.signal.aborted) settle("could not answer");
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        settle("could not answer");
        if (err instanceof ServerGoneError) onServerGone();
        else setNotice(userMessage(err, "The question could not be sent. Try again."));
      });
  };

  const columnList = Object.values(columns);

  return (
    <div className="view">
      <header className="view-header">
        <div>
          <h1>Consult</h1>
          <p className="view-sub">
            One question, several models. Each gets this project&apos;s key files and git state, as they are now. Your chats and memory stay here.
          </p>
        </div>
        {providers.length > 0 && (
          <div className="header-actions provider-chips">
            {providers.map((p, index) => (
              <span key={index} className="chip mono">
                <Icon name={sourceIcon(p.type)} size={12} />
                {p.type}
                {p.model !== null ? <span className="chip-dim"> · {p.model}</span> : ""}
              </span>
            ))}
          </div>
        )}
      </header>

      <div className="composer">
        <textarea
          ref={textareaRef}
          className="composer-input"
          placeholder="Ask your models about this project…"
          aria-label="Consult question"
          rows={3}
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              submit();
            }
          }}
        />
        <div className="composer-bar">
          <span className="composer-hint">
            <kbd>⌘</kbd>
            <kbd>↵</kbd> to ask
          </span>
          <span className="composer-actions">
            {streaming && (
              <button type="button" className="btn btn-ghost" onClick={stop}>
                <Icon name="stop" size={13} />
                Stop
              </button>
            )}
            <button type="button" className="btn btn-primary" onClick={submit} disabled={streaming || question.trim() === ""}>
              <Icon name={streaming ? "refresh" : "consult"} size={14} className={streaming ? "spin" : undefined} />
              {streaming ? "Asking…" : "Ask"}
            </button>
          </span>
        </div>
      </div>

      {columnList.length === 0 && !streaming && lastQuestion === null && (
        <div className="suggestions" aria-label="Suggested questions">
          {SUGGESTIONS.map((s) => (
            <button
              key={s}
              type="button"
              className="suggestion"
              onClick={() => {
                setQuestion(s);
                textareaRef.current?.focus();
              }}
            >
              <Icon name="sparkle" size={12} />
              {s}
            </button>
          ))}
        </div>
      )}

      {notice !== null && (
        <div className="banner banner-warn" role="alert">
          <Icon name="info" size={15} />
          <span>{notice}</span>
        </div>
      )}

      {lastQuestion !== null && (columnList.length > 0 || streaming) && (
        <div className="asked">
          <span className="asked-label">Asked</span>
          <span className="asked-text">{lastQuestion}</span>
        </div>
      )}

      {columnList.length > 0 && (
        <div className="consult-columns" style={{ "--cols": Math.min(3, columnList.length) } as CSSProperties}>
          {columnList.map((col) => {
            const done = col.finishedAt !== null;
            return (
              <article key={col.provider} className={`panel consult-col${done ? " is-done" : " is-streaming"}`}>
                <div className="panel-title">
                  <span className="git-col-title mono">
                    <Icon name={sourceIcon(col.provider)} size={13} />
                    {col.provider}
                  </span>
                  <span className="panel-title-right">
                    {col.finishedAt !== null && <span className="panel-title-meta num">{formatDuration(col.finishedAt - col.startedAt)}</span>}
                    <span className={`chip${!done ? " chip-accent" : col.answer !== null ? " chip-ok" : ""}`}>
                      <span className={`led${done ? "" : " led-running"}`} aria-hidden="true" />{" "}
                      {!done ? "asking" : col.answer !== null ? "answered" : "no answer"}
                    </span>
                    {col.answer !== null && (
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => copy(col.provider, col.answer ?? "")}
                        aria-label={`Copy ${col.provider} answer`}
                        data-tip={copiedId === col.provider ? "Copied" : "Copy"}
                      >
                        <Icon name={copiedId === col.provider ? "check" : "copy"} size={13} />
                      </button>
                    )}
                  </span>
                </div>
                <div className="consult-answer">
                  {col.answer !== null ? (
                    <Markdown source={col.answer} />
                  ) : (
                    <span className="muted">
                      {!done ? "Waiting for the answer…" : col.error === "stopped" ? "Stopped before an answer came." : `This model ${col.error ?? "could not answer"}.`}
                    </span>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {agreement !== null && agreement !== "" && (
        <section className="panel" aria-label="How the answers compare">
          <Markdown source={agreement} compact />
        </section>
      )}
    </div>
  );
}
