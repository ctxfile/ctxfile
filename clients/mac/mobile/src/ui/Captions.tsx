import { StyleSheet, Text, View } from "react-native";
import Animated, { FadeIn, FadeOut, LinearTransition } from "react-native-reanimated";
import { DEFAULT_NAME, type Line } from "../../../shared/voice";
import { captions } from "../view";
import { useLook } from "./look";

/** The last thing each side said. Yours is quiet, the reply is what you came for. */
export function Captions({ lines, name = DEFAULT_NAME }: { lines: Line[]; name?: string }) {
  const { type } = useLook();
  const { you, voice } = captions(lines);
  return (
    <View style={styles.captions}>
      {you ? (
        <Animated.View key={"you-" + you.id} entering={FadeIn.duration(220)} exiting={FadeOut.duration(140)} layout={LinearTransition.duration(220)}>
          <Text style={type.you} numberOfLines={2} ellipsizeMode="head" accessibilityLabel={"You said: " + you.text}>
            {you.text}
          </Text>
        </Animated.View>
      ) : null}
      {voice ? (
        <Animated.View key={"voice-" + voice.id} entering={FadeIn.duration(220)} exiting={FadeOut.duration(140)} layout={LinearTransition.duration(220)}>
          <Text style={type.reply} accessibilityLiveRegion="polite" accessibilityLabel={name + " said: " + voice.text}>
            {voice.text}
          </Text>
        </Animated.View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({ captions: { gap: 8 } });
