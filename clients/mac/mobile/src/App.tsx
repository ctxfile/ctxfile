import * as Crypto from "expo-crypto";
import * as Haptics from "expo-haptics";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import * as Linking from "expo-linking";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { AppState, Platform, StyleSheet, View } from "react-native";
import Animated, { FadeIn, FadeOut, useReducedMotion, useSharedValue, type SharedValue } from "react-native-reanimated";
import { initialWindowMetrics, SafeAreaProvider } from "react-native-safe-area-context";
import { parsePairing, type Pairing } from "../../shared/voice";
import type { Socket } from "./remote/remote";
import { Session } from "./remote/session";
import { Sound } from "./remote/sound";
import { forgetPairing, loadPairing, savePairing } from "./remote/storage";
import { Scene, type Spot } from "./scene/Scene";
import { Memory } from "./screens/Memory";
import { Pair } from "./screens/Pair";
import { Voice } from "./screens/Voice";
import { Button } from "./ui/Button";
import { Behind, Layers } from "./ui/layers";
import { Sheet } from "./ui/Sheet";
import { dress, Front, LookProvider, themed, useLook, wear } from "./ui/look";
import { moodOf } from "./view";

void SplashScreen.preventAutoHideAsync().catch(() => undefined);

const AWAKE = "conversation";
const silent = () => ({ you: 0, voice: 0 });

function phoneName(): string {
  if (Platform.OS === "ios") return Platform.isPad ? "iPad" : "iPhone";
  return Platform.OS === "android" ? Platform.constants.Model : "Phone";
}

function connect(pairing: Pairing): Session {
  return new Session({
    pairing,
    phone: phoneName(),
    sound: new Sound(),
    dress: wear,
    // React Native's socket has every member Socket names, with its own event types.
    open: (url) => new WebSocket(url) as unknown as Socket,
    nonce: () => Array.from(Crypto.getRandomBytes(16), (byte) => byte.toString(16).padStart(2, "0")).join(""),
  });
}

export function App() {
  return (
    <LookProvider>
      <Rooms />
    </LookProvider>
  );
}

function Rooms() {
  const styles = useStyles();
  const { dark } = useLook();
  // Undefined until the saved computer has been read.
  const [pairing, setPairing] = useState<Pairing | null>();
  const [scanning, setScanning] = useState(false);
  const [offered, setOffered] = useState<Pairing>();
  /** A computer the phone was told to forget, but couldn't delete. */
  const [stuck, setStuck] = useState<Pairing>();
  const places = useSharedValue<Spot[]>([]);

  useEffect(() => {
    void Promise.all([loadPairing(), dress()]).then(([saved]) => {
      setPairing((current) => current ?? saved ?? null);
      return SplashScreen.hideAsync();
    });
  }, []);
  useEffect(() => {
    const follow = (link: string | null) => {
      const found = link ? parsePairing(link) : undefined;
      if (found) setOffered(found);
    };
    void Linking.getInitialURL().then(follow);
    const listener = Linking.addEventListener("url", ({ url }) => follow(url));
    return () => listener.remove();
  }, []);

  const pair = (next: Pairing) => {
    setPairing(next);
    setScanning(false);
    setOffered(undefined);
    setStuck(undefined);
    // It still works until the app closes if the phone can't store it.
    savePairing(next).catch((error: unknown) => console.error("The computer could not be saved", error));
  };
  const forget = (old: Pairing) => {
    // Hangs up in any case.
    setPairing(null);
    setStuck(undefined);
    forgetPairing().catch((error: unknown) => {
      console.error("The computer could not be forgotten", error);
      setStuck(old);
    });
  };

  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <StatusBar style={dark ? "light" : "dark"} animated />
      <View style={styles.app}>
        <Layers>
          <Behind style={StyleSheet.absoluteFill}>
            <Behind style={StyleSheet.absoluteFill} covered={scanning}>
              {pairing ? (
                // A new code or address means a new connection, even to the same computer.
                <Paired key={[pairing.key, ...pairing.at].join(" ")} pairing={pairing} places={places} onForget={() => forget(pairing)} onScan={() => setScanning(true)} />
              ) : pairing === null ? (
                <Room places={places}>
                  <Pair onPair={pair} />
                </Room>
              ) : null}
            </Behind>
            {scanning ? (
              <View style={[StyleSheet.absoluteFill, styles.app]}>
                <Pair scanning onPair={pair} onCancel={() => setScanning(false)} />
              </View>
            ) : null}
          </Behind>
          {offered ? (
            // Any web page can open such a link, and it decides who hears this phone.
            <Sheet
              title={"Connect to " + offered.name + "?"}
              text="Only continue if you just opened this link from your own computer. It will hear you when you talk here."
              onClose={() => setOffered(undefined)}
            >
              <Button look="main" label="Connect" onPress={() => pair(offered)} />
              <Button label="Not now" onPress={() => setOffered(undefined)} />
            </Sheet>
          ) : null}
          {/* Trying again deletes whatever is saved, so not once there is another computer. */}
          {stuck && pairing === null && !offered ? (
            <Sheet
              title={stuck.name + " is still saved"}
              text="This phone couldn’t delete it. It would connect again the next time ctxfile opens."
              onClose={() => setStuck(undefined)}
            >
              <Button look="main" label="Try again" onPress={() => forget(stuck)} />
              <Button label="Not now" onPress={() => setStuck(undefined)} />
            </Sheet>
          ) : null}
        </Layers>
      </View>
    </SafeAreaProvider>
  );
}

