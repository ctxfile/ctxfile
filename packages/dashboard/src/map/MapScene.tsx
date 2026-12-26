import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { MemoryMap } from "../lib/types";
import { flatPainter } from "./flat";
import { gpuPainter, openStudio } from "./gpu";
import type { Painter } from "./look";
import { onLoss } from "./loss";
import { count, createPace, sharpness } from "./pace";
import { advanceMap, choose, createMapStage, daylight, mapCamera, nameMap, orbit, pick, show, zoom, type MapStage } from "./stage";

/** Fingers cover more than a pointer does. */
const REACH = { mouse: 13, touch: 24 };
/** Matches the card in the styles. */
const CARD = { beside: 760, width: 364, height: 0.46 };
/** How far a pointer may move and still count as a click. */
const SLIP = 5;

interface MapSceneProps {
  map: MemoryMap;
  /** Its place in the map. */
  chosen?: number;
  /** When set, only these stay lit. */
  matches?: boolean[];
  /** Switched off, so not on the map at all. */
  hidden?: boolean[];
  /** A card is showing. The map moves out of its way: to the left, or up when there is no room beside it. */
  card: boolean;
  still: boolean;
  /** The light theme. The scene turns from night to day when it changes. */
  day: boolean;
  label: string;
  /** Nothing when the click hit empty space. */
  onChoose: (index?: number) => void;
}
/** With reduced motion nothing moves by itself. A few pictures show every change, names included, and then drawing rests. */
const SETTLE = 6;

interface Size {
  width: number;
  height: number;
}

interface Opening {
  plain: boolean;
  /** False once the map was closed again. The canvas may already belong to a newer one by then. */
  wanted: () => boolean;
}
async function openPainter(canvas: HTMLCanvasElement, { plain, wanted }: Opening): Promise<{ painter?: Painter; device?: GPUDevice }> {
  const studio = plain ? undefined : await openStudio();
  if (!wanted()) return {};
  const painter = studio && gpuPainter(studio, canvas);
  return painter ? { painter, device: studio.device } : { painter: await flatPainter(canvas) };
}

