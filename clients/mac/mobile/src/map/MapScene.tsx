import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, type GestureResponderEvent } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, type SharedValue } from "react-native-reanimated";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";
import type { MemoryMap } from "../../../shared/voice";
import { GPUView, type Picture } from "../scene/GPUView";
import { useStudio } from "../scene/studio";
import type { Tools } from "../scene/tools";
import { createRoom, renderMap, type Room } from "./renderer";
import { daylight } from "../scene/stage";
import { advanceMap, choose, createMapStage, mapCamera, nameMap, orbit, pick, show, TALL, zoom, type MapName, type MapStage } from "./stage";
import { useDaylight, useLook, useSeen } from "../ui/look";

/** The most names at once. More would hide the map on a phone. */
const NAMES = 14;
const WIDTH = 260;
/** Fingers cover more than a pointer does. */
const FINGER = 24;

/** Kept with the graphics device it belongs to, so opening the map again is instant. */
const rooms = new WeakMap<Tools, Room>();
function roomFor(tools: Tools): Room {
  const room = rooms.get(tools) ?? createRoom(tools);
  rooms.set(tools, room);
  return room;
}

interface MapSceneProps {
  map: MemoryMap;
  /** Its place in the map. */
  chosen?: number;
  /** Switched off, so not on the map at all. */
  hidden?: boolean[];
  /** How much of the screen a card covers, from the bottom. */
  covered: number;
  still: boolean;
  /** Nothing when the tap hit empty space. */
  onChoose: (index?: number) => void;
}

const focus = (_width: number, height: number) => height / (2 * TALL);

/** Memory in 3D. Drag to walk around it, pinch to come closer, tap to choose. */
export function MapScene({ map, chosen, hidden, covered, still, onChoose }: MapSceneProps) {
  const studio = useStudio();
  const room = useMemo(() => studio && roomFor(studio), [studio]);
  const [named, setNamed] = useState<number[]>([]);
  const light = useDaylight();
  const stage = useSharedValue<MapStage | null>(null);
  const content = useSharedValue({ version: 0, map });
  const shown = useSharedValue(-1);
  const wish = useSharedValue({ chosen, hidden, covered });
  const names = useSharedValue<MapName[]>([]);
  const listed = useSharedValue("");
  const size = useSharedValue({ width: 1, height: 1 });
  const touch = useRef({ x: 0, y: 0, apart: 0, moved: 0 });

  useEffect(() => {
    content.set((old) => ({ version: old.version + 1, map }));
  }, [content, map]);
  useEffect(() => {
    wish.set({ chosen, hidden, covered });
  }, [chosen, covered, hidden, wish]);

  const draw = useCallback(
    ({ tools, frame, target, elapsed, density }: Picture<Room>) => {
      "worklet";
      const current = stage.get() ?? createMapStage(light.get());
      stage.set(current);
      current.day = daylight(current.day, light.get(), elapsed, still);
      const latest = content.get();
      if (latest.version !== shown.get()) {
        show(current, latest.map);
        shown.set(latest.version);
      }
      const wanted = wish.get();
      if (wanted.chosen !== current.chosen) choose(current, wanted.chosen);
      current.hidden = wanted.hidden;
      current.covered = [0, wanted.covered];
      advanceMap(current, elapsed, frame.width / frame.height, still);
      const camera = mapCamera(current);
      renderMap(tools, frame, target, current, camera, density);
      const [width, height] = [frame.width / density, frame.height / density];
      size.set({ width, height });
      const next = nameMap(current, { camera, width, height, elapsed, most: NAMES, still });
      names.set(next);
      const list = next.map(({ index }) => index).sort((a, b) => a - b);
      if (list.join() !== listed.get()) {
        listed.set(list.join());
        scheduleOnRN(setNamed, list);
      }
    },
    [content, light, listed, names, shown, size, stage, still, wish],
  );

  const turn = (across: number, down: number, closer: number) => {
    scheduleOnUI(() => {
      "worklet";
      const current = stage.get();
      if (!current) return;
      if (across || down) orbit(current, -across / 170, down / 260);
      if (closer !== 1) zoom(current, closer);
    });
  };
  const tap = (x: number, y: number) => {
    scheduleOnUI(() => {
      "worklet";
      const current = stage.get();
      if (current) scheduleOnRN(onChoose, pick(current, x, y, { camera: mapCamera(current), ...size.get() }, FINGER));
    });
  };
  /** The middle of all fingers, and how far apart the first two are. */
  const fingers = ({ nativeEvent }: GestureResponderEvent) => {
    const [a = nativeEvent, b] = nativeEvent.touches;
    return b ? { x: (a.pageX + b.pageX) / 2, y: (a.pageY + b.pageY) / 2, apart: Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY) } : { x: a.pageX, y: a.pageY, apart: 0 };
  };

  return (
    <GPUView
      tools={room}
      focus={focus}
      draw={draw}
      still={still}
      testID="map"
      onResponderGrant={(event) => {
        touch.current = { ...fingers(event), moved: 0 };
      }}
      onResponderMove={(event) => {
        const last = touch.current;
        const next = fingers(event);
        const same = !!last.apart === !!next.apart;
        // A finger that joins or leaves moves the middle, which is not a drag.
        const [across, down] = same ? [next.x - last.x, next.y - last.y] : [0, 0];
        const moved = last.moved + Math.hypot(across, down) + (same ? 0 : 20);
        touch.current = { ...next, moved };
        if (moved > 6) turn(across, down, same && last.apart && next.apart ? last.apart / next.apart : 1);
      }}
      onResponderRelease={({ nativeEvent: { pageX, pageY } }) => {
        if (touch.current.moved <= 6) tap(pageX, pageY);
      }}
    >
      {named.map((index) => {
        const point = map.points[index];
        return point ? <Name key={point.id} title={point.title} index={index} names={names} /> : null;
      })}
    </GPUView>
  );
}

function Name({ title, index, names }: { title: string; index: number; names: SharedValue<MapName[]> }) {
  const { type } = useLook();
  const seen = useSeen();
  const place = useAnimatedStyle(() => {
    const at = names.get().find((name) => name.index === index);
    return { opacity: at ? at.light * (at.strong ? 0.96 : 0.8) * seen.get() : 0, transform: [{ translateX: (at?.x ?? 0) - WIDTH / 2 }, { translateY: (at?.y ?? 0) - 9 }] };
  });
  return (
    <Animated.View style={[styles.name, place]} pointerEvents="none">
      {/* Larger text would make the names cover each other. The list has them at any size. */}
      <Animated.Text style={type.label} numberOfLines={1} maxFontSizeMultiplier={1.15}>
        {title.length > 34 ? title.slice(0, 32).trim() + "…" : title}
      </Animated.Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({ name: { position: "absolute", left: 0, top: 0, width: WIDTH, alignItems: "center" } });
