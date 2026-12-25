import * as Haptics from "expo-haptics";
import { useRef, useState } from "react";
import { Keyboard, StyleSheet, TextInput } from "react-native";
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
  const { color, dark } = useLook();
  const [start] = useState(draft);
  const text = useRef(draft);
  const send = () => {
    if (!text.current.trim()) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
    // Makes room to watch the agents work.
    Keyboard.dismiss();
    onSend(text.current);
  };
  return (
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
      <Button label="Send" icon={{ ios: "arrow.up", android: "arrow_upward" }} compact look="main" disabled={!draft.trim()} onPress={send} />
    </Glass>
  );
}

const useStyles = themed(({ color }) =>
  StyleSheet.create({
    field: { flexDirection: "row", alignItems: "center", borderRadius: 30, paddingLeft: 18, paddingRight: 4, paddingVertical: 4, gap: 8 },
    input: { flex: 1, minHeight: 44, color: color.text, fontSize: 16 },
  }),
);
