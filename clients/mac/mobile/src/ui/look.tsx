import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { Appearance, StyleSheet, useColorScheme } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withTiming, type SharedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import type { Theme } from "../../../shared/voice";
import { loadTheme, saveTheme } from "../remote/storage";
import { looks, type Look } from "./theme";

let chosen: Theme = "system";
const listeners = new Set<() => void>();

function apply(theme: Theme) {
  chosen = theme;
  Appearance.setColorScheme(theme === "system" ? "auto" : theme);
  for (const listener of listeners) listener();
}
/** Changes how the app looks, now and from the next start on. */
export function wear(theme: Theme) {
  apply(theme);
  saveTheme(theme).catch((error: unknown) => console.error("The look could not be saved", error));
}
/** Puts on what was chosen before, ahead of the first picture. */
export async function dress() {
  apply(await loadTheme());
}

const follow = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const useTheme = (): Theme => useSyncExternalStore(follow, () => chosen);

interface Room {
  look: Look;
  /** Where the 3D scenes are heading: 0 is night, 1 is day. They turn by themselves. */
  light: SharedValue<number>;
  /** How visible the words and buttons are. They are out of sight for a moment while their colors change. */
  seen: SharedValue<number>;
}
const RoomContext = createContext<Room | undefined>(undefined);

export function LookProvider({ children }: { children: ReactNode }) {
  const wanted = useColorScheme() === "light" ? "light" : "dark";
  const [shown, setShown] = useState<"light" | "dark">(wanted);
  const light = useSharedValue(wanted === "light" ? 1 : 0);
  const seen = useSharedValue(1);

  useEffect(() => {
    light.set(wanted === "light" ? 1 : 0);
    if (wanted === shown) return seen.set(withTiming(1, { duration: 280 }));
    seen.set(
      withTiming(0, { duration: 150 }, (finished) => {
        if (finished) scheduleOnRN(setShown, wanted);
      }),
    );
  }, [light, seen, shown, wanted]);

  const room = useMemo(() => ({ look: looks[shown], light, seen }), [light, seen, shown]);
  return <RoomContext value={room}>{children}</RoomContext>;
}

/** The colors and type of the current theme. */
export function useLook(): Look {
  return useContext(RoomContext)?.look ?? looks.dark;
}
export function useDaylight(): SharedValue<number> {
  const night = useSharedValue(0);
  return useContext(RoomContext)?.light ?? night;
}
export function useSeen(): SharedValue<number> {
  const always = useSharedValue(1);
  return useContext(RoomContext)?.seen ?? always;
}

/** Everything in front of a 3D scene. When the theme changes, this fades over while the scene itself turns. */
export function Front({ children, hidden = false }: { children: ReactNode; hidden?: boolean }) {
  const seen = useSeen();
  const shown = useAnimatedStyle(() => ({ opacity: seen.get() }));
  return (
    <Animated.View style={[StyleSheet.absoluteFill, shown]} pointerEvents="box-none" accessibilityElementsHidden={hidden} importantForAccessibility={hidden ? "no-hide-descendants" : "auto"}>
      {children}
    </Animated.View>
  );
}

/** Styles that depend on the theme. Each theme's are made once. */
export function themed<Styles>(make: (look: Look) => Styles): () => Styles {
  const made = new Map<Look, Styles>();
  return function useStyles() {
    const look = useLook();
    const styles = made.get(look) ?? make(look);
    made.set(look, styles);
    return styles;
  };
}
