import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import chatgpt from "../assets/agents/chatgpt.png";
import claude from "../assets/agents/claude.png";
import gemini from "../assets/agents/gemini.png";
import grok from "../assets/agents/grok.png";
import muse from "../assets/agents/muse.png";
import { EmptyState } from "../components/EmptyState";
import { Icon } from "../components/Icon";
import { SearchInput } from "../components/SearchInput";
import { api, ApiError, ServerGoneError } from "../lib/api";
import { formatRelative } from "../lib/format";
import { useMediaQuery, useNow } from "../lib/hooks";
import { counted, legend, search, ties } from "../lib/memory-map";
import type { MapAgent, MapKind, MapPoint, MemoryMap } from "../lib/types";
import type { ViewId } from "../lib/views";
import { MapScene } from "../map/MapScene";

/** The dashboard and the agents' servers are separate processes sharing one store, so the open page asks again. */
export const MAP_POLL_MS = 20_000;
const TIES = 7;
const nothing: MemoryMap = { points: [], links: [], reach: 1, hidden: 0 };
const icons: Record<MapAgent, string> = { chatgpt, claude, gemini, grok, muse };

type Problem = "failed" | "off";

/** Loads the map and keeps it current. The same memory keeps the same object, so the scene isn't disturbed. */
function useMemoryMap(onServerGone: () => void) {
  const [map, setMap] = useState<MemoryMap>();
  const [problem, setProblem] = useState<Problem>();
  const last = useRef("");
  const load = useCallback(async () => {
    try {
      const next = await api.map();
      const text = JSON.stringify(next);
      if (text !== last.current) setMap(next);
      last.current = text;
      setProblem(undefined);
    } catch (error) {
      if (error instanceof ServerGoneError) onServerGone();
      setProblem(error instanceof ApiError && error.status === 503 ? "off" : "failed");
    }
  }, [onServerGone]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState !== "hidden") void load();
    }, MAP_POLL_MS);
    return () => clearInterval(timer);
  }, [load]);
  return { map, problem, load };
}

export interface MapViewProps {
  /** The project this dashboard was opened for. */
  root?: string;
  /** The map is a night sky in the dark theme and a day sky in the light one. */
  theme: "dark" | "light";
  /** For a fact, with its number in Memory. */
  onNavigate: (view: ViewId, memory?: number) => void;
  onServerGone: () => void;
}

/** What the agents share across every project on this computer, as a place to walk around in.
    What an agent noted down for itself isn't on it: that is on the Memory page. */
