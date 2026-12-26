import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useMemo, useState } from "react";
import { KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from "react-native";
import Animated, { FadeIn, FadeInDown, FadeOut, FadeOutDown, LinearTransition, useReducedMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { MapKind, MapPoint, MemoryMap } from "../../../shared/voice";
import { MapScene } from "../map/MapScene";
import type { MemoryView } from "../remote/remote";
import { Button } from "../ui/Button";
import { Glass } from "../ui/Glass";
import { MapSymbol } from "../ui/MapSymbol";
import { Behind, Layers } from "../ui/layers";
import { Sheet } from "../ui/Sheet";
import { Front, themed, useLook } from "../ui/look";
import { counted, legend, omitted, search, since, ties } from "../view";

interface MemoryProps {
  computer: string;
  memory?: MemoryView;
  joined: boolean;
  /** Changes whenever agents may have added something, such as after a finished job. */
  version: number;
  /** Asks the computer for the map. */
  onLoad: () => void;
  onClose: () => void;
}

const empty: MemoryMap = { points: [], links: [], reach: 1, hidden: 0 };
/** How long the computer has to answer. */
const PATIENCE = 12_000;
const LISTED = 80;

/** Everything ctxfile remembers, as a place to walk around in. The conversation carries on behind it. */
export function Memory({ computer, memory, joined, version, onLoad, onClose }: MemoryProps) {
  const styles = useStyles();
  const { type } = useLook();
  const { top, bottom } = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const still = useReducedMotion();
  const map = memory?.map ?? empty;
  // By name rather than by place, because its place can change when the memory grows.
  const [chosen, setChosen] = useState<string>();
  const [hidden, setHidden] = useState<ReadonlySet<MapKind>>(new Set());
  const [finding, setFinding] = useState(false);
  const [asked, setAsked] = useState(0);
  /** The latest request got no answer in time. */
  const [late, setLate] = useState(false);
  const [card, setCard] = useState(0);

  useEffect(() => {
    if (!joined) return;
    onLoad();
    const timer = setTimeout(() => setLate(true), PATIENCE);
    return () => {
      clearTimeout(timer);
      setLate(false);
    };
  }, [asked, joined, onLoad, version]);

  const index = map.points.findIndex(({ id }) => id === chosen);
  const point = map.points[index];
  const off = useMemo(() => (hidden.size ? map.points.map(({ kind }) => hidden.has(kind)) : undefined), [hidden, map]);
  const choose = useCallback(
    (at?: number) => {
      const next = at === undefined ? undefined : map.points[at];
      if (next) void Haptics.selectionAsync().catch(() => undefined);
      setChosen(next && next.kind !== "core" ? next.id : undefined);
      // Going to something hidden shows its kind again.
      if (next) setHidden((old) => (old.has(next.kind) ? new Set([...old].filter((kind) => kind !== next.kind)) : old));
      setCard(0);
    },
    [map],
  );
  const problem = memory?.problem ?? (late && !memory ? computer + " didn’t answer. Check that ctxfile is open there, then try again." : undefined);
  const nothing = memory?.map && map.points.length <= 1;

  return (
    <View style={styles.screen} accessibilityViewIsModal onAccessibilityEscape={point ? () => choose() : onClose}>
      <MapScene map={map} chosen={point ? index : undefined} hidden={off} covered={point ? Math.min(card / height, 0.6) : 0} still={still} onChoose={choose} />
      <Front>
        <Layers>
          <Behind style={styles.fill}>
            <View style={[styles.top, { paddingTop: top + 6 }]} pointerEvents="box-none">
              <View style={styles.fill} pointerEvents="none">
                <Text style={type.title} accessibilityRole="header">
                  Memory
                </Text>
                <Text style={type.small}>{joined ? "On " + computer : "Looking for " + computer}</Text>
              </View>
              {map.points.length > 1 ? <Button label="Find in memory" icon={{ ios: "magnifyingglass", android: "search" }} compact onPress={() => setFinding(true)} /> : null}
              <Button label="Close memory" icon={{ ios: "xmark", android: "close" }} compact onPress={onClose} />
            </View>
            <View style={styles.fill} pointerEvents="none" />

            {problem ? (
              <Animated.View entering={FadeIn.duration(220)} exiting={FadeOut.duration(160)} style={styles.message}>
                <Text style={[type.body, styles.centered]} accessibilityLiveRegion="polite">
                  {problem}
                </Text>
                <Button label="Try again" disabled={!joined} onPress={() => setAsked((count) => count + 1)} />
              </Animated.View>
            ) : null}
            {nothing ? (
              <Animated.View entering={FadeIn.duration(220)} exiting={FadeOut.duration(160)} style={styles.message}>
                <Text style={[type.reply, styles.centered]}>Nothing is saved yet.</Text>
                <Text style={[type.body, styles.centered, styles.help]}>What your agents decide and what you ask them to remember appears here, with who it came from.</Text>
              </Animated.View>
            ) : null}
            {point ? (
              <Animated.View
                key={point.id}
                entering={FadeInDown.duration(260)}
                exiting={FadeOutDown.duration(160)}
                onLayout={({ nativeEvent }) => setCard(nativeEvent.layout.height)}
                style={[styles.card, { paddingBottom: bottom + 12 }]}
              >
                <Card map={map} index={index} point={point} tall={height * 0.42} onChoose={choose} />
              </Animated.View>
            ) : map.points.length > 1 ? (
              <Animated.View entering={FadeIn.duration(220)} exiting={FadeOut.duration(120)} style={[styles.foot, { paddingBottom: bottom + 12 }]}>
                {map.hidden ? <Text style={[type.small, styles.centered]}>{omitted(map) + " shown here."}</Text> : null}
                <Legend
                  map={map}
                  hidden={hidden}
                  onToggle={(kind) => setHidden((old) => new Set(old.has(kind) ? [...old].filter((item) => item !== kind) : [...old, kind]))}
                />
              </Animated.View>
            ) : null}
          </Behind>
          {finding && map.points.length > 1 ? (
            <Finder
              map={map}
              onClose={() => setFinding(false)}
              onChoose={(at) => {
                setFinding(false);
                choose(at);
              }}
            />
          ) : null}
        </Layers>
      </Front>
    </View>
  );
}

function Card({ map, index, point, tall, onChoose }: { map: MemoryMap; index: number; point: MapPoint; tall: number; onChoose: (index?: number) => void }) {
  const styles = useStyles();
  const { type } = useLook();
  const [now] = useState(Date.now);
  const words = point.text ?? point.title;
  // The title of a decision, fact or task is only its beginning, so they are shown in full instead.
  const own = point.kind === "fact" || point.kind === "decision" || point.kind === "task";
  const kind = counted(1, point.kind);
  return (
    <Glass style={styles.glass}>
      <View style={styles.head}>
        <MapSymbol kind={point.kind} agent={point.agent} size={30} />
        <View style={styles.fill}>
          <Text style={type.small}>{kind.charAt(0).toUpperCase() + kind.slice(1)}</Text>
          {own ? null : (
            <Text style={type.value} accessibilityRole="header" numberOfLines={3}>
              {point.title}
            </Text>
          )}
        </View>
        <Button label="Close details" icon={{ ios: "xmark", android: "close" }} compact onPress={() => onChoose()} />
      </View>
      <ScrollView style={{ maxHeight: tall - 90 }} contentContainerStyle={styles.body} alwaysBounceVertical={false}>
        {own || words !== point.title ? (
          <Text style={own ? type.value : type.body} selectable>
            {words}
          </Text>
        ) : null}
        <Text style={type.small}>{[point.note, point.at ? since(point.at, now) : ""].filter(Boolean).join(". ")}</Text>
        <View>
          {ties(map, index).map((at) => (
            <Row key={map.points[at]?.id} point={map.points[at]} onPress={() => onChoose(at)} />
          ))}
        </View>
      </ScrollView>
    </Glass>
  );
}

function Row({ point, onPress }: { point?: MapPoint; onPress: () => void }) {
  const styles = useStyles();
  const { type } = useLook();
  if (!point) return null;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={counted(1, point.kind) + ", " + point.title} onPress={onPress} style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
      <MapSymbol kind={point.kind} agent={point.agent} />
      <Text style={[type.body, styles.fill]} numberOfLines={2}>
        {point.title}
      </Text>
    </Pressable>
  );
}

function Legend({ map, hidden, onToggle }: { map: MemoryMap; hidden: ReadonlySet<MapKind>; onToggle: (kind: MapKind) => void }) {
  const styles = useStyles();
  const { type } = useLook();
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.legend}>
      {legend(map).map(({ kind, count }) => (
        <Animated.View key={kind} layout={LinearTransition}>
          <Pressable
            accessibilityRole="switch"
            accessibilityLabel={count + " " + counted(count, kind)}
            accessibilityState={{ checked: !hidden.has(kind) }}
            onPress={() => {
              void Haptics.selectionAsync().catch(() => undefined);
              onToggle(kind);
            }}
            style={[styles.chip, hidden.has(kind) && styles.off]}
          >
            <MapSymbol kind={kind} size={18} />
            <Text style={type.label}>{count + " " + counted(count, kind)}</Text>
          </Pressable>
        </Animated.View>
      ))}
    </ScrollView>
  );
}

