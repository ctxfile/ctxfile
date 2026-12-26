import { StyleSheet, Text, View } from "react-native";
import Animated, { FadeInDown, FadeOut, LinearTransition } from "react-native-reanimated";
import { workKinds, type VoiceState } from "../../../shared/voice";
import { Button } from "./Button";
import { Glass } from "./Glass";
import { themed, useLook } from "./look";

interface SetupCardProps {
  voice: VoiceState;
  onName: () => void;
  onPreferences: () => void;
  onFinish: () => void;
}

/** What has been settled so far, while the voice asks about it. Everything can be done by hand as well. */
export function SetupCard({ voice, onName, onPreferences, onFinish }: SetupCardProps) {
  const styles = useStyles();
  const { type } = useLook();
  const chosen = workKinds.filter((kind) => voice.preferences?.[kind]).length;
  return (
    <Animated.View entering={FadeInDown.duration(280)} exiting={FadeOut.duration(180)} layout={LinearTransition.duration(260)}>
      <Glass style={styles.card}>
        <View style={styles.top}>
          <Text style={[type.value, styles.title]} accessibilityRole="header">
            Making this voice yours
          </Text>
          <Button label="Finish" onPress={onFinish} />
        </View>
        <Button look="row" label={"Name: " + (voice.setup?.named ? voice.name : "not chosen yet")} icon={{ ios: "chevron.right", android: "chevron_right" }} onPress={onName} />
        <Button look="row" label={"Who does what: " + (chosen ? chosen + " of " + workKinds.length + " chosen" : "not chosen yet")} icon={{ ios: "chevron.right", android: "chevron_right" }} onPress={onPreferences} />
      </Glass>
    </Animated.View>
  );
}

const useStyles = themed(() =>
  StyleSheet.create({
    card: { padding: 14, gap: 8 },
    top: { flexDirection: "row", alignItems: "center", gap: 12 },
    title: { flex: 1 },
  }),
);
