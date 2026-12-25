import * as Haptics from "expo-haptics";
import { useEffect, useState } from "react";
import { AccessibilityInfo, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import Animated, { FadeInDown, FadeOut, LinearTransition } from "react-native-reanimated";
import { agentNames, type PermissionRequest } from "../../../shared/voice";
import { AgentIcon } from "./AgentIcon";
import { Button } from "./Button";
import { Glass } from "./Glass";
import { themed, useLook } from "./look";

/** An agent needs a yes before its next step. Nothing happens until someone answers, here, on the computer or out loud. */
export function RequestCard({ request, onAnswer }: { request: PermissionRequest; onAnswer: (allow: boolean) => void }) {
  const styles = useStyles();
  const { type } = useLook();
  const { height } = useWindowDimensions();
  const { agent, text } = request;
  const room = height * 0.3;
  const [tall, setTall] = useState(0);
  useEffect(() => {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => undefined);
    AccessibilityInfo.announceForAccessibility(agentNames[agent] + " needs your answer. " + text);
  }, [agent, text]);
  return (
    <Animated.View entering={FadeInDown.duration(280)} exiting={FadeOut.duration(180)} layout={LinearTransition.duration(260)}>
      <Glass style={styles.card}>
        {/* It can name everything that would be sent, and all of that has to be readable. */}
        <ScrollView style={{ maxHeight: room }} alwaysBounceVertical={false} onContentSizeChange={(_width, size) => setTall(size)} contentContainerStyle={styles.words}>
          <AgentIcon agent={agent} size={28} />
          <Text style={[type.body, styles.text]}>{text}</Text>
        </ScrollView>
        {tall > room ? <Text style={[type.small, styles.more]}>Scroll to read all of it</Text> : null}
        <View style={styles.answers}>
          <Button label="Don’t allow" onPress={() => onAnswer(false)} style={styles.answer} />
          <Button label="Allow" look="main" onPress={() => onAnswer(true)} style={styles.answer} />
        </View>
      </Glass>
    </Animated.View>
  );
}

const useStyles = themed(({ color }) =>
  StyleSheet.create({
    card: { padding: 16, gap: 14, borderWidth: 1.5, borderColor: color.ember },
    words: { flexDirection: "row", gap: 12 },
    text: { flex: 1, fontWeight: "500" },
    more: { color: color.emberInk },
    answers: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
    answer: { flexGrow: 1 },
  }),
);
