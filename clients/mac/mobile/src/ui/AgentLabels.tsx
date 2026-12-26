import { Pressable, StyleSheet, Text } from "react-native";
import Animated, { FadeIn, FadeOut, useAnimatedStyle, type SharedValue } from "react-native-reanimated";
import * as Haptics from "expo-haptics";
import { agentNames, type AgentID, type AgentState } from "../../../shared/voice";
import type { Spot } from "../scene/Scene";
import { cast } from "../scene/stage";
import { note } from "../view";
import { useLook } from "./look";

const WIDTH = 112;

interface LabelsProps {
  agents: AgentState[];
  places: SharedValue<Spot[]>;
  /** Shows everything known about an agent. */
  onOpen: (agent: AgentID) => void;
}

/** Names that follow the agents around the scene. */
export function AgentLabels({ agents, places, onOpen }: LabelsProps) {
  return cast.map((id, index) => {
    const agent = agents.find((item) => item.id === id);
    return agent ? <Label key={id} agent={agent} index={index} places={places} onOpen={onOpen} /> : null;
  });
}

function Label({ agent, index, places, onOpen }: { agent: AgentState; index: number } & Omit<LabelsProps, "agents">) {
  const { type } = useLook();
  const doing = note(agent);
  const model = agent.details?.model?.name;
  // What needs attention comes first. Otherwise, which model would answer.
  const line = doing ?? model;
  const name = agentNames[agent.id];
  const place = useAnimatedStyle(() => {
    const at = places.get()[index];
    // Hidden until the scene has said where the agent is.
    return { opacity: at ? 1 : 0, transform: [{ translateX: (at?.x ?? 0) - WIDTH / 2 }, { translateY: at?.y ?? 0 }] };
  });
  return (
    <Animated.View style={[styles.label, place]} pointerEvents="box-none">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[name, doing ?? "ready", model].filter(Boolean).join(", ")}
        accessibilityHint="Shows its model and details"
        onPress={() => {
          void Haptics.selectionAsync().catch(() => undefined);
          onOpen(agent.id);
        }}
        style={styles.touch}
      >
        <Text style={[type.label, agent.availability === "missing" && styles.missing]}>{name}</Text>
        {line ? (
          <Animated.View key={line} entering={FadeIn.duration(200)} exiting={FadeOut.duration(120)}>
            <Text style={[type.small, styles.note]} numberOfLines={2}>
              {line}
            </Text>
          </Animated.View>
        ) : null}
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  label: { position: "absolute", left: 0, top: 0, width: WIDTH },
  touch: { minHeight: 44, alignItems: "center" },
  missing: { opacity: 0.55 },
  note: { fontSize: 12, lineHeight: 15, textAlign: "center" },
});
