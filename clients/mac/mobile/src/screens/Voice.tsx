import * as Haptics from "expo-haptics";
import { useEffect, useRef, useState } from "react";
import { KeyboardAvoidingView, Linking, Platform, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import Animated, { FadeIn, FadeOut, LinearTransition, type SharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { agentNames, DEFAULT_NAME, type AgentID, type JobView, type VoiceState } from "../../../shared/voice";
import type { Session, View as Remote } from "../remote/session";
import type { Spot } from "../scene/Scene";
import { AgentLabels } from "../ui/AgentLabels";
import { AgentSheet } from "../ui/AgentSheet";
import { Button } from "../ui/Button";
import { Captions } from "../ui/Captions";
import { DiscussionSheet } from "../ui/DiscussionSheet";
import { Glass } from "../ui/Glass";
import { JobCard } from "../ui/JobCard";
import { MessageField } from "../ui/MessageField";
import { PreferenceSheet } from "../ui/PreferenceSheet";
import { RequestCard } from "../ui/RequestCard";
import { NameSheet, SettingsSheet } from "../ui/SettingsSheet";
import { SetupCard } from "../ui/SetupCard";
import { Behind, Layers } from "../ui/layers";
import { Sheet } from "../ui/Sheet";
import { themed, useLook } from "../ui/look";
import { cards, status } from "../view";

interface VoiceProps {
  computer: string;
  session: Session;
  remote: Remote;
  places: SharedValue<Spot[]>;
  onForget: () => void;
  onScan: () => void;
  onMemory: () => void;
}

export function Voice({ computer, session, remote, places, onForget, onScan, onMemory }: VoiceProps) {
  const styles = useStyles();
  const { type } = useLook();
  const { voice, problem, link, slow } = remote;
  const { top, bottom } = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const [settings, setSettings] = useState<"main" | "name" | "preferences">();
  const [shown, setShown] = useState<AgentID>();
  const [read, setRead] = useState<JobView>();
  const [dismissed, setDismissed] = useState<JobView[]>([]);
  const [notice, setNotice] = useState<string>();
  // Put away until it is over. If it comes back, it happened again.
  if (notice && voice && !voice.notice) setNotice(undefined);
  // Kept here, so a message half typed survives a lost connection.
  const [draft, setDraft] = useState("");
  const [message, setMessage] = useState(0);
  useFinishFeedback(voice);

  const typed = !!voice?.provider.typed;
  const begin = (start: string) => {
    setDraft(start);
    setMessage((count) => count + 1);
  };
  const send = async (text: string) => {
    if (await session.say(text)) begin("");
  };
  const agent = voice?.agents.find(({ id }) => id === shown);
  const talk = voice?.jobs.find((job) => read && same(job, read));
  const hidden = new Set(voice?.jobs.filter((job) => dismissed.some((old) => same(job, old))).map(({ id }) => id));
  const request = voice?.request;
  const news = voice?.notice && voice.notice !== notice ? voice.notice : undefined;

  return (
    <Layers>
      <KeyboardAvoidingView style={StyleSheet.absoluteFill} behavior={Platform.OS === "ios" ? "padding" : "height"} pointerEvents="box-none">
        <Behind style={styles.fill}>
          <AgentLabels agents={voice?.agents ?? []} places={places} onOpen={setShown} />
          <View style={[styles.top, { paddingTop: top + 6 }]} pointerEvents="box-none">
            <View style={styles.computer} accessible accessibilityLabel={computer + ", " + (link === "joined" ? "connected" : "not connected")}>
              <Text style={[type.button, styles.name]} numberOfLines={1}>
                {computer}
              </Text>
              <Text style={type.small} numberOfLines={1}>
                {link === "joined" ? (voice?.project?.split(/[\\/]/).at(-1) ?? "Connected") : "Looking for it"}
              </Text>
            </View>
            <Button label="Memory" hint="Shows what your agents remember" icon={{ ios: "point.3.connected.trianglepath.dotted", android: "hub" }} compact disabled={link !== "joined"} onPress={onMemory} />
            <Button label="Settings" icon={{ ios: "slider.horizontal.3", android: "tune" }} compact onPress={() => setSettings("main")} />
          </View>

          <View style={styles.fill} pointerEvents="none" />

          <View style={[styles.bottom, { paddingBottom: bottom + 14 }]} pointerEvents="box-none">
            <View style={styles.shade} pointerEvents="none" />
            <ScrollView
              style={{ maxHeight: height * (typed ? 0.27 : 0.35) }}
              contentContainerStyle={styles.stack}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="on-drag"
              showsVerticalScrollIndicator={false}
            >
              {/* A question from an agent comes first. */}
              {voice?.setup && remote.talking && !request ? (
                <SetupCard voice={voice} onName={() => setSettings("name")} onPreferences={() => setSettings("preferences")} onFinish={() => session.finishSetup()} />
              ) : null}
              {voice ? <Words voice={voice} computer={computer} /> : <Looking computer={computer} slow={slow} />}
              {cards(voice?.jobs ?? [], hidden).map((job) => (
                <JobCard
                  key={job.id + " " + job.startedAt}
                  job={job}
                  ahead={remote.ahead}
                  workers={voice?.agents.filter((agent) => agent.job === job.id) ?? []}
                  onRead={() => setRead(job)}
                  onStop={() => session.cancel(job.id)}
                  onDismiss={() => setDismissed((old) => [...old, job])}
                />
              ))}
            </ScrollView>
            {request ? <RequestCard key={request.id} request={request} onAnswer={(allow) => session.answer(request.id, allow)} /> : null}
            {news ? (
              <Animated.View entering={FadeIn.duration(220)} exiting={FadeOut.duration(160)} layout={LinearTransition}>
                <Glass style={styles.notice}>
                  <Text style={[type.body, styles.fill]} accessibilityLiveRegion="assertive">
                    {news}
                  </Text>
                  <Button label="Dismiss message" icon={{ ios: "xmark", android: "close" }} compact onPress={() => setNotice(news)} />
                </Glass>
              </Animated.View>
            ) : null}
            {typed ? <MessageField key={message} draft={draft} onDraft={setDraft} onSend={(text) => void send(text)} /> : null}
            <Controls remote={remote} session={session} />
          </View>
        </Behind>

        {agent ? (
          <AgentSheet
            agent={agent}
            preferences={voice?.preferences}
            onMessage={
              typed
                ? () => {
                    setShown(undefined);
                    begin("Hey " + agentNames[agent.id] + ", ");
                  }
                : undefined
            }
            onClose={() => setShown(undefined)}
          />
        ) : null}
        {talk?.discussion ? (
          <DiscussionSheet job={talk} discussion={talk.discussion} onFinish={() => session.finish(talk.id)} onClose={() => setRead(undefined)} />
        ) : null}
        {settings === "main" ? (
          <SettingsSheet
            computer={computer}
            voice={voice}
            onName={() => setSettings("name")}
            onSetup={() => {
              setSettings(undefined);
              void session.setUp();
            }}
            onPreferences={() => setSettings("preferences")}
            onClose={() => setSettings(undefined)}
            onForget={() => {
              setSettings(undefined);
              onForget();
            }}
          />
        ) : null}
        {settings === "name" && voice ? <NameSheet name={voice.name && voice.name !== DEFAULT_NAME ? voice.name : ""} onName={(name) => session.name(name)} onClose={() => setSettings(undefined)} /> : null}
        {settings === "preferences" && voice?.preferences ? (
          <PreferenceSheet preferences={voice.preferences} onPrefer={(kind, agent) => session.prefer(kind, agent)} onClose={() => setSettings(undefined)} />
        ) : null}
        {problem === "microphone" ? (
          <Sheet title="Turn on the microphone" text="ctxfile needs it to hear you. You can allow it in your phone’s settings." onClose={() => session.settle(undefined)}>
            <Button look="main" label="Open settings" onPress={() => void Linking.openSettings().finally(() => session.settle(undefined))} />
            <Button label="Not now" onPress={() => session.settle(undefined)} />
          </Sheet>
        ) : null}
        {problem === "sound" ? (
          <Sheet title="The conversation stopped" text="Another app or a call is using the sound. Your agents are still working." onClose={() => session.settle(undefined)}>
            <Button look="main" label="Start again" onPress={() => void session.begin()} />
            <Button label="Not now" onPress={() => session.settle(undefined)} />
          </Sheet>
        ) : null}
        {problem === "late" ? (
          <Sheet title="The conversation didn’t start" text={computer + " took too long to answer. The connection may be slow right now."} onClose={() => session.settle(undefined)}>
            <Button look="main" label="Start again" onPress={() => void session.begin()} />
            <Button label="Not now" onPress={() => session.settle(undefined)} />
          </Sheet>
        ) : null}
        {link === "refused" ? (
          <Sheet title="This code no longer works" text={"The pairing code on " + computer + " was replaced. Scan the new one to connect again."} onClose={() => session.open()}>
            <Button look="main" label="Scan the new code" onPress={onScan} />
            <Button label="Try again" onPress={() => session.open()} />
          </Sheet>
        ) : null}
        {link === "outdated" ? (
          <Sheet title="Update ctxfile" text={"The app on this phone and the one on " + computer + " are too far apart in version. Update both, then try again."} onClose={() => session.open()}>
            <Button look="main" label="Try again" onPress={() => session.open()} />
          </Sheet>
        ) : null}
      </KeyboardAvoidingView>
    </Layers>
  );
}

/** The computer counts its jobs from one again after a restart, so a number alone can mean two of them. */
const same = (one: JobView, other: JobView) => one.id === other.id && one.startedAt === other.startedAt;

/** A tap you can feel when work ends, since the phone may be in a pocket or face down. */
function useFinishFeedback(voice: VoiceState | undefined) {
  const working = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    for (const { id, state } of voice?.jobs ?? []) {
      if (!working.current.has(id) || (state !== "done" && state !== "failed")) continue;
      const { Success, Error: Failure } = Haptics.NotificationFeedbackType;
      void Haptics.notificationAsync(state === "done" ? Success : Failure).catch(() => undefined);
    }
    working.current = new Set(voice?.jobs.filter(({ state }) => state === "working").map(({ id }) => id));
  }, [voice?.jobs]);
}

