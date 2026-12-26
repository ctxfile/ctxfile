import { CameraView, useCameraPermissions } from "expo-camera";
import * as Haptics from "expo-haptics";
import { useRef, useState } from "react";
import { KeyboardAvoidingView, Linking, Platform, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { parsePairing, type Pairing } from "../../../shared/voice";
import { Button } from "../ui/Button";
import { Glass } from "../ui/Glass";
import { Behind, Layers } from "../ui/layers";
import { Sheet } from "../ui/Sheet";
import { themed, useLook } from "../ui/look";

interface PairProps {
  onPair: (pairing: Pairing) => void;
  /** Opens straight into the camera, for replacing a code. */
  scanning?: boolean;
  /** Set when there is something to go back to. */
  onCancel?: () => void;
}

export function Pair({ onPair, scanning: first = false, onCancel }: PairProps) {
  const styles = useStyles();
  const { color, dark, type } = useLook();
  const { bottom } = useSafeAreaInsets();
  const [permission, ask] = useCameraPermissions();
  const [scanning, setScanning] = useState(first);
  const [denied, setDenied] = useState(false);
  const [pasting, setPasting] = useState(false);
  const [link, setLink] = useState("");
  const [wrong, setWrong] = useState(false);

  const scan = async () => {
    const answer = permission?.granted ? permission : await ask();
    if (answer.granted) setScanning(true);
    else setDenied(true);
  };
  const connect = () => {
    const pairing = parsePairing(link);
    if (pairing) onPair(pairing);
    else setWrong(true);
  };

  if (scanning && permission?.granted) {
    return (
      <Scanner
        onPair={onPair}
        onClose={() => {
          setScanning(false);
          onCancel?.();
        }}
      />
    );
  }
  return (
    <Layers>
      <KeyboardAvoidingView style={StyleSheet.absoluteFill} behavior={Platform.OS === "ios" ? "padding" : "height"} pointerEvents="box-none">
        <Behind style={styles.fill}>
          <View style={styles.fill} pointerEvents="none" />
          <ScrollView
            style={styles.scroll}
            contentContainerStyle={[styles.content, { paddingBottom: bottom + 18 }]}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
          >
            <Animated.View entering={FadeIn.duration(400)} style={styles.words}>
              <Text style={type.title} accessibilityRole="header">
                Talk to every agent on your computer.
              </Text>
              <Text style={[type.body, styles.help]}>
                In ctxfile on your Mac, open Voice settings and turn on “Use from your phone”. Then scan the code it shows.
              </Text>
            </Animated.View>
            <Button look="main" label="Scan the code" icon={{ ios: "qrcode.viewfinder", android: "qr_code_scanner" }} onPress={() => void scan()} />
            {pasting ? (
              <Animated.View entering={FadeIn.duration(220)} exiting={FadeOut.duration(140)} style={styles.words}>
                <Glass style={styles.field}>
                  <TextInput
                    style={styles.input}
                    value={link}
                    onChangeText={(text) => {
                      setLink(text);
                      setWrong(false);
                    }}
                    onSubmitEditing={connect}
                    autoFocus
                    autoCapitalize="none"
                    autoCorrect={false}
                    returnKeyType="go"
                    placeholder="ctxfile://pair…"
                    placeholderTextColor={color.quiet}
                    accessibilityLabel="Pairing link"
                    keyboardAppearance={dark ? "dark" : "light"}
                    selectionColor={color.ember}
                  />
                  <Button label="Connect" look="main" disabled={!link.trim()} onPress={connect} />
                </Glass>
                {wrong ? (
                  <Animated.View entering={FadeIn.duration(200)}>
                    <Text style={type.body} accessibilityLiveRegion="assertive">
                      That isn’t a pairing link. Copy it again from Voice settings on your computer.
                    </Text>
                  </Animated.View>
                ) : null}
              </Animated.View>
            ) : (
              <Button label="Paste a link instead" onPress={() => setPasting(true)} />
            )}
            {onCancel ? <Button label="Cancel" hint="Goes back to your computer" onPress={onCancel} /> : null}
          </ScrollView>
        </Behind>
        {denied ? (
          <Sheet title="Turn on the camera" text="ctxfile needs it to scan the code. You can allow it in your phone’s settings, or paste the link instead." onClose={() => setDenied(false)}>
            <Button look="main" label="Open settings" onPress={() => void Linking.openSettings().finally(() => setDenied(false))} />
            <Button
              label="Paste a link"
              onPress={() => {
                setDenied(false);
                setPasting(true);
              }}
            />
          </Sheet>
        ) : null}
      </KeyboardAvoidingView>
    </Layers>
  );
}

function Scanner({ onPair, onClose }: { onPair: (pairing: Pairing) => void; onClose: () => void }) {
  const styles = useStyles();
  const { type } = useLook();
  const { top, bottom } = useSafeAreaInsets();
  const [wrong, setWrong] = useState(false);
  // The camera reports the same code many times a second.
  const done = useRef(false);
  const read = (data: string) => {
    if (done.current) return;
    const pairing = parsePairing(data);
    if (!pairing) return setWrong(true);
    done.current = true;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
    onPair(pairing);
  };
  return (
    <Animated.View entering={FadeIn.duration(260)} exiting={FadeOut.duration(200)} style={[StyleSheet.absoluteFill, styles.camera]}>
      <CameraView
        style={StyleSheet.absoluteFill}
        facing="back"
        barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
        onBarcodeScanned={({ data }) => read(data)}
        accessibilityLabel="Camera"
      />
      <View style={[styles.close, { paddingTop: top + 6 }]}>
        <Button label="Close" icon={{ ios: "xmark", android: "close" }} compact onPress={onClose} />
      </View>
      <Glass style={[styles.hint, { marginBottom: bottom + 24 }]}>
        <Text style={type.body} accessibilityLiveRegion="polite">
          {wrong ? "That’s a different kind of code. Look for the one in ctxfile’s Voice settings." : "Point at the code in ctxfile’s Voice settings."}
        </Text>
      </Glass>
    </Animated.View>
  );
}

const useStyles = themed(({ color }) =>
  StyleSheet.create({
    fill: { flex: 1 },
    scroll: { flexGrow: 0 },
    content: { paddingHorizontal: 22, gap: 14 },
    words: { gap: 10 },
    help: { opacity: 0.86, marginBottom: 6 },
    field: { flexDirection: "row", alignItems: "center", borderRadius: 30, paddingLeft: 18, paddingRight: 4, paddingVertical: 4, gap: 8 },
    input: { flex: 1, minHeight: 44, color: color.text, fontSize: 16 },
    camera: { backgroundColor: color.dusk, justifyContent: "space-between" },
    close: { alignItems: "flex-end", paddingHorizontal: 20 },
    hint: { marginHorizontal: 22, padding: 16 },
  }),
);
