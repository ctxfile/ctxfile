import * as Haptics from "expo-haptics";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { Pressable, StyleSheet, Text, type StyleProp, type ViewStyle } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { themed, useLook } from "./look";

export type IconName = Exclude<SymbolViewProps["name"], string>;

interface ButtonProps {
  label: string;
  onPress: () => void;
  icon?: IconName;
  /** Shows only the icon. The label is still read out. */
  compact?: boolean;
  /** A row says something and opens more about it. Its icon comes last. */
  look?: "main" | "glass" | "danger" | "row";
  /** For a switch-like button, such as mute. */
  on?: boolean;
  disabled?: boolean;
  hint?: string;
  style?: StyleProp<ViewStyle>;
}

/** Every button in the app: at least 44 points, gives under the finger, and answers with a tap you can feel. */
export function Button({ label, onPress, icon, compact, look = "glass", on, disabled, hint, style }: ButtonProps) {
  const styles = useStyles();
  const { color } = useLook();
  const filled = look === "main" || !!on;
  const pressed = useSharedValue(0);
  const shown = useAnimatedStyle(() => ({
    opacity: withTiming(disabled ? 0.45 : 1, { duration: 180 }),
    transform: [{ scale: 1 - pressed.get() * 0.04 }],
  }));
  return (
    <Animated.View style={[styles.outer, shown, style]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={hint}
        accessibilityState={{ disabled: !!disabled, ...(on === undefined ? {} : { selected: on }) }}
        disabled={disabled}
        onPressIn={() => pressed.set(withTiming(1, { duration: 80 }))}
        onPressOut={() => pressed.set(withSpring(0, { duration: 300 }))}
        onPress={() => {
          void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
          onPress();
        }}
        style={[styles.button, compact ? styles.compact : styles.wide, look === "main" && styles.main, look === "danger" && styles.danger, look === "row" && styles.row, on && styles.on]}
      >
        {icon ? <SymbolView name={icon} size={look === "row" ? 14 : 20} tintColor={look === "row" ? color.frost : filled ? "#FFFFFF" : color.text} weight="semibold" accessible={false} /> : null}
        {compact ? null : <Text style={[styles.text, look === "row" && styles.rowText, filled && styles.filled]}>{label}</Text>}
      </Pressable>
    </Animated.View>
  );
}

const useStyles = themed(({ color, type }) =>
  StyleSheet.create({
    outer: { borderRadius: 26 },
    button: {
      minHeight: 52,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 9,
      borderRadius: 26,
      overflow: "hidden",
      backgroundColor: color.glass,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: color.line,
    },
    wide: { paddingHorizontal: 22, paddingVertical: 12 },
    compact: { width: 52 },
    main: { backgroundImage: color.main, borderColor: "rgba(255,255,255,0.28)" },
    danger: { backgroundColor: color.danger },
    row: { minHeight: 44, flexDirection: "row-reverse", justifyContent: "space-between", paddingHorizontal: 14, paddingVertical: 8, borderRadius: 14 },
    on: { backgroundColor: color.on },
    text: { ...type.button, flexShrink: 1, textAlign: "center" },
    rowText: { ...type.small, color: color.frost, fontWeight: "600", textAlign: "left" },
    /** Both ends of the fill keep white words readable, in either theme. */
    filled: { color: "#FFFFFF" },
  }),
);
