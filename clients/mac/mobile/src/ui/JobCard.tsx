import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import Animated, { FadeIn, FadeInDown, FadeOut, LinearTransition } from "react-native-reanimated";
import { agentNames, type Access, type AgentState, type DiscussionView, type JobView } from "../../../shared/voice";
import { clock, credits, who } from "../view";
import { AgentIcon } from "./AgentIcon";
import { Button } from "./Button";
import { Glass } from "./Glass";
import { themed, useLook } from "./look";

interface JobCardProps {
  job: JobView;
  /** The agents on this job, with what each is doing. */
  workers: AgentState[];
  /** How many milliseconds the computer's clock is ahead of this phone's. */
  ahead: number;
  /** Opens what the agents said to each other. */
  onRead: () => void;
  onStop: () => void;
  onDismiss: () => void;
}

/** What an agent may do beyond reading. */
const powers: Partial<Record<Access, string>> = { edit: "Can change files", control: "Can use the computer" };

/** One piece of work: who has it, what was asked, and what came of it. */
export function JobCard({ job, workers, ahead, onRead, onStop, onDismiss }: JobCardProps) {
  const styles = useStyles();
  const { type } = useLook();
  const working = job.state === "working";
  const { discussion } = job;
  return (
    <Animated.View entering={FadeInDown.duration(280)} exiting={FadeOut.duration(180)} layout={LinearTransition.duration(260)}>
      <Glass style={styles.card}>
        <View style={styles.top}>
          <View style={styles.icons}>
            {job.agents.map((agent) => (
              <AgentIcon key={agent} agent={agent} size={22} />
            ))}
          </View>
          <Text style={[type.label, styles.who]}>{who(job)}</Text>
          {working ? <Elapsed since={job.startedAt - ahead} /> : null}
          <Button
            label={working ? "Stop " + who(job) : "Dismiss result"}
            icon={working ? { ios: "stop.fill", android: "stop" } : { ios: "xmark", android: "close" }}
            compact
            onPress={working ? onStop : onDismiss}
            style={styles.button}
          />
        </View>
        <Text style={type.small} numberOfLines={2}>
          {job.task}
        </Text>
        {working && powers[job.access] ? <Text style={[type.small, styles.power]}>{powers[job.access]}</Text> : null}
        {discussion ? (
          <Discussion discussion={discussion} working={working} onRead={onRead} />
        ) : (
          <>
            {working ? <Steps job={job} workers={workers} /> : null}
            {credits(job).map((credit) => (
              <Animated.View key={credit} entering={FadeIn.duration(220)}>
                <Text style={[type.small, styles.credit]}>{credit}</Text>
              </Animated.View>
            ))}
          </>
        )}
        {!working && job.excerpt ? (
          <Text style={[type.body, styles.result]} numberOfLines={6}>
            {job.excerpt}
          </Text>
        ) : null}
      </Glass>
    </Animated.View>
  );
}

/** Where the talk is, and what each agent is doing or thinks by now. */
function Discussion({ discussion: { status, stands, turns }, working, onRead }: { discussion: DiscussionView; working: boolean; onRead: () => void }) {
  const styles = useStyles();
  const { type } = useLook();
  return (
    <>
      {turns.length ? (
        <Button look="row" label={status || "Read the discussion"} hint="Shows what they said to each other" icon={{ ios: "chevron.right", android: "chevron_right" }} onPress={onRead} style={styles.read} />
      ) : status ? (
        <Text style={[type.small, styles.status]}>{status}</Text>
      ) : null}
      {working
        ? stands.map(({ agent, text }) => (
            <Animated.View key={agent + text} entering={FadeIn.duration(220)}>
              <Text style={type.small} numberOfLines={2}>
                <Text style={styles.name}>{agentNames[agent]}</Text>
                {"  " + text}
              </Text>
            </Animated.View>
          ))
        : null}
    </>
  );
}

function Steps({ job, workers }: { job: JobView; workers: AgentState[] }) {
  const styles = useStyles();
  const { type } = useLook();
  return (
    <>
      {workers.map(({ id, step }) =>
        step ? (
          <Text key={id} style={[type.small, styles.step]} numberOfLines={1}>
            {job.agents.length > 1 ? agentNames[id] + ": " + step : step}
          </Text>
        ) : null,
      )}
    </>
  );
}

function Elapsed({ since }: { since: number }) {
  const styles = useStyles();
  const { type } = useLook();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <Text style={[type.small, styles.time]}>{clock(now - since)}</Text>;
}

const useStyles = themed(({ color }) =>
  StyleSheet.create({
    card: { padding: 14, paddingTop: 8, gap: 5 },
    top: { flexDirection: "row", alignItems: "center", gap: 9 },
    icons: { flexDirection: "row", gap: 5 },
    who: { flex: 1, fontSize: 15, lineHeight: 20 },
    button: { marginRight: -8 },
    time: { fontVariant: ["tabular-nums"] },
    step: { color: color.text },
    credit: { fontSize: 12, lineHeight: 16 },
    status: { color: color.frost, fontWeight: "600" },
    name: { color: color.text, fontWeight: "600" },
    read: { marginVertical: 3 },
    power: { color: color.emberInk, fontWeight: "600" },
    result: { marginTop: 3 },
  }),
);
