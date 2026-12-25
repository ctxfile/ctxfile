import { SymbolView } from "expo-symbols";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import { agentNames, type DiscussionView, type JobView } from "../../../shared/voice";
import { rounds, who } from "../view";
import { AgentIcon } from "./AgentIcon";
import { Button } from "./Button";
import { Sheet } from "./Sheet";
import { themed, useLook } from "./look";

interface DiscussionSheetProps {
  job: JobView;
  discussion: DiscussionView;
  onFinish: () => void;
  onClose: () => void;
}

/** What agents said to each other, round by round. It follows along while they talk. */
export function DiscussionSheet({ job, discussion, onFinish, onClose }: DiscussionSheetProps) {
  const styles = useStyles();
  const { type } = useLook();
  const working = job.state === "working";
  // Someone who followed the talk also wants to see how it ends. A finished one is read from the start.
  const [follow] = useState(working);
  return (
    <Sheet title={who(job)} text={job.task} follow={follow} onClose={onClose}>
      {rounds(discussion).map(({ title, turns }) => (
        <View key={title} style={styles.round}>
          <Text style={type.caption} accessibilityRole="header">
            {title}
          </Text>
          {turns.map((turn, index) => (
            <Turn key={index} {...turn} />
          ))}
        </View>
      ))}
      {!working && job.excerpt ? (
        <View style={styles.round}>
          <Text style={type.caption} accessibilityRole="header">
            Final answer
          </Text>
          <Turn agent={job.lead} model={job.replies?.at(-1)?.model} text={job.excerpt} />
        </View>
      ) : null}
      {discussion.status ? (
        <Animated.View key={discussion.status} entering={FadeIn.duration(220)}>
          <Text style={[type.body, styles.status]} accessibilityLiveRegion="polite">
            {discussion.status}
          </Text>
        </Animated.View>
      ) : null}
      {discussion.open ? (
        <Animated.View exiting={FadeOut.duration(160)}>
          <Button label="Finish up" hint="Gets the final answer after this round" onPress={onFinish} />
        </Animated.View>
      ) : null}
      <Button look="main" label="Done" onPress={onClose} />
    </Sheet>
  );
}

function Turn({ agent, model, text, stand }: Omit<DiscussionView["turns"][number], "round">) {
  const styles = useStyles();
  const { color, type } = useLook();
  return (
    <Animated.View entering={FadeIn.duration(260)} style={styles.turn} accessible>
      {agent ? <AgentIcon agent={agent} size={22} /> : <SymbolView name={{ ios: "person.fill", android: "person" }} size={20} tintColor={color.frost} />}
      <View style={styles.said}>
        <Text style={type.small}>
          <Text style={styles.name}>{agent ? agentNames[agent] : "You"}</Text>
          {model ? "  " + model : ""}
        </Text>
        <Text style={[type.body, !agent && styles.you]}>{text}</Text>
        {stand ? <Text style={[type.small, styles.status]}>{stand}</Text> : null}
      </View>
    </Animated.View>
  );
}

const useStyles = themed(({ color }) =>
  StyleSheet.create({
    round: { gap: 14 },
    turn: { flexDirection: "row", gap: 12 },
    said: { flex: 1, gap: 2 },
    name: { color: color.text, fontWeight: "600" },
    you: { color: color.frost },
    status: { color: color.frost, fontWeight: "600" },
  }),
);
