import { SymbolView } from "expo-symbols";
import { StyleSheet, View } from "react-native";
import type { MapPoint } from "../../../shared/voice";
import { AgentIcon } from "./AgentIcon";
import { themed, useLook } from "./look";

/** The same shapes as on the map, small enough for a list. What it is is always written next to it. */
export function MapSymbol({ kind, agent, size = 22 }: Pick<MapPoint, "kind" | "agent"> & { size?: number }) {
  const styles = useStyles();
  const { color } = useLook();
  const box = { width: size, height: size };
  if (agent) return <AgentIcon agent={agent} size={size} />;
  if (kind === "fact") return <SymbolView name={{ ios: "sparkle", android: "star" }} size={size * 0.8} tintColor={color.star} style={box} accessible={false} />;
  if (kind === "agent") return <SymbolView name={{ ios: "person.crop.circle", android: "account_circle" }} size={size * 0.9} tintColor={color.quiet} style={box} accessible={false} />;
  return (
    <View style={[styles.box, box]}>
      {kind === "decision" ? <View style={[styles.stone, { width: size * 0.46, height: size * 0.46 }]} /> : null}
      {kind === "task" ? <View style={[styles.ring, { width: size * 0.68, height: size * 0.68, borderRadius: size }]} /> : null}
      {kind === "thread" ? <View style={[styles.thread, { width: size * 0.46, height: size * 0.46, borderRadius: size }]} /> : null}
      {kind === "project" || kind === "core" ? (
        <>
          <View style={[styles.project, { width: size * 0.5, height: size * 0.5, borderRadius: size }]} />
          <View style={[styles.orbit, { width: size, height: size * 0.36, borderRadius: size }]} />
        </>
      ) : null}
    </View>
  );
}

const useStyles = themed(({ color }) =>
  StyleSheet.create({
    box: { alignItems: "center", justifyContent: "center" },
    stone: { backgroundColor: color.stone, borderRadius: 2, transform: [{ rotate: "45deg" }] },
    ring: { borderWidth: 2.5, borderColor: color.text },
    thread: { backgroundColor: color.thread },
    project: { backgroundColor: color.ember },
    orbit: { position: "absolute", borderWidth: 1.5, borderColor: color.ember, transform: [{ rotate: "-18deg" }] },
  }),
);