function Words({ voice, computer }: { voice: VoiceState; computer: string }) {
  const styles = useStyles();
  const { type } = useLook();
  if (voice.lines.length) return <Captions lines={voice.lines} name={voice.name} />;
  return (
    <Animated.View entering={FadeIn.duration(260)} style={styles.words}>
      <Text style={type.title}>{voice.provider.ready ? (voice.provider.typed ? "Type" : "Say") + " a name and what you need." : "Add a voice key on " + computer + "."}</Text>
      <Text style={type.you}>
        {voice.provider.ready
          ? "“Hey Grok, partner with ChatGPT on a name for this project.”"
          : "It’s in ctxfile’s voice settings. You can also choose Practice there and type instead."}
      </Text>
    </Animated.View>
  );
}

function Looking({ computer, slow }: { computer: string; slow: boolean }) {
  const styles = useStyles();
  const { type } = useLook();
  return (
    <Animated.View entering={FadeIn.duration(260)} style={styles.words}>
      <Text style={type.title}>Looking for {computer}</Text>
      {slow ? (
        <Animated.View entering={FadeIn.duration(260)}>
          <Text style={[type.body, styles.help]}>
            Open ctxfile there and check that “Use from your phone” is on. Both need to be on the same Wi-Fi or Tailscale network, and this phone must be allowed to use the local network.
          </Text>
        </Animated.View>
      ) : null}
    </Animated.View>
  );
}

