import { BlurView } from "expo-blur";
import type { ReactNode } from "react";
import { Platform, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { themed, useLook } from "./look";

/** Frosted glass over the scene. Android can't blur a live GPU surface, so there the tint alone hides what's behind. */
export function Glass({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const styles = useStyles();
  const { dark } = useLook();
  return (
    <View style={[styles.glass, style]}>
      <BlurView intensity={34} tint={dark ? "dark" : "light"} style={StyleSheet.absoluteFill} />
      <View style={[StyleSheet.absoluteFill, styles.tint]} />
      {children}
    </View>
  );
}

const useStyles = themed(({ color }) =>
  StyleSheet.create({
    glass: { overflow: "hidden", borderRadius: 20, borderCurve: "continuous", borderWidth: StyleSheet.hairlineWidth, borderColor: color.line },
    tint: { backgroundColor: Platform.OS === "android" ? color.solid : color.panel },
  }),
);