/** The scene with nobody in it yet. */
function Room({ places, children }: { places: SharedValue<Spot[]>; children: React.ReactNode }) {
  const still = useReducedMotion();
  const mood = useMemo(() => moodOf(undefined, false, still), [still]);
  return (
    <Animated.View entering={FadeIn.duration(300)} exiting={FadeOut.duration(300)} style={StyleSheet.absoluteFill}>
      <Scene mood={mood} levels={silent} places={places} />
      <Front>{children}</Front>
    </Animated.View>
  );
}

interface PairedProps {
  pairing: Pairing;
  places: SharedValue<Spot[]>;
  onForget: () => void;
  onScan: () => void;
}

function Paired({ pairing, places, onForget, onScan }: PairedProps) {
  const [session] = useState(() => connect(pairing));
  const remote = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const [memory, setMemory] = useState(false);
  // Nothing is left to show there, and why is said on the screen behind it.
  if (memory && (remote.link === "refused" || remote.link === "outdated")) setMemory(false);
  const still = useReducedMotion();
  const { talking } = remote;
  const mood = useMemo(() => moodOf(remote, talking, still), [remote, still, talking]);

  useEffect(() => {
    session.open();
    const listener = AppState.addEventListener("change", (state) => {
      if (state === "active") session.wake();
      // iOS keeps a conversation going in the background. Android would cut the microphone without a word.
      else if (state === "background" && Platform.OS === "android") session.leave();
    });
    return () => {
      listener.remove();
      session.close();
    };
  }, [session]);
  useEffect(() => {
    if (!talking) return;
    activateKeepAwakeAsync(AWAKE).catch(() => undefined);
    return () => void deactivateKeepAwake(AWAKE).catch(() => undefined);
  }, [talking]);

  const interrupt = () => {
    if (!talking || remote.voice?.phase !== "speaking") return;
    void Haptics.selectionAsync().catch(() => undefined);
    session.interrupt();
  };
  return (
    <Animated.View entering={FadeIn.duration(300)} exiting={FadeOut.duration(300)} style={StyleSheet.absoluteFill}>
      <Scene mood={mood} levels={session.levels} places={places} onTap={interrupt} paused={memory} />
      {/* Covered by the map, so a screen reader shouldn't find it either. */}
      <Front hidden={memory}>
        <Voice computer={pairing.name} session={session} remote={remote} places={places} onForget={onForget} onScan={onScan} onMemory={() => setMemory(true)} />
      </Front>
      {memory ? (
        <Animated.View entering={FadeIn.duration(320)} exiting={FadeOut.duration(240)} style={StyleSheet.absoluteFill}>
          <Memory computer={pairing.name} memory={remote.memory} joined={remote.link === "joined"} version={remote.voice?.jobs.filter(({ state }) => state !== "working").length ?? 0} onLoad={session.recall} onClose={() => setMemory(false)} />
        </Animated.View>
      ) : null}
    </Animated.View>
  );
}

const useStyles = themed(({ color }) => StyleSheet.create({ app: { flex: 1, backgroundColor: color.dusk } }));