/** Finds anything by its words. It also lists the whole map, for anyone who can't use the picture. */
function Finder({ map, onChoose, onClose }: { map: MemoryMap; onChoose: (index: number) => void; onClose: () => void }) {
  const styles = useStyles();
  const { color, dark, type } = useLook();
  const [words, setWords] = useState("");
  const found = search(map, words);
  return (
    <KeyboardAvoidingView style={StyleSheet.absoluteFill} behavior="height" pointerEvents="box-none" accessibilityViewIsModal>
      <Sheet
        title="Find in memory"
        onClose={onClose}
        fixed={
          <TextInput
            style={styles.input}
            onChangeText={setWords}
            placeholder="A word, a project or an agent"
            placeholderTextColor={color.quiet}
            accessibilityLabel="Search memory"
            autoCorrect={false}
            returnKeyType="search"
            keyboardAppearance={dark ? "dark" : "light"}
            selectionColor={color.ember}
            onSubmitEditing={() => {
              if (words.trim() && found[0] !== undefined) onChoose(found[0]);
            }}
          />
        }
      >
        {found.length ? null : <Text style={[type.body, styles.help]}>Nothing saved matches that.</Text>}
        <View>
          {found.slice(0, LISTED).map((at) => (
            <Row key={map.points[at]?.id} point={map.points[at]} onPress={() => onChoose(at)} />
          ))}
        </View>
        {found.length > LISTED ? <Text style={type.small}>{"And " + (found.length - LISTED) + " more. Search to narrow it down."}</Text> : null}
        {map.hidden ? <Text style={type.small}>{omitted(map) + " searched here."}</Text> : null}
      </Sheet>
    </KeyboardAvoidingView>
  );
}

