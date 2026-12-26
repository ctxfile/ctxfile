import * as Haptics from "expo-haptics";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Animated, { useAnimatedStyle, withTiming } from "react-native-reanimated";
import { agentIDs, agentNames, workKinds, workNames, type Choice, type Preferences, type WorkKind } from "../../../shared/voice";
import { AgentIcon } from "./AgentIcon";
import { Button } from "./Button";
import { Sheet } from "./Sheet";
import { themed, useLook } from "./look";

interface PreferenceSheetProps {
  preferences: Preferences;
  /** Without a choice, the preference is forgotten. */
  onPrefer: (kind: WorkKind, choice?: Choice) => void;
  onClose: () => void;
}

const nameOf = (choice?: Choice) => (choice === "ask" ? "Ask me" : choice ? agentNames[choice] : "No preference");

/** Who does each kind of work when nobody is named. */
export function PreferenceSheet({ preferences, onPrefer, onClose }: PreferenceSheetProps) {
  const styles = useStyles();
  const { type } = useLook();
  return (
    <Sheet title="Who does what" text="Used when you don’t name an agent. You can also just say “use Claude for coding”." onClose={onClose}>
      {workKinds.map((kind) => (
        <View key={kind} style={styles.kind}>
          <View style={styles.names}>
            <Text style={type.value}>{workNames[kind]}</Text>
            <Text style={type.small}>{nameOf(preferences[kind])}</Text>
          </View>
          <View style={styles.agents}>
            {(["ask", ...agentIDs] as const).map((choice) => (
              <Option key={choice} choice={choice} kind={kind} on={preferences[kind] === choice} onPrefer={onPrefer} />
            ))}
          </View>
        </View>
      ))}
      <Button look="main" label="Done" onPress={onClose} />
    </Sheet>
  );
}

function Option({ choice, kind, on, onPrefer }: { choice: Choice; kind: WorkKind; on: boolean; onPrefer: PreferenceSheetProps["onPrefer"] }) {
  const styles = useStyles();
  const { color, type } = useLook();
  const ring = useAnimatedStyle(() => ({
    opacity: withTiming(on ? 1 : 0.5, { duration: 180 }),
    borderColor: withTiming(on ? color.ember : color.line, { duration: 180 }),
    transform: [{ scale: withTiming(on ? 1 : 0.92, { duration: 180 }) }],
  }));
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={nameOf(choice) + " for " + workNames[kind].toLowerCase()}
      accessibilityHint={on ? "Removes this preference" : undefined}
      accessibilityState={{ selected: on }}
      onPress={() => {
        void Haptics.selectionAsync().catch(() => undefined);
        onPrefer(kind, on ? undefined : choice);
      }}
    >
      <Animated.View style={[styles.choice, ring]}>
        {choice === "ask" ? <Text style={type.value}>?</Text> : <AgentIcon agent={choice} size={26} />}
      </Animated.View>
    </Pressable>
  );
}

const useStyles = themed(({ color }) =>
  StyleSheet.create({
    kind: { gap: 8 },
    names: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 12 },
    agents: { flexDirection: "row", justifyContent: "space-between" },
    choice: { width: 50, height: 50, borderRadius: 25, borderWidth: 2, alignItems: "center", justifyContent: "center", backgroundColor: color.glass },
  }),
);
