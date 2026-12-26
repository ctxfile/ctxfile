import * as Haptics from "expo-haptics";
import { useRef, useState } from "react";
import { Keyboard, StyleSheet, Text, TextInput, View } from "react-native";
import Animated, { FadeIn, FadeOut, LinearTransition } from "react-native-reanimated";
import { LONGEST } from "../remote/session";
import { Button } from "./Button";
import { Glass } from "./Glass";
import { themed, useLook } from "./look";

interface MessageFieldProps {
  /** The message so far. The field reads it once, so give it a new key to begin another message. */
  draft: string;
  onDraft: (text: string) => void;
  onSend: (text: string) => void;
}

/**
 * Where a message is typed. The text belongs to the field, and the app only listens: with the usual
 * "value", iOS dropped the end of what was typed quickly while the phone was busy.
 */
export function MessageField({ draft, onDraft, onSend }: MessageFieldProps) {
  const styles = useStyles();
  const { color, dark, type } = useLook();
  const [start] = useState(draft);
  const text = useRef(draft);
  const over = excess(draft);
  const send = () => {
    if (!text.current.trim() || excess(text.current)) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
    // Makes room to watch the agents work.
    Keyboard.dismiss();
    onSend(text.current);
  };
  return (
    <View style={styles.message}>
      {over ? (
        <Animated.View entering={FadeIn.duration(200)} exiting={FadeOut.duration(140)}>
          <Text style={type.body} accessibilityLiveRegion="assertive">
            This message is too long to send.
          </Text>
          {/* Changes with every letter, so it isn't read out each time. */}
          <Text style={type.small}>{"Take out " + over.toLocaleString("en-US") + (over === 1 ? " character." : " characters.")}</Text>
        </Animated.View>
      ) : null}
      <Animated.View layout={LinearTransition}>
        <Glass style={styles.field}>
          <TextInput
            style={styles.input}
            defaultValue={start}
            autoFocus={!!start}
            onChangeText={(next) => {
              text.current = next;
              onDraft(next);
            }}
            onSubmitEditing={send}
            submitBehavior="submit"
            returnKeyType="send"
            placeholder="Hey Claude, what’s next?"
            placeholderTextColor={color.quiet}
            accessibilityLabel="Message"
            keyboardAppearance={dark ? "dark" : "light"}
            selectionColor={color.ember}
          />
          <Button label="Send" icon={{ ios: "arrow.up", android: "arrow_upward" }} compact look="main" disabled={!draft.trim() || over > 0} onPress={send} />
        </Glass>
      </Animated.View>
    </View>
  );
}

const excess = (text: string) => Math.max(0, text.trim().length - LONGEST);

const useStyles = themed(({ color }) =>
  StyleSheet.create({
    message: { gap: 8 },
    field: { flexDirection: "row", alignItems: "center", borderRadius: 30, paddingLeft: 18, paddingRight: 4, paddingVertical: 4, gap: 8 },
    input: { flex: 1, minHeight: 44, color: color.text, fontSize: 16 },
  }),
);