function Controls({ remote: { voice, talking, link, id: phone }, session }: { remote: Remote; session: Session }) {
  const styles = useStyles();
  const { type } = useLook();
  if (!voice || !talking) {
    const other = voice?.phase !== "idle" ? voice?.screens.find(({ id }) => id === voice.floor && id !== phone) : undefined;
    const label = other ? "Move here from " + other.name : voice?.provider.typed ? "Start" : "Start talking";
    return (
      <Animated.View key="off" entering={FadeIn.duration(220)} exiting={FadeOut.duration(120)}>
        <Button
          look="main"
          label={label}
          icon={voice?.provider.typed ? undefined : { ios: "mic.fill", android: "mic" }}
          disabled={link !== "joined" || !voice?.provider.ready}
          onPress={() => void session.begin()}
        />
      </Animated.View>
    );
  }
  const { muted, phase, provider } = voice;
  return (
    <Animated.View key="on" entering={FadeIn.duration(220)} exiting={FadeOut.duration(120)} style={styles.controls}>
      {provider.typed ? null : (
        <Button
          label={muted ? "Unmute" : "Mute"}
          icon={muted ? { ios: "mic.slash.fill", android: "mic_off" } : { ios: "mic.fill", android: "mic" }}
          compact
          on={muted}
          onPress={() => session.mute(!muted)}
        />
      )}
      {phase === "speaking" ? (
        <Button label="Interrupt" hint="Stops the reply that is playing" onPress={() => session.interrupt()} style={styles.fill} />
      ) : (
        <Animated.View key={status(voice)} entering={FadeIn.duration(180)} style={[styles.fill, styles.status]}>
          <Text style={type.button} accessibilityLiveRegion="polite">
            {status(voice)}
          </Text>
        </Animated.View>
      )}
      <Button label="End" look="danger" onPress={() => session.end()} />
    </Animated.View>
  );
}

const useStyles = themed(({ color }) =>
  StyleSheet.create({
    fill: { flex: 1 },
    top: { flexDirection: "row", alignItems: "center", paddingHorizontal: 20, gap: 12 },
    computer: { flex: 1 },
    name: { textShadowColor: color.halo, textShadowRadius: 10 },
    bottom: { paddingHorizontal: 18, gap: 12 },
    // Rises past the words, so they stay readable when the core flares behind them.
    shade: { position: "absolute", top: -56, left: 0, right: 0, bottom: 0, backgroundImage: `linear-gradient(180deg, rgba(${color.veil},0), rgba(${color.veil},0.66) 84px, rgba(${color.veil},0.5))` },
    stack: { gap: 12, flexGrow: 1, justifyContent: "flex-end" },
    words: { gap: 8 },
    help: { opacity: 0.86 },
    notice: { flexDirection: "row", alignItems: "center", gap: 10, paddingLeft: 16, paddingRight: 6, paddingVertical: 6 },
    controls: { flexDirection: "row", alignItems: "center", gap: 10 },
    status: { minHeight: 52, alignItems: "center", justifyContent: "center" },
  }),
);
