import { useCallback, useEffect, useState, type ReactNode } from "react";
import { AppState, PixelRatio, StyleSheet, View, type LayoutChangeEvent, type ViewProps } from "react-native";
import { useFrameCallback, useSharedValue } from "react-native-reanimated";
import { Canvas, useCanvasRef, type RNCanvasContext } from "react-native-webgpu";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";
import { count, createPace, sharpness, type Pace } from "./pace";
import { createFrame, type Frame, type Tools } from "./tools";

export interface Picture<T> {
  tools: T;
  frame: Frame;
  target: GPUTextureView;
  /** Seconds since the last one. */
  elapsed: number;
  /** Pixels drawn per point. */
  density: number;
}

interface Live<T> {
  tools: T;
  frame: Frame;
  context: RNCanvasContext;
  density: number;
}

function discard({ textures }: Frame) {
  "worklet";
  for (const texture of textures) texture.destroy();
}

interface GPUViewProps<T> extends ViewProps {
  /** Missing until the graphics device is ready. */
  tools?: T;
  /** Pixels that something one unit wide covers at distance 1, for a view of this size. */
  focus: (width: number, height: number) => number;
  /** Draws one picture. A worklet, so it runs on the UI thread and stays smooth while the app is busy. */
  draw: (picture: Picture<T>) => void;
  still: boolean;
  /** Stops drawing, such as while something covers it. */
  paused?: boolean;
  /** Shown until the first picture. */
  cover?: ReactNode;
  children?: ReactNode;
}

/** A live 3D view that finds the sharpness its phone can keep up with. */
export function GPUView<T extends Tools>({ tools, focus, draw, still, paused = false, cover, children, onLayout, ...view }: GPUViewProps<T>) {
  const canvas = useCanvasRef();
  const [size, setSize] = useState<{ width: number; height: number }>();
  const [drawn, setDrawn] = useState(false);
  const [level, setLevel] = useState(0);
  const live = useSharedValue<Live<T> | null>(null);
  const waited = useSharedValue(0);
  const pace = useSharedValue<Pace | null>(null);

  useEffect(() => {
    if (!tools || !size) return;
    const context = canvas.current?.getContext("webgpu");
    if (!context) return;
    const scale = Math.min(PixelRatio.get(), sharpness[level] ?? 1);
    const [width, height] = [Math.round(size.width * scale), Math.round(size.height * scale)];
    context.canvas.width = width;
    context.canvas.height = height;
    context.configure({ device: tools.device, format: navigator.gpu.getPreferredCanvasFormat(), alphaMode: "opaque" });
    const frame = createFrame(tools, width, height, focus(width, height));
    live.set({ tools, frame, context, density: width / size.width });
    setDrawn(true);
    return () => {
      live.set(null);
      // Freed where they are used, after the line above has arrived there. Otherwise the next picture could still need them.
      scheduleOnUI(discard, frame);
    };
  }, [canvas, focus, level, live, size, tools]);

  const soften = useCallback(() => setLevel((now) => Math.min(now + 1, sharpness.length - 1)), []);
  const clock = useFrameCallback(({ timeSincePreviousFrame }) => {
    const now = live.get();
    // Sixty pictures a second are plenty, and half as many when nothing should move.
    waited.set(waited.get() + (timeSincePreviousFrame ?? 16) / 1000);
    if (!now || waited.get() < (still ? 1 / 31 : 1 / 62)) return;
    const elapsed = waited.get();
    waited.set(0);
    const speed = pace.get() ?? createPace();
    if (count(speed, elapsed)) scheduleOnRN(soften);
    pace.set(speed);
    draw({ tools: now.tools, frame: now.frame, target: now.context.getCurrentTexture().createView(), elapsed, density: now.density });
    now.context.present();
  });

  useEffect(() => {
    clock.setActive(!paused);
    const listener = AppState.addEventListener("change", (state) => clock.setActive(state === "active" && !paused));
    return () => listener.remove();
  }, [clock, paused]);

  return (
    <View
      style={StyleSheet.absoluteFill}
      {...view}
      onLayout={(event: LayoutChangeEvent) => {
        const { width, height } = event.nativeEvent.layout;
        setSize({ width, height });
        onLayout?.(event);
      }}
      // What it shows is also said in words elsewhere.
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      onStartShouldSetResponder={() => true}
    >
      <Canvas ref={canvas} style={StyleSheet.absoluteFill} android={{ opaque: true }} />
      {children}
      {drawn ? null : cover}
    </View>
  );
}