export function MapView({ root, theme, onNavigate, onServerGone }: MapViewProps) {
  const { map: loaded, problem, load } = useMemoryMap(onServerGone);
  const map = loaded ?? nothing;
  const still = useMediaQuery("(prefers-reduced-motion: reduce)");
  const [chosenId, setChosenId] = useState<string>();
  const [query, setQuery] = useState("");
  /** Nothing chosen: the results come and go with the search. */
  const [listing, setListing] = useState<boolean>();
  const [off, setOff] = useState<ReadonlySet<MapKind>>(new Set());
  const page = useRef<HTMLElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const lister = useRef<HTMLButtonElement>(null);

  const chosen = useMemo(() => {
    const index = map.points.findIndex(({ id }) => id === chosenId);
    return index > 0 ? index : undefined;
  }, [chosenId, map]);
  const point = chosen === undefined ? undefined : map.points[chosen];
  const typed = query.trim() !== "";
  const listed = listing ?? typed;
  const found = useMemo(() => search(map, query).filter((index) => !off.has(map.points[index]?.kind ?? "core")), [map, off, query]);
  const matches = useMemo(() => {
    if (!typed) return undefined;
    const lit = new Set(found);
    return map.points.map((_, index) => lit.has(index));
  }, [found, map, typed]);
  const hidden = useMemo(() => (off.size ? map.points.map(({ kind }) => off.has(kind)) : undefined), [map, off]);

  const choose = useCallback((index?: number) => setChosenId(index === undefined ? undefined : map.points[index]?.id), [map]);
  const look = (words: string) => {
    setQuery(words);
    // New words bring back results that were put away.
    setListing((now) => now || undefined);
  };
  const open = (index: number) => {
    // A link in a card can lead to a kind that is switched off.
    setOff((old) => new Set([...old].filter((kind) => kind !== map.points[index]?.kind)));
    setQuery("");
    setListing(undefined);
    choose(index);
    // The button that was pressed is gone, so the keyboard continues in the card.
    requestAnimationFrame(() => card.current?.focus());
  };
  const close = () => {
    setChosenId(undefined);
    page.current?.querySelector<HTMLElement>(".map__scene")?.focus({ preventScroll: true });
  };
  const toggle = (kind: MapKind) => {
    if (point?.kind === kind) setChosenId(undefined);
    setOff((old) => {
      const next = new Set(old);
      if (!next.delete(kind)) next.add(kind);
      return next;
    });
  };
  const parts = legend(map);

  if (problem === "off" && !loaded) {
    return (
      <div className="view">
        <EmptyState icon="map" title="The map is unavailable in this run" body="The local store is off, so there is no saved memory to show." />
      </div>
    );
  }
  return (
    <section
      ref={page}
      className="map"
      aria-label="Map"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        if (listed) {
          // The keyboard may be on one of the results, which are gone now.
          if ((event.target as Element).closest(".map__results")) lister.current?.focus();
          setListing(false);
        } else if (point) close();
      }}
    >
      <MapScene
        map={map}
        chosen={chosen}
        matches={matches}
        hidden={hidden}
        card={!!point}
        still={still}
        day={theme === "light"}
        label={`Map of memory: ${parts.map(({ kind, count }) => `${count} ${counted(count, kind)}`).join(", ") || "nothing saved yet"}`}
        onChoose={choose}
      />
      <div className="map__top">
        <h1>Map</h1>
        <div className="map__find">
          <SearchInput value={query} onChange={look} placeholder="Search memory" ariaLabel="Search memory" slashShortcut />
          <button ref={lister} type="button" className="btn" aria-expanded={listed} onClick={() => setListing(!listed)} disabled={map.points.length < 2}>
            <Icon name="list" size={14} /> List
          </button>
        </div>
        {listed && <Results map={map} found={found} onOpen={open} />}
        {problem && (
          <div className="map__problem" role="alert">
            <span>Your saved memory couldn’t be read.</span>
            <button type="button" className="btn" onClick={() => void load()}>
              Try again
            </button>
          </div>
        )}
      </div>
      {point && chosen !== undefined && (
        <div ref={card} className="map__card" key={point.id} role="group" aria-label={`${names[point.kind]}: ${point.title}`} tabIndex={-1}>
          <Card map={map} index={chosen} point={point} here={!point.root || point.root === root} onOpen={open} onClose={close} onNavigate={onNavigate} />
        </div>
      )}
      {parts.length > 0 && (
        <div className="map__legend">
          <div role="group" aria-label="Show on the map">
            {parts.map(({ kind, count }) => (
              <button key={kind} type="button" className="map__kind" aria-pressed={!off.has(kind)} onClick={() => toggle(kind)}>
                <Symbol kind={kind} />
                {count} {counted(count, kind)}
              </button>
            ))}
          </div>
          <p id="map-help">
            {map.hidden > 0 && `${map.hidden} older ${map.hidden === 1 ? "item isn’t" : "items aren’t"} shown. `}
            Drag to turn, scroll to zoom, click anything to open it.
          </p>
        </div>
      )}
      {loaded && !parts.length && (
        <div className="map__empty">
          <h2>Nothing is saved yet.</h2>
          <p>Ask a connected agent to save its session to a named thread, or import what it remembers about you. Both appear here with the agent they came from.</p>
          <button type="button" className="btn btn-primary" onClick={() => onNavigate("memory")}>
            Open Memory
          </button>
        </div>
      )}
    </section>
  );
}

const names: Record<MapKind, string> = {
  core: "Everything",
  project: "Project",
  thread: "Thread",
  decision: "Decision",
  fact: "Fact",
  task: "Task",
  agent: "Agent",
};

