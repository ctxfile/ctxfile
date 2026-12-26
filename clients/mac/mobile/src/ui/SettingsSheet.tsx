import { SymbolView } from "expo-symbols";
import { useState } from "react";
import { KeyboardAvoidingView, StyleSheet, Text, TextInput, View } from "react-native";
import type { VoiceState } from "../../../shared/voice";
import { Button, type IconName } from "./Button";
import { LookPicker } from "./LookPicker";
import { Sheet } from "./Sheet";
import { themed, useLook } from "./look";

interface SettingsSheetProps {
  computer: string;
  voice?: VoiceState;
  onName: () => void;
  onPreferences: () => void;
  /** Lets the voice ask for the name and the preferences. */
  onSetup: () => void;
  onClose: () => void;
  onForget: () => void;
}

export function SettingsSheet({ computer, voice, onName, onPreferences, onSetup, onClose, onForget }: SettingsSheetProps) {
  const styles = useStyles();
  const { type } = useLook();
  const [sure, setSure] = useState(false);
  if (sure) {
    return (
      <Sheet title={"Forget " + computer + "?"} text="You’ll need to scan its code to connect again. Work that is already running carries on." onClose={() => setSure(false)}>
        <Button look="danger" label={"Forget " + computer} onPress={onForget} />
        <Button label="Keep it" onPress={() => setSure(false)} />
      </Sheet>
    );
  }
  return (
    <Sheet title={computer} onClose={onClose}>
      {voice ? (
        <View style={styles.facts}>
          <Fact icon={{ ios: "waveform", android: "graphic_eq" }} text={voice.provider.label + (voice.provider.typed ? "" : ", " + voice.provider.voice)} />
          <Fact icon={{ ios: "folder", android: "folder" }} text={voice.project?.split(/[\\/]/).at(-1) ?? "No project chosen"} />
          <Fact
            icon={{ ios: "pencil", android: "edit" }}
            text={voice.edits ? "Agents can change files when you ask" : "Agents can only read files. You can change that on the computer."}
          />
          {voice.control === undefined ? null : (
            <Fact
              icon={{ ios: "cursorarrow", android: "arrow_selector_tool" }}
              text={voice.control ? "Claude and ChatGPT can use the computer, and ask before anything that counts" : "Agents can’t use the computer. You can change that there."}
            />
          )}
        </View>
      ) : (
        <Text style={[type.body, styles.help]}>Not connected right now.</Text>
      )}
      {/* An older ctxfile on the computer doesn't know about these. */}
      {voice?.name ? <Button look="row" label={"Your voice agent: " + voice.name} hint="Changes its name" icon={more} onPress={onName} /> : null}
      {voice?.preferences ? <Button look="row" label="Who does what" icon={more} onPress={onPreferences} /> : null}
      {voice?.name && voice.provider.ready ? <Button look="row" label={voice.provider.typed ? "Set up step by step" : "Set up by talking"} icon={more} onPress={onSetup} /> : null}
      <View style={styles.look}>
        <Text style={type.caption}>Appearance</Text>
        <LookPicker />
      </View>
      <Button look="main" label="Done" onPress={onClose} />
      <Button label="Forget this computer" onPress={() => setSure(true)} />
    </Sheet>
  );
}

const more: IconName = { ios: "chevron.right", android: "chevron_right" };

function Fact({ icon, text }: { icon: IconName; text: string }) {
  const styles = useStyles();
  const { color, type } = useLook();
  return (
    <View style={styles.fact}>
      <SymbolView name={icon} size={20} tintColor={color.frost} />
      <Text style={[type.body, styles.fill]}>{text}</Text>
    </View>
  );
}

const ideas = ["Jarvis", "Nova", "Atlas", "Juno"];

interface NameSheetProps {
  /** Empty until the user has chosen one. */
  name: string;
  onName: (name: string) => void;
  onClose: () => void;
}

/** What to call the voice agent. The computer decides whether a name works, and says why when it doesn't. */
export function NameSheet({ name, onName, onClose }: NameSheetProps) {
  const styles = useStyles();
  const { color, dark, type } = useLook();
  const [words, setWords] = useState(name);
  const save = () => {
    if (!words.trim()) return;
    onName(words.trim());
    onClose();
  };
  return (
    // The sheet is held by its edges, which padding doesn't move.
    <KeyboardAvoidingView style={StyleSheet.absoluteFill} behavior="height" pointerEvents="box-none">
      <Sheet title="What should it be called?" text="Your voice agent answers to this name. Claude, Grok and the others keep their own." onClose={onClose}>
        <TextInput
          style={styles.input}
          value={words}
          onChangeText={setWords}
          onSubmitEditing={save}
          maxLength={24}
          placeholder="A name of your own"
          placeholderTextColor={color.quiet}
          accessibilityLabel="Name"
          autoCapitalize="words"
          autoCorrect={false}
          returnKeyType="done"
          keyboardAppearance={dark ? "dark" : "light"}
          selectionColor={color.ember}
        />
        <View style={styles.ideas}>
          {ideas.map((idea) => (
            <Button key={idea} label={idea} onPress={() => setWords(idea)} />
          ))}
        </View>
        <Text style={type.small}>On a Mac with macOS 26, “Hey” and this name can also wake it from across the room. Turn that on in ctxfile’s Voice settings there.</Text>
        <Button look="main" label="Save name" disabled={!words.trim()} onPress={save} />
      </Sheet>
    </KeyboardAvoidingView>
  );
}

const useStyles = themed(({ color }) =>
  StyleSheet.create({
    fill: { flex: 1 },
    help: { opacity: 0.86 },
    facts: { gap: 12, paddingVertical: 4 },
    fact: { flexDirection: "row", alignItems: "center", gap: 12 },
    look: { gap: 8, paddingVertical: 4 },
    ideas: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    input: { minHeight: 52, borderRadius: 16, paddingHorizontal: 16, color: color.text, fontSize: 20, fontWeight: "500", backgroundColor: color.glass, borderWidth: StyleSheet.hairlineWidth, borderColor: color.line },
  }),
);