/** Memory in 3D. Drag to walk around it, scroll to come closer, click to choose. */
export function MapScene(props: MapSceneProps) {
  const { map, label, onChoose } = props;
  const canvas = useRef<HTMLCanvasElement>(null);
  const [stage] = useState(() => createMapStage(props.day ? 1 : 0));
  const latest = useRef(props);
  const size = useRef<Size>({ width: 1, height: 1 });
  const names = useRef(new Map<number, HTMLSpanElement>());
  const [named, setNamed] = useState<number[]>([]);
  // The computer can take the graphics card away, for example after sleep. After a few times the plain drawing takes over.
  const [losses, setLosses] = useState(0);
  const wake = useRef(() => {});

  useEffect(() => {
    latest.current = props;
    wake.current();
  });
  useEffect(() => show(stage, map), [map, stage]);

  const step = useCallback(
    (elapsed: number) => {
      const { chosen, matches, hidden, card, still: calm, day } = latest.current;
      const { width, height } = size.current;
      if (chosen !== stage.chosen) choose(stage, chosen);
      stage.matches = matches;
      stage.hidden = hidden;
      stage.covered = !card ? [0, 0] : width < CARD.beside ? [0, CARD.height] : [CARD.width / width, 0];
      stage.day = daylight(stage.day, day ? 1 : 0, elapsed, calm);
      advanceMap(stage, elapsed, width / height, calm);
      const camera = mapCamera(stage);
      const next = nameMap(stage, { camera, width, height, elapsed, most: width < 700 ? 12 : 22, still: calm });
      for (const { index, x, y, light, strong } of next) {
        const name = names.current.get(index);
        if (!name) continue;
        name.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -50%)`;
        name.style.opacity = (light * (strong ? 0.97 : 0.82)).toFixed(3);
      }
      const list = next.map(({ index }) => index).sort((a, b) => a - b);
      setNamed((old) => (old.length === list.length && old.every((index, at) => index === list[at]) ? old : list));
      return camera;
    },
    [stage],
  );

  useEffect(() => {
    const view = canvas.current;
    const room = view?.parentElement;
    if (!view || !room) return;
    let closed = false;
    let request = 0;
    let painter: Painter | undefined;
    let forget = () => {};
    let level = 0;
    let density = 1;
    const fit = () => {
      size.current = { width: Math.max(room.clientWidth, 1), height: Math.max(room.clientHeight, 1) };
      const { width, height } = size.current;
      if (!painter) return;
      density = Math.min(window.devicePixelRatio || 1, sharpness[level] ?? 1, painter.limit / Math.max(width, height));
      painter.resize(Math.max(1, Math.round(width * density)), Math.max(1, Math.round(height * density)));
      wake.current();
    };
    const pace = createPace();
    let last = 0;
    let left = SETTLE;
    const draw = (now: number) => {
      request = latest.current.still && left <= 0 ? 0 : requestAnimationFrame(draw);
      const elapsed = last ? (now - last) / 1000 : 1 / 60;
      // Sixty pictures a second are plenty.
      if (last && elapsed < 1 / 62) return;
      last = now;
      left -= 1;
      if (count(pace, elapsed) && level < sharpness.length - 1) {
        level += 1;
        fit();
      }
      const camera = step(elapsed);
      painter?.paint(stage, camera, density);
    };
    // Pages in the background draw slowly, which says nothing about the computer.
    const sharpen = () => {
      if (document.visibilityState !== "visible") return;
      level = 0;
      Object.assign(pace, createPace());
      fit();
    };
    document.addEventListener("visibilitychange", sharpen);
    const watcher = new ResizeObserver(fit);
    watcher.observe(room);
    fit();
    void openPainter(view, { plain: losses > 2, wanted: () => !closed }).then(({ painter: opened, device }) => {
      if (closed) {
        opened?.close();
        return;
      }
      painter = opened;
      wake.current = () => {
        left = SETTLE;
        if (request) return;
        last = 0;
        request = requestAnimationFrame(draw);
      };
      fit();
      wake.current();
      if (device) forget = onLoss(device, () => setLosses((times) => times + 1));
    });
    return () => {
      closed = true;
      forget();
      wake.current = () => {};
      cancelAnimationFrame(request);
      watcher.disconnect();
      document.removeEventListener("visibilitychange", sharpen);
      painter?.close();
    };
  }, [losses, stage, step]);

  // React listens to the wheel without the right to stop the page from scrolling or zooming.
  useEffect(() => {
    const room = canvas.current?.parentElement;
    const turn = (event: WheelEvent) => {
      event.preventDefault();
      // Pinching on a trackpad arrives as a wheel with the control key held.
      const lines = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 24 : 1;
      zoom(stage, Math.exp(Math.max(-60, Math.min(event.deltaY * lines, 60)) * (event.ctrlKey ? 0.012 : 0.0028)));
      wake.current();
    };
    room?.addEventListener("wheel", turn, { passive: false });
    return () => room?.removeEventListener("wheel", turn);
  }, [stage]);

  const handlers = usePointers({ stage, size, wake, onChoose });
  const press = (event: KeyboardEvent) => {
    const turns: Record<string, () => void> = {
      ArrowLeft: () => orbit(stage, -0.22, 0),
      ArrowRight: () => orbit(stage, 0.22, 0),
      ArrowUp: () => orbit(stage, 0, 0.14),
      ArrowDown: () => orbit(stage, 0, -0.14),
      "+": () => zoom(stage, 0.85),
      "=": () => zoom(stage, 0.85),
      "-": () => zoom(stage, 1.18),
    };
    const move = event.metaKey || event.ctrlKey || event.altKey ? undefined : turns[event.key];
    if (!move) return;
    event.preventDefault();
    event.stopPropagation();
    move();
    wake.current();
  };

  return (
    <div className="map__scene" role="application" aria-label={label} aria-describedby="map-help" tabIndex={0} onKeyDown={press} {...handlers}>
      {/* A canvas keeps the first way of drawing it was asked for, so starting over needs a new one. */}
      <canvas key={losses} ref={canvas} aria-hidden="true" />
      {named.map((index) => {
        const point = map.points[index];
        const strong = point?.kind === "project" || point?.kind === "agent";
        return point ? (
          <span
            key={point.id}
            className="map__name"
            data-strong={strong || undefined}
            aria-hidden="true"
            ref={(element) => {
              if (element) names.current.set(index, element);
              else names.current.delete(index);
            }}
          >
            {point.title.length > 34 ? `${point.title.slice(0, 32).trim()}…` : point.title}
          </span>
        ) : null;
      })}
    </div>
  );
}

interface Pointer {
  x: number;
  y: number;
}
interface Pointers extends Pick<MapSceneProps, "onChoose"> {
  stage: MapStage;
  size: { current: Size };
  wake: { current: () => void };
}
/** One pointer turns the map or chooses, and two come closer or move away. */
function usePointers({ stage, size, wake, onChoose }: Pointers) {
  const down = useRef(new Map<number, Pointer>());
  const moved = useRef(0);
  const at = ({ clientX, clientY, currentTarget }: PointerEvent): Pointer => {
    const { left, top } = currentTarget.getBoundingClientRect();
    return { x: clientX - left, y: clientY - top };
  };
  const under = ({ x, y }: Pointer, kind: string) => pick(stage, x, y, { camera: mapCamera(stage), ...size.current }, kind === "mouse" ? REACH.mouse : REACH.touch);
  const shape = () => {
    const [a, b] = [...down.current.values()];
    if (!a) return undefined;
    return b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, apart: Math.hypot(a.x - b.x, a.y - b.y) } : { ...a, apart: 0 };
  };
  const release = (event: PointerEvent) => {
    down.current.delete(event.pointerId);
    // Lifting one of two fingers is the end of a pinch, not a click.
    if (down.current.size) moved.current = SLIP + 1;
  };
  return {
    onPointerDown: (event: PointerEvent) => {
      if (event.button !== 0) return;
      if (!down.current.size) moved.current = 0;
      else moved.current = SLIP + 1;
      down.current.set(event.pointerId, at(event));
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove: (event: PointerEvent) => {
      const next = at(event);
      if (!down.current.has(event.pointerId)) {
        if (event.pointerType !== "mouse") return;
        const before = stage.hovered;
        stage.hovered = under(next, "mouse");
        if (stage.hovered !== before) wake.current();
        (event.currentTarget as HTMLElement).dataset.over = stage.hovered ? "point" : "";
        return;
      }
      const before = shape();
      down.current.set(event.pointerId, next);
      const after = shape();
      if (!before || !after) return;
      const [across, along] = [after.x - before.x, after.y - before.y];
      moved.current += Math.hypot(across, along);
      if (moved.current <= SLIP) return;
      stage.hovered = undefined;
      orbit(stage, -across / 170, along / 260);
      if (before.apart && after.apart) zoom(stage, before.apart / after.apart);
      wake.current();
    },
    onPointerUp: (event: PointerEvent) => {
      const clicked = down.current.has(event.pointerId) && moved.current <= SLIP;
      release(event);
      if (clicked) onChoose(under(at(event), event.pointerType));
    },
    onPointerCancel: release,
    onPointerLeave: () => {
      stage.hovered = undefined;
      wake.current();
    },
  };
}
