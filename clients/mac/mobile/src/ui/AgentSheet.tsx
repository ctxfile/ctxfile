import { StyleSheet, Text, View } from "react-native";
import { agentNames, type AgentState, type Preferences } from "../../../shared/voice";
import { advice, facts, modelLine, statusOf } from "../view";
import { AgentIcon } from "./AgentIcon";
import { Button } from "./Button";
import { Sheet } from "./Sheet";
import { themed, useLook } from "./look";

interface AgentSheetProps {
  agent: AgentState;
  preferences?: Preferences;
  /** Starts a typed message. Missing when the person talks instead. */
  onMessage?: () => void;
  onClose: () => void;
}

/** Everything known about one agent, with its model first. */
export function AgentSheet({ agent, preferences, onMessage, onClose }: AgentSheetProps) {
  const styles = useStyles();
  const { type } = useLook();
  const { details } = agent;
  const name = agentNames[agent.id];
  const problem = advice(agent);
  return (
    <Sheet title={name} mark={<AgentIcon agent={agent.id} size={34} />} text={statusOf(agent)} onClose={onClose}>
      <Fact name="Model" value={modelLine(agent)} large={!!details?.model} note={details?.model ? (details.picked ? "The model you picked" : "Its default model") : undefined} />
      {problem ? <Text style={[type.body, styles.problem]}>{problem}</Text> : null}
      <View style={styles.facts}>
        {facts(agent, preferences).map((fact) => (
          <Fact key={fact.name} {...fact} />
        ))}
      </View>
      {details?.last ? (
        <View accessible style={styles.last}>
          <Text style={type.caption}>Last task</Text>
          <Text style={type.small} numberOfLines={2}>
            {details.last.task}
          </Text>
          <Text style={type.body} numberOfLines={5}>
            {details.last.excerpt}
          </Text>
        </View>
      ) : null}
      {onMessage ? <Button look="main" label={"Message " + name} onPress={onMessage} /> : null}
      <Button look={onMessage ? "glass" : "main"} label="Done" onPress={onClose} />
    </Sheet>
  );
}

function Fact({ name, value, note, large }: { name: string; value: string; note?: string; large?: boolean }) {
  const styles = useStyles();
  const { type } = useLook();
  return (
    <View style={large === undefined ? styles.fact : undefined} accessible accessibilityLabel={[name + ": " + value, note].filter(Boolean).join(", ")}>
      <Text style={type.caption}>{name}</Text>
      <Text style={large ? type.title : type.value}>{value}</Text>
      {note ? <Text style={type.small}>{note}</Text> : null}
    </View>
  );
}

const useStyles = themed(({ color }) =>
  StyleSheet.create({
    problem: { color: color.warning },
    facts: { flexDirection: "row", flexWrap: "wrap", columnGap: 16, rowGap: 14 },
    fact: { flexGrow: 1, flexBasis: "44%" },
    last: { gap: 3 },
  }),
);