/** The same shapes as on the map, small enough for a list. */
function Symbol({ kind, agent }: { kind: MapKind; agent?: MapAgent }) {
  if (agent && agent in icons) return <img className="map__symbol" src={icons[agent]} alt="" width={20} height={20} />;
  return (
    <svg className={`map__symbol map__symbol--${kind}`} viewBox="0 0 20 20" width={20} height={20} aria-hidden="true">
      {(kind === "project" || kind === "core") && (
        <>
          <circle cx="10" cy="10" r="4.6" fill="currentColor" />
          <ellipse cx="10" cy="10" rx="8.8" ry="3" fill="none" stroke="currentColor" strokeWidth="1.3" transform="rotate(-18 10 10)" />
        </>
      )}
      {kind === "thread" && <circle cx="10" cy="10" r="4.6" fill="currentColor" />}
      {kind === "decision" && <path d="M4.6 8.2 7.4 4h5.2l2.8 4.2L10 16.6z" fill="currentColor" />}
      {kind === "fact" && <path d="M10 2.5 11.9 8.1 17.5 10 11.9 11.9 10 17.5 8.1 11.9 2.5 10 8.1 8.1z" fill="currentColor" />}
      {kind === "task" && <circle cx="10" cy="10" r="5.4" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray="25 9" />}
      {kind === "agent" && (
        <>
          <circle cx="10" cy="7.4" r="3" fill="currentColor" />
          <path d="M4 16.4c.6-3.4 2.9-5 6-5s5.4 1.6 6 5z" fill="currentColor" />
        </>
      )}
    </svg>
  );
}

function Results({ map, found, onOpen }: { map: MemoryMap; found: number[]; onOpen: (index: number) => void }) {
  return (
    <div className="map__results">
      {found.length === 0 && <p>Nothing on the map matches that.</p>}
      <ul>
        {found.map((index) => {
          const point = map.points[index];
          return point ? (
            <li key={point.id}>
              <button type="button" onClick={() => onOpen(index)}>
                <Symbol kind={point.kind} agent={point.agent} />
                <span>
                  <strong>{point.title}</strong>
                  <small>{point.note}</small>
                </span>
              </button>
            </li>
          ) : null;
        })}
      </ul>
    </div>
  );
}

interface CardProps {
  map: MemoryMap;
  index: number;
  point: MapPoint;
  /** False when it belongs to a project this dashboard wasn't opened for. */
  here: boolean;
  onOpen: (index: number) => void;
  onClose: () => void;
  onNavigate: MapViewProps["onNavigate"];
}
function Card({ map, index, point, here, onOpen, onClose, onNavigate }: CardProps) {
  const now = useNow(30_000);
  const near = ties(map, index);
  const [all, setAll] = useState(false);
  const { kind, title, text } = point;
  // A fact or a decision is its own title, which may be shortened.
  const spoken = kind === "fact" || kind === "decision";
  const words = spoken ? (text ?? title) : text;
  const page = kind === "fact" ? "memory" : kind === "task" ? "tasks" : undefined;
  const go = () => {
    if (page === "memory") onNavigate(page, Number(point.id.replace("fact:", "")));
    else if (page) onNavigate(page);
  };
  return (
    <>
      <header>
        <Symbol kind={kind} agent={point.agent} />
        <div>
          <span>{names[kind]}</span>
          {!spoken && <h2>{title}</h2>}
        </div>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
          <Icon name="close" size={14} />
        </button>
      </header>
      {words !== undefined && <p className={`map__words map__words--${kind}`}>{words}</p>}
      <p className="map__note">
        {point.note}
        {point.at !== undefined && <span>Last changed {formatRelative(point.at, now)}</span>}
      </p>
      {near.length > 0 && (
        <ul className="map__ties" aria-label="Connected to">
          {near.slice(0, all ? undefined : TIES).map((other) => {
            const item = map.points[other];
            return item ? (
              <li key={item.id}>
                <button type="button" onClick={() => onOpen(other)}>
                  <Symbol kind={item.kind} agent={item.agent} />
                  <span>{item.title}</span>
                </button>
              </li>
            ) : null;
          })}
          {!all && near.length > TIES && (
            <li>
              <button type="button" className="map__more" onClick={() => setAll(true)}>
                Show {near.length - TIES} more
              </button>
            </li>
          )}
        </ul>
      )}
      {page && here && (
        <button type="button" className="btn" onClick={go}>
          Open in {page === "memory" ? "Memory" : "Tasks"}
        </button>
      )}
    </>
  );
}
