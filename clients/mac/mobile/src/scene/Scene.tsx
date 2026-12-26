import { useCallback, useEffect, useRef } from "react";
import { Image, StyleSheet, type GestureResponderEvent } from "react-native";
import Animated, { FadeOut, useSharedValue, type SharedValue } from "react-native-reanimated";
import type { Levels } from "../remote/sound";
import { createCamera, place, type Camera } from "./camera";
import { GPUView, type Picture } from "./GPUView";
import { render, type Studio } from "./renderer";
import { useDaylight, useLook } from "../ui/look";
import { advance, createStage, daylight, drag, type Body, type Mood, type Stage } from "./stage";
import { useStudio } from "./studio";

const posters: { dark: number; light: number } = { dark: require("../../assets/scene.jpg"), light: require("../../assets/scene-light.jpg") };

/** Where an agent's name belongs on screen, in points. */
export interface Spot {
  x: number;
  y: number;
}

/** Just below each agent, in a view of this size. */
function under(bodies: Body[], camera: Camera, width: number, height: number): Spot[] {
  "worklet";
  return bodies.map(({ position: [x, y, z] }) => {
    const at = place(camera, [x, y - 0.56, z]);
    return { x: at.x * width, y: at.y * height };
  });
}

const focus = (width: number, height: number) => width / (2 * createCamera([0, 0], 0, width / height).half[0]);

interface SceneProps {
  mood: Mood;
  /** A tap that wasn't a drag. */
  onTap?: () => void;
  levels: () => Levels;
  places: SharedValue<Spot[]>;
  paused?: boolean;
}

/** The room all agents are in. */
export function Scene({ mood, levels, places, onTap, paused }: SceneProps) {
  const studio = useStudio();
  const { dark } = useLook();
  const light = useDaylight();
  const stage = useSharedValue<Stage | null>(null);
  const feeling = useSharedValue(mood);
  const sound = useSharedValue<Levels>({ you: 0, voice: 0 });
  const pull = useSharedValue({ x: 0, y: 0 });
  const touch = useRef({ x: 0, y: 0, moved: 0 });

  useEffect(() => {
    feeling.set(mood);
  }, [feeling, mood]);

  const draw = useCallback(
    ({ tools, frame, target, elapsed, density }: Picture<Studio>) => {
      "worklet";
      const current = stage.get() ?? createStage(light.get());
      stage.set(current);
      current.day = daylight(current.day, light.get(), elapsed, feeling.get().still);
      const { x, y } = pull.get();
      drag(current, x, y);
      advance(current, elapsed, feeling.get(), sound.get());
      const camera = createCamera(current.turn, current.time, frame.width / frame.height);
      render(tools, frame, target, current, camera);
      places.set(under(current.bodies, camera, frame.width / density, frame.height / density));
    },
    [feeling, light, places, pull, sound, stage],
  );

  useEffect(() => {
    const timer = setInterval(() => {
      sound.set(levels());
    }, 33);
    return () => clearInterval(timer);
  }, [levels, sound]);

  const point = ({ nativeEvent: { pageX, pageY } }: GestureResponderEvent) => ({ x: pageX, y: pageY });
  return (
    <GPUView
      tools={studio}
      focus={focus}
      draw={draw}
      still={mood.still}
      paused={paused}
      testID="scene"
      onLayout={({ nativeEvent: { layout: { width, height } } }) => {
        // The picture shows everyone in their seats. Without live graphics, their names still belong there.
        if (width && height) places.set(under(createStage().bodies, createCamera([0, 0], 0, width / height), width, height));
      }}
      onResponderGrant={(event) => {
        touch.current = { ...point(event), moved: 0 };
      }}
      onResponderMove={(event) => {
        const [across, down] = [point(event).x - touch.current.x, point(event).y - touch.current.y];
        pull.set({ x: -across / 220, y: down / 320 });
        touch.current.moved = Math.max(touch.current.moved, Math.hypot(across, down));
      }}
      onResponderRelease={() => {
        pull.set({ x: 0, y: 0 });
        if (touch.current.moved < 8) onTap?.();
      }}
      onResponderTerminate={() => pull.set({ x: 0, y: 0 })}
      cover={
        <Animated.View style={StyleSheet.absoluteFill} exiting={FadeOut.duration(700)}>
          <Image source={dark ? posters.dark : posters.light} style={styles.poster} resizeMode="cover" />
        </Animated.View>
      }
    />
  );
}

const styles = StyleSheet.create({ poster: { width: "100%", height: "100%" } });