const useStyles = themed(({ color }) =>
  StyleSheet.create({
    screen: { ...StyleSheet.absoluteFill, backgroundColor: color.dusk },
    fill: { flex: 1 },
    top: { flexDirection: "row", alignItems: "center", paddingHorizontal: 20, gap: 10 },
    message: { paddingHorizontal: 28, paddingBottom: 34, gap: 14 },
    centered: { textAlign: "center" },
    help: { opacity: 0.86 },
    card: { paddingHorizontal: 12 },
    glass: { paddingLeft: 18, paddingRight: 8, paddingTop: 8, borderRadius: 26 },
    head: { flexDirection: "row", alignItems: "center", gap: 12 },
    body: { gap: 10, paddingTop: 8, paddingBottom: 16, paddingRight: 10 },
    row: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 6 },
    pressed: { opacity: 0.6 },
    foot: { gap: 8 },
    legend: { gap: 8, paddingHorizontal: 18 },
    chip: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, borderRadius: 22, backgroundColor: color.chip, borderWidth: StyleSheet.hairlineWidth, borderColor: color.line },
    off: { opacity: 0.45 },
    input: { minHeight: 48, borderRadius: 24, paddingHorizontal: 18, color: color.text, fontSize: 16, backgroundColor: color.glass, borderWidth: StyleSheet.hairlineWidth, borderColor: color.line },
  }),
);
