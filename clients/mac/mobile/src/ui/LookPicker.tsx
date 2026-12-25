import * as Haptics from "expo-haptics";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Animated, { useAnimatedStyle, withTiming } from "react-native-reanimated";
import type { Theme } from "../../../shared/voice";
import { themed, useLook, useTheme, wear } from "./look";

const night = "linear-gradient(180deg, #0D1733, #2B1721)";
const day = "linear-gradient(180deg, #F7EDE6, #D1DEED)";
const choices: { theme: Theme; name: string; sky: string }[] = [
  { theme: "light", name: "Light", sky: day },
  { theme: "dark", name: "Dark", sky: night },
  { theme: "system", name: "Automatic", sky: day },
];

/** Small pictures of the scene by day, by night, and half of each. */
export function LookPicker() {
  const styles = useStyles();
  const theme = useTheme();
  return (
    <View style={styles.row} accessibilityRole="radiogroup" accessibilityLabel="Appearance">
      {choices.map((choice) => (
        <Choice key={choice.theme} {...choice} on={theme === choice.theme} />
      ))}
    </View>
  );
}

function Choice({ theme, name, sky, on }: (typeof choices)[number] & { on: boolean }) {
  const styles = useStyles();
  const { color, type } = useLook();
  const ring = useAnimatedStyle(() => ({
    borderColor: withTiming(on ? color.ember : color.line, { duration: 180 }),
    transform: [{ scale: withTiming(on ? 1 : 0.95, { duration: 180 }) }],
  }));
  return (
    <Pressable
      style={styles.choice}
      accessibilityRole="radio"
      accessibilityLabel={name}
      accessibilityState={{ checked: on }}
      onPress={() => {
        void Haptics.selectionAsync().catch(() => undefined);
        wear(theme);
      }}
    >
      <Animated.View style={[styles.ring, ring]}>
        <View style={[styles.picture, { backgroundImage: sky }]}>
          {theme === "system" ? <View style={styles.half} /> : null}
          <View style={styles.core} />
        </View>
      </Animated.View>
      <Text style={[type.small, on && styles.chosen]}>{name}</Text>
    </Pressable>
  );
}

const useStyles = themed(({ color }) =>
  StyleSheet.create({
    row: { flexDirection: "row", gap: 10 },
    choice: { flex: 1, alignItems: "center", gap: 6 },
    ring: { alignSelf: "stretch", padding: 2, borderRadius: 16, borderCurve: "continuous", borderWidth: 2 },
    picture: { height: 58, borderRadius: 12, borderCurve: "continuous", overflow: "hidden", alignItems: "center", justifyContent: "center" },
    half: { position: "absolute", top: 0, bottom: 0, right: 0, width: "50%", backgroundImage: night },
    core: { width: 22, height: 22, borderRadius: 11, backgroundColor: color.ember },
    chosen: { color: color.text, fontWeight: "600" },
  }),
);
